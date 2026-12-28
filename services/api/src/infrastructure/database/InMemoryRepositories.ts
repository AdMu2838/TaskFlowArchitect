import { Task } from '../../domain/entities/Task';
import { User } from '../../domain/entities/User';
import { ITaskRepository, TaskQueryFilters } from '../../domain/repositories/ITaskRepository';
import { IUserRepository } from '../../domain/repositories/IUserRepository';

export class InMemoryUserRepository implements IUserRepository {
  private readonly users = new Map<string, User>();

  public async save(user: User): Promise<void> {
    this.users.set(user.id, User.rehydrate({
      id: user.id,
      email: user.email,
      name: user.name,
      passwordHash: user.passwordHash,
      createdAt: user.createdAt
    }));
  }

  public async findByEmail(email: string): Promise<User | null> {
    const normalized = email.trim().toLowerCase();
    for (const user of this.users.values()) {
      if (user.email === normalized) {
        return user;
      }
    }
    return null;
  }

  public async findById(id: string): Promise<User | null> {
    return this.users.get(id) ?? null;
  }
}

export class InMemoryTaskRepository implements ITaskRepository {
  private readonly tasks = new Map<string, Task>();

  public async save(task: Task): Promise<void> {
    this.tasks.set(task.id, Task.rehydrate(task.toPrimitives()));
  }

  public async findById(id: string): Promise<Task | null> {
    const found = this.tasks.get(id);
    return found ? Task.rehydrate(found.toPrimitives()) : null;
  }

  public async findByUser(userId: string, filters?: TaskQueryFilters): Promise<Task[]> {
    const list: Task[] = [];
    for (const task of this.tasks.values()) {
      if (task.userId !== userId) continue;
      if (filters?.status && task.status !== filters.status) continue;
      if (filters?.priority && task.priority !== filters.priority) continue;
      list.push(Task.rehydrate(task.toPrimitives()));
    }
    return list.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  public async deleteById(id: string): Promise<void> {
    this.tasks.delete(id);
  }
}
