import { beforeEach, describe, expect, it } from 'vitest';
import { SlaStrategyResolver } from '../src/application/strategies/SlaPolicyStrategy';
import { CreateTaskUseCase } from '../src/application/use-cases/tasks/CreateTask';
import { DeleteTaskUseCase } from '../src/application/use-cases/tasks/DeleteTask';
import { UpdateTaskStatusUseCase } from '../src/application/use-cases/tasks/UpdateTask';
import { ForbiddenError } from '../src/domain/errors/DomainError';
import { InMemoryTaskRepository } from '../src/infrastructure/database/InMemoryRepositories';
import { InMemoryEventPublisher } from '../src/infrastructure/messaging/EventPublishers';

describe('Task Use Cases & Domain Event Emission', () => {
  let taskRepo: InMemoryTaskRepository;
  let publisher: InMemoryEventPublisher;
  let resolver: SlaStrategyResolver;
  let createTask: CreateTaskUseCase;
  let updateStatus: UpdateTaskStatusUseCase;
  let deleteTask: DeleteTaskUseCase;

  beforeEach(() => {
    taskRepo = new InMemoryTaskRepository();
    publisher = new InMemoryEventPublisher();
    resolver = new SlaStrategyResolver();
    createTask = new CreateTaskUseCase(taskRepo, publisher, resolver);
    updateStatus = new UpdateTaskStatusUseCase(taskRepo, publisher, resolver);
    deleteTask = new DeleteTaskUseCase(taskRepo, publisher, resolver);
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
    expect(publisher.events).toHaveLength(1);
    expect(publisher.events[0]?.eventType).toBe('task.created');
    expect(publisher.events[0]?.routing.channel).toBe('webhook-urgent');
  });

  it('emite task.completed al completar y evita eventos duplicados si el estado no cambia', async () => {
    const created = await createTask.execute({
      userId: 'user-abc',
      title: 'Escribir modulo Terraform ECS',
      priority: 'high'
    });

    await updateStatus.execute({
      userId: 'user-abc',
      taskId: created.id,
      status: 'completed'
    });

    // Segunda llamada con el mismo estado no debe emitir otro evento
    await updateStatus.execute({
      userId: 'user-abc',
      taskId: created.id,
      status: 'completed'
    });

    expect(publisher.events).toHaveLength(2);
    expect(publisher.events[1]?.eventType).toBe('task.completed');
    expect(publisher.events[1]?.task.completedAt).not.toBeNull();
  });

  it('impide que otro usuario modifique o elimine una tarea ajena', async () => {
    const created = await createTask.execute({
      userId: 'owner-1',
      title: 'Rotar secretos de produccion'
    });

    await expect(
      updateStatus.execute({
        userId: 'other-user',
        taskId: created.id,
        status: 'completed'
      })
    ).rejects.toThrow(ForbiddenError);

    await expect(deleteTask.execute('other-user', created.id)).rejects.toThrow(ForbiddenError);
  });
});
