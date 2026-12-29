import { NotFoundError } from '../../../domain/errors/DomainError';
import { ITaskRepository, PAGE_SIZE, TaskQueryFilters } from '../../../domain/repositories/ITaskRepository';
import { TaskResponseDto, toTaskResponseDto } from '../../dtos/TaskMapper';
import { SlaStrategyResolver } from '../../strategies/SlaPolicyStrategy';

export class ListTasksUseCase {
  constructor(
    private readonly taskRepo: ITaskRepository,
    private readonly slaResolver: SlaStrategyResolver
  ) {}

  public async execute(
    userId: string,
    filters?: TaskQueryFilters,
    now: Date = new Date()
  ): Promise<{ data: TaskResponseDto[]; nextCursor: string | null }> {
    const tasks = await this.taskRepo.findByUser(userId, filters);
    const data = tasks.slice(0, PAGE_SIZE).map((task) => toTaskResponseDto(task, this.slaResolver, now));
    const last = data.at(-1);
    return {
      data,
      nextCursor: tasks.length > PAGE_SIZE && last ? `${last.createdAt},${last.id}` : null
    };
  }

  public async getById(userId: string, taskId: string, now: Date = new Date()): Promise<TaskResponseDto> {
    const task = await this.taskRepo.findById(taskId);
    if (!task) {
      throw new NotFoundError('Tarea');
    }
    task.ensureOwnedBy(userId);
    return toTaskResponseDto(task, this.slaResolver, now);
  }
}
