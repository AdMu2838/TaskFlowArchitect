import { NotFoundError } from '../../../domain/errors/DomainError';
import { ITaskRepository } from '../../../domain/repositories/ITaskRepository';
import { buildTaskEvent } from '../../dtos/TaskMapper';
import { SlaStrategyResolver } from '../../strategies/SlaPolicyStrategy';

export class DeleteTaskUseCase {
  constructor(
    private readonly taskRepo: ITaskRepository,
    private readonly slaResolver: SlaStrategyResolver
  ) {}

  public async execute(userId: string, taskId: string, version: number, now: Date = new Date()): Promise<void> {
    const task = await this.taskRepo.findById(taskId);
    if (!task) {
      throw new NotFoundError('Tarea');
    }

    task.ensureOwnedBy(userId);
    task.ensureVersion(version);
    const strategy = this.slaResolver.resolve(task.priority);
    await this.taskRepo.commit(task, buildTaskEvent('task.deleted', task, strategy, now));
  }
}
