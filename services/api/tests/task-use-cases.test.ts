import { beforeEach, describe, expect, it } from 'vitest';
import { SlaStrategyResolver } from '../src/application/strategies/SlaPolicyStrategy';
import { CreateTaskUseCase } from '../src/application/use-cases/tasks/CreateTask';
import { DeleteTaskUseCase } from '../src/application/use-cases/tasks/DeleteTask';
import { UpdateTaskStatusUseCase } from '../src/application/use-cases/tasks/UpdateTask';
import { ConflictError, ForbiddenError } from '../src/domain/errors/DomainError';
import { InMemoryTaskRepository } from '../src/infrastructure/database/InMemoryRepositories';

describe('Task Use Cases & Domain Event Emission', () => {
  let taskRepo: InMemoryTaskRepository;
  let resolver: SlaStrategyResolver;
  let createTask: CreateTaskUseCase;
  let updateStatus: UpdateTaskStatusUseCase;
  let deleteTask: DeleteTaskUseCase;

  beforeEach(() => {
    taskRepo = new InMemoryTaskRepository();
    resolver = new SlaStrategyResolver();
    createTask = new CreateTaskUseCase(taskRepo, resolver);
    updateStatus = new UpdateTaskStatusUseCase(taskRepo, resolver);
    deleteTask = new DeleteTaskUseCase(taskRepo, resolver);
  });

  it('persiste tarea y publica evento task.created con metadatos de enrutamiento', async () => {
    const created = await createTask.execute({
      userId: 'user-abc',
      title: 'Implementar consumer group en Redis',
      priority: 'critical',
      now: new Date('2026-06-10T08:00:00.000Z')
    });

    expect(created.priority).toBe('critical');
    expect(created.notificationChannel).toBe('webhook-urgent');
    expect(taskRepo.events).toHaveLength(1);
    expect(taskRepo.events[0]?.eventType).toBe('task.created');
    expect(taskRepo.events[0]?.routing.channel).toBe('webhook-urgent');
  });

  it('emite task.completed al completar y evita eventos duplicados si el estado no cambia', async () => {
    const created = await createTask.execute({
      userId: 'user-abc',
      title: 'Escribir modulo Terraform ECS',
      priority: 'high'
    });

    const completed = await updateStatus.execute({
      version: created.version,
      userId: 'user-abc',
      taskId: created.id,
      status: 'completed'
    });

    // Segunda llamada con el mismo estado no debe emitir otro evento
    await updateStatus.execute({
      version: completed.version,
      userId: 'user-abc',
      taskId: created.id,
      status: 'completed'
    });

    expect(taskRepo.events).toHaveLength(2);
    expect(taskRepo.events[1]?.eventType).toBe('task.completed');
    expect(taskRepo.events[1]?.task.completedAt).not.toBeNull();
  });

  it('rechaza una escritura concurrente sin registrar otro evento', async () => {
    const { id } = await createTask.execute({ userId: 'owner', title: 'Revisar tarea' });
    const change = () => updateStatus.execute({ taskId: id, version: 1, userId: 'owner', status: 'completed' });
    const results = await Promise.allSettled([change(), change()]);
    expect(results.find(r => r.status === 'rejected')?.reason).toBeInstanceOf(ConflictError);
    expect(taskRepo.events.map(e => e.task.version)).toEqual([1, 2]);
  });

  it('impide que otro usuario modifique o elimine una tarea ajena', async () => {
    const created = await createTask.execute({
      userId: 'owner-1',
      title: 'Rotar secretos de produccion'
    });

    await expect(
      updateStatus.execute({
        version: created.version,
        userId: 'other-user',
        taskId: created.id,
        status: 'completed'
      })
    ).rejects.toThrow(ForbiddenError);

    await expect(deleteTask.execute('other-user', created.id, created.version)).rejects.toThrow(ForbiddenError);
  });
});
