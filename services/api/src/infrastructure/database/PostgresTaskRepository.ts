import { Pool } from 'pg';
import { Task, TaskPriority, TaskStatus } from '../../domain/entities/Task';
import { ConflictError } from '../../domain/errors/DomainError';
import { TaskDomainEvent } from '../../domain/events/TaskEvents';
import { ITaskRepository, PAGE_SIZE, TaskQueryFilters } from '../../domain/repositories/ITaskRepository';

interface TaskRow {
  version: number;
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

  public async commit(task: Task, event: TaskDomainEvent, requestId?: string): Promise<Task> {
    // Solo las filas modificadas producen un evento; una versión obsoleta no puede recrear una tarea.
    const params: unknown[] = [event, task.id, task.userId, task.version];
    let mutation: string;
    let claim = '';
    if (event.eventType === 'task.deleted') {
      mutation = 'DELETE FROM tasks WHERE id = $2 AND user_id = $3 AND version = $4';
    } else {
      params.push(task.title, task.description, task.status, task.priority,
        task.slaDeadline, task.updatedAt, task.completedAt);
      if (event.eventType === 'task.created') {
        params.push(task.createdAt);
        if (requestId) {
          params.push(requestId);
          claim = `claimed AS (
            INSERT INTO task_requests (user_id, request_id, task_id) VALUES ($3, $13, $2)
            ON CONFLICT DO NOTHING RETURNING task_id
          ),`;
        }
        mutation = `INSERT INTO tasks (id, user_id, version, title, description, status, priority,
                      sla_deadline, updated_at, completed_at, created_at)
                    SELECT $2, $3, $4::int + 1, $5, $6, $7, $8, $9, $10, $11, $12
                    ${claim ? 'FROM claimed' : ''}`;
      } else {
        mutation = `UPDATE tasks SET version = version + 1, title = $5, description = $6,
                      status = $7, priority = $8, sla_deadline = $9, updated_at = $10, completed_at = $11
                    WHERE id = $2 AND user_id = $3 AND version = $4`;
      }
    }
    const result = await this.pool.query(
      `WITH ${claim} changed AS (${mutation} RETURNING id)
       INSERT INTO outbox_events (payload) SELECT $1::jsonb FROM changed`, params);
    if (!result.rowCount && claim) {
      // Una creación concurrente puede confirmarse después de la instantánea del INSERT.
      const { rows } = await this.pool.query<TaskRow>(
        `SELECT t.* FROM tasks t JOIN task_requests r ON t.id = r.task_id
         WHERE r.user_id = $1 AND r.request_id = $2`, [task.userId, requestId]);
      return task.replayCreation(rows[0] ? this.mapRow(rows[0]) : null);
    }
    if (!result.rowCount) throw new ConflictError('La tarea cambió. Actualiza la lista.');
    return task.committed();
  }

  public async findById(id: string): Promise<Task | null> {
    const result = await this.pool.query<TaskRow>(
      `SELECT id, version, user_id, title, description, status, priority,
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

    if (filters?.before) {
      params.push(filters.before.createdAt, filters.before.id);
      conditions.push(`(created_at, id) < ($${params.length - 1}, $${params.length})`);
    }
    const result = await this.pool.query<TaskRow>(
      `SELECT id, version, user_id, title, description, status, priority,
               sla_deadline, created_at, updated_at, completed_at
        FROM tasks
        WHERE ${conditions.join(' AND ')}
        ORDER BY created_at DESC, id DESC LIMIT ${PAGE_SIZE + 1}`,
      params
    );

    return result.rows.map((row) => this.mapRow(row));
  }

  private mapRow(row: TaskRow): Task {
    return Task.rehydrate({
      version: row.version,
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
