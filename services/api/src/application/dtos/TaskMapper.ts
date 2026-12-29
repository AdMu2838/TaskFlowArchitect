import { randomUUID } from 'node:crypto';
import { Task } from '../../domain/entities/Task';
import { TaskDomainEvent, TaskEventType } from '../../domain/events/TaskEvents';
import {
  ISlaPolicyStrategy,
  SlaComplianceStatus,
  SlaStrategyResolver
} from '../strategies/SlaPolicyStrategy';

export interface TaskResponseDto {
  version: number;
  id: string;
  userId: string;
  title: string;
  description: string;
  status: Task['status'];
  priority: Task['priority'];
  slaDeadline: string;
  slaStatus: SlaComplianceStatus;
  notificationChannel: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export function toTaskResponseDto(
  task: Task,
  slaResolver: SlaStrategyResolver,
  now: Date = new Date()
): TaskResponseDto {
  const strategy = slaResolver.resolve(task.priority);
  return {
    version: task.version,
    id: task.id,
    userId: task.userId,
    title: task.title,
    description: task.description,
    status: task.status,
    priority: task.priority,
    slaDeadline: task.slaDeadline.toISOString(),
    slaStatus: strategy.evaluateCompliance(task, now),
    notificationChannel: strategy.channel,
    createdAt: task.createdAt.toISOString(),
    updatedAt: task.updatedAt.toISOString(),
    completedAt: task.completedAt ? task.completedAt.toISOString() : null
  };
}

export function buildTaskEvent(
  eventType: TaskEventType,
  task: Task,
  strategy: ISlaPolicyStrategy,
  occurredAt: Date = new Date()
): TaskDomainEvent {
  return {
    eventId: randomUUID(),
    eventType,
    occurredAt: occurredAt.toISOString(),
    routing: {
      channel: strategy.channel,
      slaHours: strategy.slaHours
    },
    task: {
      version: task.version + 1,
      id: task.id,
      userId: task.userId,
      title: task.title,
      status: task.status,
      priority: task.priority,
      slaDeadline: task.slaDeadline.toISOString(),
      createdAt: task.createdAt.toISOString(),
      updatedAt: task.updatedAt.toISOString(),
      completedAt: task.completedAt ? task.completedAt.toISOString() : null
    }
  };
}
