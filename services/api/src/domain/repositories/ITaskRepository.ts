import { Task, TaskPriority, TaskStatus } from '../entities/Task';

export interface TaskQueryFilters {
  status?: TaskStatus;
  priority?: TaskPriority;
}

export interface ITaskRepository {
  save(task: Task): Promise<void>;
  findById(id: string): Promise<Task | null>;
  findByUser(userId: string, filters?: TaskQueryFilters): Promise<Task[]>;
  deleteById(id: string): Promise<void>;
}
