import { Pool } from 'pg';
import { Task, TaskPriority, TaskStatus } from '../../domain/entities/Task';
import { ITaskRepository, TaskQueryFilters } from '../../domain/repositories/ITaskRepository';

interface TaskRow {
  id: string;
  user_id: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  sla_deadline: Date | string;
  created_at: Date | string;
  updated_at: Date | string;
  completed_at: Date | string | null;
}

export class PostgresTaskRepository implements ITaskRepository {
  constructor(private readonly pool: Pool) {}

  public async save(task: Task): Promise<void> {
    await this.pool.query(
      `INSERT INTO tasks (
         id, user_id, title, description, status, priority,
         sla_deadline, created_at, updated_at, completed_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (id) DO UPDATE SET
         title = EXCLUDED.title,
         description = EXCLUDED.description,
         status = EXCLUDED.status,
         priority = EXCLUDED.priority,
         sla_deadline = EXCLUDED.sla_deadline,
         updated_at = EXCLUDED.updated_at,
         completed_at = EXCLUDED.completed_at`,
      [
        task.id,
        task.userId,
        task.title,
        task.description,
        task.status,
        task.priority,
        task.slaDeadline,
        task.createdAt,
        task.updatedAt,
        task.completedAt
      ]
    );
  }

  public async findById(id: string): Promise<Task | null> {
    const result = await this.pool.query<TaskRow>(
      `SELECT id, user_id, title, description, status, priority,
              sla_deadline, created_at, updated_at, completed_at
       FROM tasks
       WHERE id = $1
       LIMIT 1`,
      [id]
    );
    const row = result.rows[0];
    return row ? this.mapRow(row) : null;
  }

  public async findByUser(userId: string, filters?: TaskQueryFilters): Promise<Task[]> {
    const conditions: string[] = ['user_id = $1'];
    const params: unknown[] = [userId];

    if (filters?.status) {
      params.push(filters.status);
      conditions.push(`status = $${params.length}`);
    }

    if (filters?.priority) {
      params.push(filters.priority);
      conditions.push(`priority = $${params.length}`);
    }

    const result = await this.pool.query<TaskRow>(
      `SELECT id, user_id, title, description, status, priority,
              sla_deadline, created_at, updated_at, completed_at
       FROM tasks
       WHERE ${conditions.join(' AND ')}
       ORDER BY created_at DESC`,
      params
    );

    return result.rows.map((row) => this.mapRow(row));
  }

  public async deleteById(id: string): Promise<void> {
    await this.pool.query('DELETE FROM tasks WHERE id = $1', [id]);
  }

  private mapRow(row: TaskRow): Task {
    return Task.rehydrate({
      id: row.id,
      userId: row.user_id,
      title: row.title,
      description: row.description,
      status: row.status,
      priority: row.priority,
      slaDeadline: new Date(row.sla_deadline),
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
      completedAt: row.completed_at ? new Date(row.completed_at) : null
    });
  }
}
