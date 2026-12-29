import { Router } from 'express';
import { z } from 'zod';
import { TASK_PRIORITIES, TASK_STATUSES } from '../../domain/entities/Task';
import { UnauthorizedError } from '../../domain/errors/DomainError';
import { AppContainer } from '../../infrastructure/container/AppContainerFactory';
import { createAuthMiddleware } from '../middlewares/authMiddleware';

const createTaskSchema = z.object({
  title: z.string().trim().min(2, 'Minimo 2 caracteres').max(200),
  requestId: z.string().uuid().optional(),
  description: z.string().max(2000).optional(),
  priority: z.enum(TASK_PRIORITIES).optional()
});

const updateStatusSchema = z.object({
  status: z.enum(TASK_STATUSES)
});

const updateDetailsSchema = z
  .object({
    title: z.string().trim().min(2).max(200).optional(),
    description: z.string().max(2000).optional(),
    priority: z.enum(TASK_PRIORITIES).optional()
  })
  .refine((val) => Object.keys(val).length > 0, {
    message: 'Debes enviar al menos un campo para actualizar'
  });

const listFiltersSchema = z.object({
  status: z.enum(TASK_STATUSES).optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  cursor: z.string().transform(value => value.split(','))
    .pipe(z.tuple([z.string().datetime(), z.string().uuid()]))
    .transform(([date, id]) => ({ createdAt: new Date(date), id })).optional()
});

const versionHeader = z.string().regex(/^(0|[1-9]\d{0,9})$/, 'Se requiere X-Task-Version')
  .transform(Number).pipe(z.number().max(2147483647));

const idParamSchema = z.object({
  id: z.string().uuid('Identificador de tarea invalido')
});

export function createTaskRouter(container: AppContainer): Router {
  const router = Router();
  router.use(createAuthMiddleware(container.tokenService));

  router.get('/', async (req, res, next) => {
    try {
      if (!req.user) throw new UnauthorizedError();
      const { cursor, ...filters } = listFiltersSchema.parse(req.query);
      res.status(200).json(await container.useCases.listTasks.execute(req.user.sub, { ...filters, before: cursor }));
    } catch (error) {
      next(error);
    }
  });

  router.get('/:id', async (req, res, next) => {
    try {
      if (!req.user) throw new UnauthorizedError();
      const { id } = idParamSchema.parse(req.params);
      const task = await container.useCases.listTasks.getById(req.user.sub, id);
      res.status(200).json({ data: task });
    } catch (error) {
      next(error);
    }
  });

  router.post('/', async (req, res, next) => {
    try {
      if (!req.user) throw new UnauthorizedError();
      const body = createTaskSchema.parse(req.body);
      const created = await container.useCases.createTask.execute({
        userId: req.user.sub,
        ...body
      });
      res.status(201).json({ data: created });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/:id/status', async (req, res, next) => {
    try {
      if (!req.user) throw new UnauthorizedError();
      const { id } = idParamSchema.parse(req.params);
      const { status } = updateStatusSchema.parse(req.body);
      const updated = await container.useCases.updateTaskStatus.execute({
        userId: req.user.sub,
        taskId: id,
        version: versionHeader.parse(req.headers['x-task-version']),
        status
      });
      res.status(200).json({ data: updated });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/:id', async (req, res, next) => {
    try {
      if (!req.user) throw new UnauthorizedError();
      const { id } = idParamSchema.parse(req.params);
      const body = updateDetailsSchema.parse(req.body);
      const updated = await container.useCases.updateTaskDetails.execute({
        userId: req.user.sub,
        taskId: id,
        version: versionHeader.parse(req.headers['x-task-version']),
        ...body
      });
      res.status(200).json({ data: updated });
    } catch (error) {
      next(error);
    }
  });

  router.delete('/:id', async (req, res, next) => {
    try {
      if (!req.user) throw new UnauthorizedError();
      const { id } = idParamSchema.parse(req.params);
      await container.useCases.deleteTask.execute(req.user.sub, id, versionHeader.parse(req.headers['x-task-version']));
      res.status(204).send();
    } catch (error) {
      next(error);
    }
  });

  return router;
}
