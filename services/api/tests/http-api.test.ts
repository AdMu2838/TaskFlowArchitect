import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { AppContainerFactory } from '../src/infrastructure/container/AppContainerFactory';
import { createHttpApp } from '../src/presentation/app';
import { loadEnv } from '../src/infrastructure/config/env';

describe('HTTP API Contract (Auth JWT + Tasks CRUD)', () => {
  const createTestServer = (jwtExpiresIn = '1h') => {
    const container = AppContainerFactory.create({
      mode: 'memory',
      jwtSecret: randomBytes(32).toString('hex'),
      jwtExpiresIn,
      bcryptRounds: 4
    });
    return createHttpApp(container);
  };

  it('ejecuta flujo completo de registro, login, CRUD autenticado y validacion de errores', async () => {
    const app = createTestServer();

    // 1. Bloqueo sin JWT
    const unauth = await request(app).get('/api/tasks');
    expect(unauth.status).toBe(401);

    // 2. Registro de usuario
    const credentials = {
      email: 'arquitecto@limasoft.pe',
      name: 'Agustin',
      password: randomBytes(16).toString('hex')
    };
    const reg = await request(app).post('/api/auth/register').send(credentials);
    expect(reg.status).toBe(201);
    expect(reg.body.token).toBeTypeOf('string');
    await request(app).post('/api/auth/login').send({ ...credentials, password: 'incorrecta' }).expect(401);
    const login = await request(app).post('/api/auth/login').send(credentials).expect(200);
    const token = login.body.token as string;
    const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`).expect(200);
    expect(me.body.user.id).toBe(reg.body.user.id);
    expect(me.body.user).not.toHaveProperty('passwordHash');

    // 3. Conflicto por correo duplicado
    const dup = await request(app).post('/api/auth/register').send({
      ...credentials,
      email: 'ARQUITECTO@limasoft.pe'
    });
    expect(dup.status).toBe(409);

    // 4. Crear tarea critica
    const createRes = await request(app)
      .post('/api/tasks')
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'Desplegar cluster ECS Fargate',
        description: 'Configurar ALB y subredes privadas',
        priority: 'critical'
      });
    expect(createRes.status).toBe(201);
    const taskId = createRes.body.data.id as string;
    expect(createRes.body.data.version).toBe(1);
    const details = await request(app).patch(`/api/tasks/${taskId}`)
      .set('X-Task-Version', '1')
      .set('Authorization', `Bearer ${token}`)
      .send({ title: 'Despliegue', description: 'Revisado' }).expect(200);
    expect(details.body.data).toMatchObject({ title: 'Despliegue', description: 'Revisado', version: 2 });
    for (const method of ['patch', 'delete'] as const) {
      await request(app)[method](`/api/tasks/${taskId}`).set('Authorization', `Bearer ${token}`)
        .set('X-Task-Version', '1').send({ title: 'Anterior' }).expect(409);
    }
    await request(app).delete(`/api/tasks/${taskId}`).set('Authorization', `Bearer ${token}`).expect(400);

    // 5. Filtrar listado
    const listRes = await request(app)
      .get('/api/tasks?priority=critical')
      .set('Authorization', `Bearer ${token}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data).toHaveLength(1);

    // 6. Cancelar y verificar rechazo 422 al intentar reabrir tarea cancelada
    const cancelRes = await request(app)
      .patch(`/api/tasks/${taskId}/status`)
      .set('X-Task-Version', '2')
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'cancelled' });
    expect(cancelRes.status).toBe(200);

    const invalidTransition = await request(app)
      .patch(`/api/tasks/${taskId}/status`)
      .set('X-Task-Version', '3')
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'completed' });
    expect(invalidTransition.status).toBe(422);

    // 7. Eliminar tarea
    const delRes = await request(app)
      .delete(`/api/tasks/${taskId}`)
      .set('X-Task-Version', '3')
      .set('Authorization', `Bearer ${token}`);
    expect(delRes.status).toBe(204);
  });

  it('rechaza tokens inválidos y expirados', async () => {
    const app = createTestServer('-1s');
    const reg = await request(app).post('/api/auth/register')
      .send({ email: 'test@example.org', name: 'Test', password: randomBytes(16).toString('hex') }).expect(201);
    for (const token of [reg.body.token, 'invalid']) {
      await request(app).get('/api/tasks').set('Authorization', `Bearer ${token}`).expect(401);
    }
  });

  it('aísla la lista, la lectura y las mutaciones de dos cuentas', async () => {
    const app = createTestServer();
    const register = async (name: string) => {
      const result = await request(app).post('/api/auth/register')
        .send({ name, email: `${name}@example.org`, password: randomBytes(16).toString('hex') }).expect(201);
      return `Bearer ${result.body.token}`;
    };
    const owner = await register('uno');
    const other = await register('dos');
    const result = await request(app).post('/api/tasks').set('Authorization', owner)
      .send({ title: 'Privada' }).expect(201);
    const path = `/api/tasks/${result.body.data.id}`;
    await request(app).get('/api/tasks').set('Authorization', other).expect(200, { data: [], nextCursor: null });
    await request(app).get(path).set('Authorization', other).expect(403);
    await request(app).patch(path).set('X-Task-Version', '1').set('Authorization', other).send({ title: 'Otra' }).expect(403);
    await request(app).patch(`${path}/status`).set('X-Task-Version', '1').set('Authorization', other).send({ status: 'completed' }).expect(403);
    await request(app).delete(path).set('X-Task-Version', '1').set('Authorization', other).expect(403);
  });

  it('valida la duración antes del arranque y cuenta bytes de contraseña', async () => {
    const env = { JWT_SECRET: randomBytes(32).toString('hex'), DATABASE_URL: 'db', REDIS_URL: 'redis' };
    for (const value of ['0s', 'bad', '-1d', '3600']) {
      expect(() => loadEnv({ ...env, JWT_EXPIRES_IN: value })).toThrow(/JWT_EXPIRES_IN/);
    }
    expect(loadEnv(env).JWT_EXPIRES_IN).toBe('8h');
    const app = createTestServer();
    const credentials = { name: 'Test', email: 'test@example.org', password: 'ñ'.repeat(36) };
    for (const route of ['register', 'login']) {
      await request(app).post(`/api/auth/${route}`).send({ ...credentials, password: credentials.password + 'a' }).expect(400);
    }
    await request(app).post('/api/auth/register').send(credentials).expect(201);
  });

  it('reintenta una sola creación y pagina sin repetir tareas', async () => {
    const app = createTestServer();
    const reg = await request(app).post('/api/auth/register')
      .send({ name: 'Test', email: 'test@example.org', password: randomUUID() }).expect(201);
    const auth = { Authorization: `Bearer ${reg.body.token}` };
    const requestId = randomUUID();
    const create = (title: string, key?: string) => request(app).post('/api/tasks').set(auth)
      .send({ title, requestId: key });
    const first = await create('Original', requestId).expect(201);
    const retry = await create('Original', requestId).expect(201);
    expect(retry.body.data.id).toBe(first.body.data.id);
    await create('Distinta', requestId).expect(409);
    for (let i = 0; i < 50; i++) await create(`Tarea ${i}`).expect(201);
    const page = await request(app).get('/api/tasks').set(auth).expect(200);
    expect(page.body.data).toHaveLength(50);
    const last = await request(app).get('/api/tasks').query({ cursor: page.body.nextCursor }).set(auth).expect(200);
    expect(last.body).toEqual({ data: [first.body.data], nextCursor: null });
    await request(app).get('/api/tasks?cursor=bad').set(auth).expect(400);
    await request(app).delete(`/api/tasks/${first.body.data.id}`).set(auth).set('X-Task-Version', '1').expect(204);
    await create('Original', requestId).expect(409);
  });

  it('distingue JSON mal formado de un cuerpo demasiado grande', async () => {
    const app = createTestServer();
    await request(app).post('/api/auth/login').type('json').send('{').expect(400);
    await request(app).post('/api/auth/login').send({ email: 'x'.repeat(102400) }).expect(413);
  });
});
