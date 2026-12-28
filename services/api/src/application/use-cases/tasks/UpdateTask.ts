import { TaskPriority, TaskStatus } from '../../../domain/entities/Task';
import { NotFoundError } from '../../../domain/errors/DomainError';
import { IEventPublisher } from '../../../domain/repositories/IEventPublisher';
import { ITaskRepository } from '../../../domain/repositories/ITaskRepository';
import { buildTaskEvent, TaskResponseDto, toTaskResponseDto } from '../../dtos/TaskMapper';
import { SlaStrategyResolver } from '../../strategies/SlaPolicyStrategy';

export interface UpdateTaskStatusInput {
  userId: string;
  taskId: string;
  status: TaskStatus;
  now?: Date;
}

export class UpdateTaskStatusUseCase {
  constructor(
    private readonly taskRepo: ITaskRepository,
    private readonly eventPublisher: IEventPublisher,
    private readonly slaResolver: SlaStrategyResolver
  ) {}

  public async execute(input: UpdateTaskStatusInput): Promise<TaskResponseDto> {
    const now = input.now ?? new Date();
    const task = await this.taskRepo.findById(input.taskId);
    if (!task) {
      throw new NotFoundError('Tarea');
    }

    task.ensureOwnedBy(input.userId);
    const changed = task.transitionTo(input.status, now);

    if (changed) {
      await this.taskRepo.save(task);
      const strategy = this.slaResolver.resolve(task.priority);
      const eventType = task.status === 'completed' ? 'task.completed' : 'task.updated';
      await this.eventPublisher.publish(buildTaskEvent(eventType, task, strategy, now));
    }

    return toTaskResponseDto(task, this.slaResolver, now);
  }
}

export interface UpdateTaskDetailsInput {
  userId: string;
  taskId: string;
  title?: string;
  description?: string;
  priority?: TaskPriority;
  now?: Date;
}

export class UpdateTaskDetailsUseCase {
  constructor(
    private readonly taskRepo: ITaskRepository,
    private readonly eventPublisher: IEventPublisher,
    private readonly slaResolver: SlaStrategyResolver
  ) {}

  public async execute(input: UpdateTaskDetailsInput): Promise<TaskResponseDto> {
    const now = input.now ?? new Date();
    const task = await this.taskRepo.findById(input.taskId);
    if (!task) {
      throw new NotFoundError('Tarea');
    }

    task.ensureOwnedBy(input.userId);

    let nextDeadline: Date | undefined;
    if (input.priority && input.priority !== task.priority) {
      const nextStrategy = this.slaResolver.resolve(input.priority);
      nextDeadline = nextStrategy.calculateDeadline(task.createdAt);
    }

    task.updateContent(
      {
        title: input.title,
        description: input.description,
        priority: input.priority,
        slaDeadline: nextDeadline
      },
      now
    );

    await this.taskRepo.save(task);

    const strategy = this.slaResolver.resolve(task.priority);
    await this.eventPublisher.publish(buildTaskEvent('task.updated', task, strategy, now));

    return toTaskResponseDto(task, this.slaResolver, now);
  }
}
