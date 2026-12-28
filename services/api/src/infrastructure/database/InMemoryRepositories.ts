import { Task } from '../../domain/entities/Task';
import { User } from '../../domain/entities/User';
import { TaskDomainEvent } from '../../domain/events/TaskEvents';
import { ConflictError } from '../../domain/errors/DomainError';
import { ITaskRepository, TaskQueryFilters } from '../../domain/repositories/ITaskRepository';
import { IUserRepository } from '../../domain/repositories/IUserRepository';

export class InMemoryUserRepository implements IUserRepository {
  private readonly users = new Map<string, User>();

  public async save(user: User): Promise<void> {
    for (const current of this.users.values()) {
      if (current.email === user.email && current.id !== user.id) {
        throw new ConflictError('Ya existe una cuenta registrada con ese correo');
      }
    }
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
  public readonly events: TaskDomainEvent[] = [];

  public async commit(task: Task, event: TaskDomainEvent): Promise<void> {
    const current = this.tasks.get(task.id);
    const isCreate = event.eventType === 'task.created';
    if (isCreate ? current !== undefined : current?.version !== task.version) {
      throw new ConflictError('La tarea cambió. Actualiza la lista.');
    }
    if (event.eventType === 'task.deleted') {
      this.tasks.delete(task.id);
    } else {
      this.tasks.set(task.id, Task.rehydrate({ ...task.toPrimitives(), version: task.version + 1 }));
    }
    this.events.push(event);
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
}
