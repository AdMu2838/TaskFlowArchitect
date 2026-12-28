import { Task, TaskPriority, TaskStatus } from '../entities/Task';
import { TaskDomainEvent } from '../events/TaskEvents';

export interface TaskQueryFilters {
  status?: TaskStatus;
  priority?: TaskPriority;
}

export interface ITaskRepository {
  /** La mutación y su evento se confirman en la misma transacción. */
  commit(task: Task, event: TaskDomainEvent): Promise<void>;
  findById(id: string): Promise<Task | null>;
  findByUser(userId: string, filters?: TaskQueryFilters): Promise<Task[]>;
}
