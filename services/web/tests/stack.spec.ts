import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

const project = process.env.COMPOSE_PROJECT_NAME;
if (!project?.startsWith('taskflow-test-') || !process.env.TASKFLOW_URL) {
  throw new Error('Ejecutar con bash scripts/integration.sh en un entorno aislado');
}
test.use({
  baseURL: process.env.TASKFLOW_URL,
  launchOptions: { executablePath: process.env.CHROMIUM_PATH }
});
test.describe.configure({ mode: 'serial', timeout: 90000 });

const composeArgs = ['compose', '--env-file', '/dev/null', '-p', project];
function compose(...args: string[]) {
  return execFileSync('docker', [...composeArgs, ...args],
    { encoding: 'utf8', cwd: '../..', timeout: 30000 }).trim();
}
const redis = (...args: string[]) => compose('exec', '-T', 'redis', 'redis-cli', '--raw', ...args);
const sql = (statement: string) => compose('exec', '-T', 'postgres', 'psql', '-U', 'taskflow',
  '-Atc', statement);

async function registerUser(page: Page, email = `${randomUUID()}@example.org`) {
  await page.goto('/');
  await page.getByLabel('Nombre').fill('Evaluación');
  await page.getByLabel('Correo electrónico').fill(email);
  await page.getByLabel('Contraseña', { exact: true }).fill(randomUUID());
  await page.getByText('Crear cuenta', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Nueva tarea' })).toBeEnabled();
}

async function logout(page: Page) {
  await page.getByLabel('Mi cuenta').click();
  await page.getByText('Cerrar sesión').click();
}

test('navegador: registro, error recuperable, tareas, reporte, descarga y cierre', async ({ page }) => {
  await registerUser(page);
  expect(await page.locator('script[src^="/assets/"],link[href^="/assets/"]').count()).toBe(0);
  expect((await page.request.get('/assets/missing.js')).status()).toBe(404);
  await page.keyboard.press('n');
  const title = page.getByLabel('Título');
  await title.fill('Entrega técnica');
  await page.route('**/api/tasks', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    expect((await route.fetch()).status()).toBe(201);
    await route.fulfill({ status: 503, json: { error: { message: 'Reintentar' } } });
  });
  await page.getByText('Crear tarea', { exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Reintentar');
  await expect(title).toHaveValue('Entrega técnica');
  await page.unroute('**/api/tasks');
  await page.getByText('Crear tarea', { exact: true }).click();
  await expect(page.getByRole('article')).toHaveCount(1);
  const second = await page.context().newPage();
  await second.goto('/');
  await expect(second.getByText('Entrega técnica', { exact: true })).toBeVisible();
  const completed = page.getByRole('region', { name: 'Completadas' });
  await page.getByRole('article').dragTo(completed);
  await expect(completed.getByText('Entrega técnica')).toBeEnabled();
  await page.getByText('Analítica', { exact: true }).click();
  await expect.poll(async () => {
    await page.getByText('Actualizar', { exact: true }).click();
    return page.getByText(/Tarea completada:/).isVisible();
  }, { timeout: 15000 }).toBe(true);
  await expect(page.locator('.metric').filter({ hasText: 'Progreso' })).toContainText('100 %');
  for (const format of ['CSV', 'JSON']) {
    const download = page.waitForEvent('download');
    await page.getByLabel('Exportar').click();
    await page.getByText(`Exportar ${format}`).click();
    expect((await download).suggestedFilename()).toMatch(new RegExp(`\\.${format.toLowerCase()}$`));
  }
  await page.getByText('Tablero', { exact: true }).click();
  await page.getByLabel('Acciones de Entrega técnica').click();
  await page.getByText('Reabrir').click();
  const inProgress = page.getByRole('region', { name: 'En progreso' });
  await expect(inProgress.getByText('Entrega técnica')).toBeEnabled();
  await page.getByRole('article').dragTo(page.getByRole('region', { name: 'Canceladas' }));
  await page.getByRole('dialog').getByText('Volver').click();
  await expect(inProgress.getByText('Entrega técnica')).toBeEnabled();
  await page.getByLabel('Acciones de Entrega técnica').click();
  await page.getByText('Eliminar', { exact: true }).click();
  await page.getByRole('dialog').getByText('Eliminar tarea', { exact: true }).click();
  await expect(page.getByRole('article')).toHaveCount(0);
  await logout(page);
  await expect(page.getByText('Crear cuenta', { exact: true })).toBeVisible();
  await expect(second.getByText('Crear cuenta', { exact: true })).toBeVisible();
});

test('la respuesta pendiente de una cuenta no llega a la siguiente', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/analytics/summary', async route => {
    await held;
    await route.fulfill({ status: 401 });
  }, { times: 1 });
  const pending = page.waitForRequest(/analytics\/summary/);
  await registerUser(page);
  await pending;
  const aborted = page.waitForEvent('requestfailed', req => req.url().includes('/analytics/summary'));
  await logout(page);
  await aborted;
  await registerUser(page);
  await expect(page.getByRole('article')).toHaveCount(0);
  release();
  await expect(page.getByLabel('Mi cuenta')).toBeVisible();
});

