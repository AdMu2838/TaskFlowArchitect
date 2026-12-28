import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { AppContainerFactory } from '../src/infrastructure/container/AppContainerFactory';
import { createHttpApp } from '../src/presentation/app';

describe('HTTP API Contract (Auth JWT + Tasks CRUD)', () => {
  const createTestServer = () => {
    const container = AppContainerFactory.create({
      mode: 'memory',
      jwtSecret: 'test-secret-with-at-least-32-characters-length',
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
    const reg = await request(app).post('/api/auth/register').send({
      email: 'arquitecto@limasoft.pe',
      name: 'Agustin',
      password: 'PasswordSegura123'
    });
    expect(reg.status).toBe(201);
    expect(reg.body.token).toBeTypeOf('string');
    const token = reg.body.token as string;

    // 3. Conflicto por correo duplicado
    const dup = await request(app).post('/api/auth/register').send({
      email: 'ARQUITECTO@limasoft.pe',
      name: 'Agustin',
      password: 'PasswordSegura123'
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

    // 5. Filtrar listado
    const listRes = await request(app)
      .get('/api/tasks?priority=critical')
      .set('Authorization', `Bearer ${token}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data).toHaveLength(1);

    // 6. Cancelar y verificar rechazo 422 al intentar reabrir tarea cancelada
    const cancelRes = await request(app)
      .patch(`/api/tasks/${taskId}/status`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'cancelled' });
    expect(cancelRes.status).toBe(200);

    const invalidTransition = await request(app)
      .patch(`/api/tasks/${taskId}/status`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'completed' });
    expect(invalidTransition.status).toBe(422);

    // 7. Eliminar tarea
    const delRes = await request(app)
      .delete(`/api/tasks/${taskId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(delRes.status).toBe(204);
  });
});
