import { Task, TaskPriority } from '../../../domain/entities/Task';
import { IEventPublisher } from '../../../domain/repositories/IEventPublisher';
import { ITaskRepository } from '../../../domain/repositories/ITaskRepository';
import { buildTaskEvent, TaskResponseDto, toTaskResponseDto } from '../../dtos/TaskMapper';
import { SlaStrategyResolver } from '../../strategies/SlaPolicyStrategy';

export interface CreateTaskInput {
  userId: string;
  title: string;
  description?: string;
  priority?: TaskPriority;
  now?: Date;
}

export class CreateTaskUseCase {
  constructor(
    private readonly taskRepo: ITaskRepository,
    private readonly eventPublisher: IEventPublisher,
    private readonly slaResolver: SlaStrategyResolver
  ) {}

  public async execute(input: CreateTaskInput): Promise<TaskResponseDto> {
    const now = input.now ?? new Date();
    const priority: TaskPriority = input.priority ?? 'medium';
    const strategy = this.slaResolver.resolve(priority);
    const slaDeadline = strategy.calculateDeadline(now);

    const task = Task.create({
      userId: input.userId,
      title: input.title,
      description: input.description,
      priority,
      slaDeadline,
      now
    });

    await this.taskRepo.save(task);

    const event = buildTaskEvent('task.created', task, strategy, now);
    await this.eventPublisher.publish(event);

    return toTaskResponseDto(task, this.slaResolver, now);
  }
}