test('respeta el filtro actual y conserva errores de archivo durante un refresco', async ({ page }) => {
  await registerUser(page);
  await page.getByRole('button', { name: 'Nueva tarea' }).click();
  await page.getByLabel('Título').fill('Prueba de filtros');
  await page.getByText('Crear tarea', { exact: true }).click();
  await expect(page.getByRole('article')).toHaveCount(1);
  await page.getByText('Analítica', { exact: true }).click();

  let releaseArchive!: () => void;
  const archive = new Promise<void>(resolve => { releaseArchive = resolve; });
  await page.route('**/analytics/reports?*', async route => {
    await archive;
    await route.fulfill({ status: 503, json: { detail: 'Falló el archivo' } });
  });
  const sending = page.waitForRequest(/analytics\/reports/);
  await page.getByText('Actualizar', { exact: true }).click();
  await sending;
  await page.getByText('Tablero', { exact: true }).click();
  let releaseStatus!: () => void;
  const status = new Promise<void>(resolve => { releaseStatus = resolve; });
  await page.route('**/api/tasks/*/status', async route => {
    await status;
    await route.continue();
  });
  const patch = page.waitForRequest('**/api/tasks/*/status');
  await page.getByLabel('Acciones de Prueba de filtros').click();
  await page.getByText('Completar', { exact: true }).click();
  await patch;
  await page.getByLabel('Filtrar por estado').selectOption('pending');
  await expect(page.getByRole('article')).toHaveCount(0);
  const updated = page.waitForResponse('**/analytics/summary');
  releaseStatus();
  await updated;
  await expect(page.getByRole('article')).toHaveCount(0);
  await expect(page.getByLabel('Filtrar por estado')).toHaveValue('pending');
  releaseArchive();
  await page.getByText('Analítica', { exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Falló el archivo');
});

test('pagina tareas con la misma fecha sin duplicados y mantiene los filtros', async ({ page }) => {
  const email = `${randomUUID()}@example.org`;
  await registerUser(page, email);
  sql(`INSERT INTO tasks (id, user_id, title, status, priority, sla_deadline, created_at)
       SELECT gen_random_uuid(), users.id, 'Paginada ' || n, 'pending',
              CASE WHEN n = 52 THEN 'low' ELSE 'high' END, now(), date_trunc('second', now())
       FROM users CROSS JOIN generate_series(1, 52) n WHERE email = '${email}'`);
  await page.getByLabel('Filtrar por prioridad').selectOption('high');
  await expect(page.getByRole('article')).toHaveCount(50);
  await page.getByText('Cargar más').click();
  await expect(page.getByRole('article')).toHaveCount(51);
  expect(new Set(await page.locator('.task-title').allTextContents()).size).toBe(51);
  await expect(page.getByText('Cargar más')).toHaveCount(0);
  await page.getByLabel('Filtrar por prioridad').selectOption('low');
  await expect(page.getByRole('article')).toHaveCount(1);
  await page.getByLabel('Filtrar por prioridad').selectOption('high');
  await expect(page.getByRole('article')).toHaveCount(50);
  await page.getByLabel('Buscar tareas').fill('paginada');
  await expect(page.getByRole('article')).toHaveCount(51);
});

test('móvil: edición, búsqueda, recuperación de un fallo y cancelación definitiva', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await registerUser(page);
  await page.getByRole('button', { name: 'Nueva tarea' }).click();
  await page.getByLabel('Título').fill('Borrador');
  await page.getByRole('dialog').getByText('Crítica', { exact: true }).click();
  await expect(page.getByText(/Plazo de 4 h/)).toBeVisible();
  await page.keyboard.press('Control+Enter');
  await page.getByText('Borrador', { exact: true }).click();
  await page.getByLabel('Título').fill('Proyecto móvil');
  await page.getByLabel('Descripción').fill('Revisar requisitos');
  await page.getByText('Guardar cambios').click();
  await expect(page.getByText('Proyecto móvil')).toBeVisible();
  await page.reload();
  await page.getByLabel('Buscar tareas').fill('Borrador');
  await expect(page.getByRole('article')).toHaveCount(0);
  await page.getByLabel('Buscar tareas').fill('requisitos');
  await expect(page.getByRole('article')).toHaveCount(1);
  const menu = page.getByLabel('Acciones de Proyecto móvil');
  await page.route('**/api/tasks/*/status', route => route.fulfill({ status: 503 }), { times: 1 });
  await menu.click();
  await page.getByText('Iniciar tarea').click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Pendientes' }).getByRole('article')).toHaveCount(1);
  await menu.click();
  await page.getByText('Cancelar tarea', { exact: true }).click();
  await page.getByRole('dialog').getByText('Cancelar tarea', { exact: true }).click();
  await expect(page.getByRole('region', { name: 'Canceladas' }).getByRole('article')).toHaveCount(1);
  await menu.click();
  await expect(page.getByText('Eliminar', { exact: true })).toBeVisible();
  await expect(page.getByText('Reabrir')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('recupera outbox, mensajes huérfanos y DLQ; conserva datos al recrear contenedores', async ({ request }) => {
  const spec = await request.get('/api/openapi.yaml');
  expect(spec.status()).toBe(200);
  expect(await spec.text()).toContain('/tasks/{id}/status:');
  const credentials = { email: `${randomUUID()}@example.org`, name: 'Prueba', password: randomUUID() };
  const register = () => request.post('/api/auth/register', { data: credentials });
  const registrations = await Promise.all([register(), register()]);
  expect(registrations.map(r => r.status()).sort()).toEqual([201, 409]);
  const login = await request.post('/api/auth/login', { data: credentials });
  const headers = { Authorization: `Bearer ${(await login.json()).token}` };
  let origin = process.env.TASKFLOW_URL;
  const report = async () => (await request.get(`${origin}/analytics/reports`, { headers })).json();
  const leaders = () => sql("SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND objid=71002 AND granted");
  await expect.poll(leaders).toBe('1');
  expect(sql('SELECT count(*) FROM schema_migrations')).toBe('1');
  await expect.poll(() => sql('SELECT count(*) FROM outbox_events')).toBe('0');
  await expect.poll(() => redis('XLEN', 'taskflow:events')).toBe('0');
  compose('stop', 'analytics-worker', 'redis');
  const data = { title: 'Persistencia', requestId: randomUUID() };
  const create = () => request.post('/api/tasks', { headers, data });
  const [created, retry] = await Promise.all([create(), create()]);
  expect(created.status()).toBe(201);
  expect(await retry.json()).toEqual(await created.json());
  const path = `/api/tasks/${(await created.json()).data.id}`;
  expect(sql('SELECT count(*) FROM outbox_events')).toBe('1');
  compose('start', 'redis');
  await expect.poll(() => sql('SELECT count(*) FROM outbox_events'), { timeout: 15000 }).toBe('0');
  expect(redis('XREADGROUP', 'GROUP', 'analytics_workers', 'retirado', 'COUNT', '1',
    'STREAMS', 'taskflow:events', '>')).toContain('task.created');
  redis('XADD', 'taskflow:events', '*', 'payload', '{');
  compose('start', 'analytics-worker');
  await expect.poll(async () => {
    const res = await request.get('/analytics/reports', { headers });
    return res.ok() && (await res.json()).summary.pendingTasks;
  }, { timeout: 15000 }).toBe(1);
  await expect.poll(() => redis('XLEN', 'taskflow:events:dlq'), { timeout: 10000 }).toBe('1');
  compose('stop', 'redis');
  // Las dos peticiones deben leer la versión 1 antes de que se permita escribir.
  const lock = spawn('docker', [...composeArgs, 'exec', '-T', 'postgres', 'psql', '-U', 'taskflow', '-Atq'],
    { cwd: '../..' });
  try {
    lock.stdin.write("BEGIN; LOCK TABLE tasks IN SHARE MODE;\n");
    await expect.poll(() => sql("SELECT count(*) FROM pg_locks WHERE relation='tasks'::regclass AND mode='ShareLock' AND granted")).toBe('1');
    const update = () => request.patch(`${path}/status`, {
      headers: { ...headers, 'X-Task-Version': '1' }, data: { status: 'completed' }
    });
    const both = Promise.all([update(), update()]);
    await expect.poll(() => sql("SELECT count(*) FROM pg_locks WHERE relation='tasks'::regclass AND mode='RowExclusiveLock' AND NOT granted")).toBe('2');
    lock.stdin.write('COMMIT;\n');
    expect((await both).map(response => response.status()).sort()).toEqual([200, 409]);
    expect(sql('SELECT count(*) FROM outbox_events')).toBe('1');
  } finally {
    lock.stdin.end();
  }
  compose('start', 'redis');
  await expect.poll(async () => (await report()).summary.completedTasks, { timeout: 15000 }).toBe(1);
  compose('up', '-d', '--no-deps', '--scale', 'api=2', '--force-recreate', '--wait', 'api', 'analytics-worker', 'gateway');
  origin = `http://${compose('port', 'gateway', '80')}`;
  expect((await request.get(origin + path, { headers })).status()).toBe(200);
  await expect.poll(leaders).toBe('1');
  expect((await report()).recentNotifications).toHaveLength(2);
  expect((await request.delete(origin + path, { headers: { ...headers, 'X-Task-Version': '1' } })).status()).toBe(409);
  expect((await request.delete(origin + path, { headers: { ...headers, 'X-Task-Version': '2' } })).status()).toBe(204);
  await expect.poll(async () => (await report()).summary.totalTasks).toBe(0);
});
