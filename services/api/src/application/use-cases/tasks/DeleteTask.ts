import { NotFoundError } from '../../../domain/errors/DomainError';
import { IEventPublisher } from '../../../domain/repositories/IEventPublisher';
import { ITaskRepository } from '../../../domain/repositories/ITaskRepository';
import { buildTaskEvent } from '../../dtos/TaskMapper';
import { SlaStrategyResolver } from '../../strategies/SlaPolicyStrategy';

export class DeleteTaskUseCase {
  constructor(
    private readonly taskRepo: ITaskRepository,
    private readonly eventPublisher: IEventPublisher,
    private readonly slaResolver: SlaStrategyResolver
  ) {}

  public async execute(userId: string, taskId: string, now: Date = new Date()): Promise<void> {
    const task = await this.taskRepo.findById(taskId);
    if (!task) {
      throw new NotFoundError('Tarea');
    }

    task.ensureOwnedBy(userId);
    await this.taskRepo.deleteById(taskId);

    const strategy = this.slaResolver.resolve(task.priority);
    await this.eventPublisher.publish(buildTaskEvent('task.deleted', task, strategy, now));
  }
}
