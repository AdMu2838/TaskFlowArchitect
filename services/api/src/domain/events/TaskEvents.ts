import { TaskPriority, TaskStatus } from '../entities/Task';

export type TaskEventType =
  | 'task.created'
  | 'task.updated'
  | 'task.completed'
  | 'task.deleted';

export type NotificationChannel =
  | 'webhook-urgent'
  | 'email-priority'
  | 'email-standard'
  | 'daily-digest';

export interface TaskEventSnapshot {
  version: number;
  id: string;
  userId: string;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  slaDeadline: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface TaskDomainEvent {
  eventId: string;
  eventType: TaskEventType;
  occurredAt: string;
  routing: {
    channel: NotificationChannel;
    slaHours: number;
  };
  task: TaskEventSnapshot;
}
