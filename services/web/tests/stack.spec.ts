import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const project = process.env.COMPOSE_PROJECT_NAME;
if (!project?.startsWith('taskflow-test-') || !process.env.TASKFLOW_URL) {
  throw new Error('Ejecutar con bash scripts/integration.sh en un entorno aislado');
}
test.use({
  baseURL: process.env.TASKFLOW_URL,
  launchOptions: { executablePath: process.env.CHROMIUM_PATH }
});
test.describe.configure({ mode: 'serial', timeout: 90000 });

function compose(...args: string[]) {
  return execFileSync('docker', ['compose', '--env-file', '/dev/null', '-p', project!, ...args],
    { encoding: 'utf8', cwd: '../..', timeout: 30000 }).trim();
}
const redis = (...args: string[]) => compose('exec', '-T', 'redis', 'redis-cli', '--raw', ...args);
const sql = (statement: string) => compose('exec', '-T', 'postgres', 'psql', '-U', 'taskflow',
  '-Atc', statement);

test('navegador: registro, error recuperable, tareas, reporte, descarga y cierre', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Nombre').fill('Evaluación');
  await page.getByLabel('Correo electronico').fill(`${randomUUID()}@example.org`);
  await page.getByLabel('Contrasena').fill(randomUUID());
  await page.getByText('Registrar e ingresar').click();
  const title = page.getByLabel('Titulo');
  await title.fill('Entrega técnica');
  await page.route('**/api/tasks', route => route.request().method() === 'POST'
    ? route.fulfill({ status: 503, json: { error: { message: 'Reintentar' } } })
    : route.continue());
  await page.getByText('Crear tarea', { exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Reintentar');
  await expect(title).toHaveValue('Entrega técnica');
  await page.unroute('**/api/tasks');
  await page.getByText('Crear tarea', { exact: true }).click();
  await page.getByText('Pasar a Completada').click();
  await expect(page.getByText('Completada', { exact: true })).toBeVisible();
  await expect.poll(async () => {
    await page.getByText('Disparar / Actualizar Reporte').click();
    return page.getByText(/Tarea completada:/).isVisible();
  }).toBe(true);
  const download = page.waitForEvent('download');
  await page.getByText('Exportar CSV').click();
  expect((await download).suggestedFilename()).toMatch(/\.csv$/);
  await page.getByText('Eliminar', { exact: true }).click();
  await expect(page.getByText('Tareas (0)')).toBeVisible();
  await page.getByText('Cerrar sesion').click();
  await expect(page.getByText('Registrar e ingresar')).toBeVisible();
});

test('la respuesta pendiente de una cuenta no llega a la siguiente', async ({ page }) => {
  await page.goto('/');
  const register = async () => {
    await page.getByLabel('Nombre').fill('Prueba');
    await page.getByLabel('Correo electronico').fill(`${randomUUID()}@example.org`);
    await page.getByLabel('Contrasena').fill(randomUUID());
    await page.getByText('Registrar e ingresar').click();
  };
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/analytics/reports?*', async route => {
    await held;
    await route.fulfill({ status: 401 });
  }, { times: 1 });
  const pending = page.waitForRequest(/analytics\/reports/);
  await register();
  await pending;
  const aborted = page.waitForEvent('requestfailed', req => req.url().includes('/analytics/reports'));
  await page.getByText('Cerrar sesion').click();
  await aborted;
  await register();
  await expect(page.getByText('Tareas (0)')).toBeVisible();
  release();
  await expect(page.getByText('Cerrar sesion')).toBeVisible();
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
  await expect.poll(() => redis('XLEN', 'taskflow:events')).toBe('0');
  compose('stop', 'analytics-worker', 'redis');
  const created = await request.post('/api/tasks', { headers, data: { title: 'Persistencia' } });
  expect(created.status()).toBe(201);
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
  const update = await request.patch(`${path}/status`, { headers, data: { status: 'completed' } });
  expect(update.status()).toBe(200);
  await expect.poll(async () => (await report()).summary.completedTasks).toBe(1);
  compose('up', '-d', '--no-deps', '--force-recreate', '--wait', 'api', 'analytics-worker', 'gateway');
  origin = `http://${compose('port', 'gateway', '80')}`;
  expect((await request.get(origin + path, { headers })).status()).toBe(200);
  expect((await report()).recentNotifications).toHaveLength(2);
  expect((await request.delete(origin + path, { headers })).status()).toBe(204);
  await expect.poll(async () => (await report()).summary.totalTasks).toBe(0);
});
