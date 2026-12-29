import { randomUUID } from 'node:crypto';
import {
  ConflictError,
  ForbiddenError,
  InvalidStateTransitionError,
  ValidationError
} from '../errors/DomainError';

export const TASK_STATUSES = ['pending', 'in_progress', 'completed', 'cancelled'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_PRIORITIES = ['low', 'medium', 'high', 'critical'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export interface TaskProps {
  version: number;
  id: string;
  userId: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  slaDeadline: Date;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
}

const ALLOWED_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  pending: ['in_progress', 'completed', 'cancelled'],
  in_progress: ['pending', 'completed', 'cancelled'],
  completed: ['in_progress'],
  cancelled: []
};

export class Task {
  private props: TaskProps;

  private constructor(props: TaskProps) {
    this.props = { ...props };
  }

  public static create(params: {
    userId: string;
    title: string;
    description?: string;
    priority: TaskPriority;
    slaDeadline: Date;
    now?: Date;
  }): Task {
    const cleanTitle = params.title.trim();
    if (cleanTitle.length < 2 || cleanTitle.length > 200) {
      throw new ValidationError('El titulo de la tarea debe tener entre 2 y 200 caracteres');
    }

    const now = params.now ?? new Date();
    return new Task({
      version: 0,
      id: randomUUID(),
      userId: params.userId,
      title: cleanTitle,
      description: (params.description ?? '').trim(),
      status: 'pending',
      priority: params.priority,
      slaDeadline: params.slaDeadline,
      createdAt: now,
      updatedAt: now,
      completedAt: null
    });
  }

  public static rehydrate(props: TaskProps): Task {
    return new Task(props);
  }

  get version(): number {
    return this.props.version;
  }

  get id(): string {
    return this.props.id;
  }

  get userId(): string {
    return this.props.userId;
  }

  get title(): string {
    return this.props.title;
  }

  get description(): string {
    return this.props.description;
  }

  get status(): TaskStatus {
    return this.props.status;
  }

  get priority(): TaskPriority {
    return this.props.priority;
  }

  get slaDeadline(): Date {
    return this.props.slaDeadline;
  }

  get createdAt(): Date {
    return this.props.createdAt;
  }

  get updatedAt(): Date {
    return this.props.updatedAt;
  }

  get completedAt(): Date | null {
    return this.props.completedAt;
  }

  public ensureOwnedBy(requesterId: string): void {
    if (this.props.userId !== requesterId) {
      throw new ForbiddenError('No puedes acceder ni modificar tareas de otro usuario');
    }
  }

  public ensureVersion(expected: number): void {
    if (this.version !== expected) throw new ConflictError('La tarea cambió. Actualiza la lista.');
  }

  public committed(): Task {
    return new Task({ ...this.props, version: this.version + 1 });
  }

  public replayCreation(saved: Task | null): Task {
    if (!saved || saved.userId !== this.userId || saved.title !== this.title ||
        saved.description !== this.description || saved.priority !== this.priority) {
      throw new ConflictError('La solicitud ya se usó. Actualiza la lista.');
    }
    return saved;
  }

  public transitionTo(nextStatus: TaskStatus, now: Date = new Date()): boolean {
    if (this.props.status === nextStatus) {
      return false;
    }

    const allowed = ALLOWED_TRANSITIONS[this.props.status];
    if (!allowed.includes(nextStatus)) {
      throw new InvalidStateTransitionError(this.props.status, nextStatus);
    }

    this.props.status = nextStatus;
    this.props.updatedAt = now;

    if (nextStatus === 'completed') {
      this.props.completedAt = now;
    } else if (nextStatus === 'in_progress' || nextStatus === 'pending') {
      this.props.completedAt = null;
    }

    return true;
  }

  public updateContent(
    params: {
      title?: string;
      description?: string;
      priority?: TaskPriority;
      slaDeadline?: Date;
    },
    now: Date = new Date()
  ): void {
    if (this.props.status === 'cancelled') {
      throw new ValidationError('No se puede editar una tarea cancelada');
    }

    if (params.title !== undefined) {
      const cleanTitle = params.title.trim();
      if (cleanTitle.length < 2 || cleanTitle.length > 200) {
        throw new ValidationError('El titulo de la tarea debe tener entre 2 y 200 caracteres');
      }
      this.props.title = cleanTitle;
    }

    if (params.description !== undefined) {
      this.props.description = params.description.trim();
    }

    if (params.priority !== undefined) {
      this.props.priority = params.priority;
    }

    if (params.slaDeadline !== undefined) {
      this.props.slaDeadline = params.slaDeadline;
    }

    this.props.updatedAt = now;
  }

  public toPrimitives(): TaskProps {
    return { ...this.props };
  }
}
