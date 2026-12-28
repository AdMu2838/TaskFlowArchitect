import { Task, TaskPriority } from '../../domain/entities/Task';
import { ValidationError } from '../../domain/errors/DomainError';
import { NotificationChannel } from '../../domain/events/TaskEvents';

export type SlaComplianceStatus =
  | 'completed_on_time'
  | 'completed_late'
  | 'on_track'
  | 'at_risk'
  | 'breached'
  | 'cancelled';

export interface ISlaPolicyStrategy {
  readonly priority: TaskPriority;
  readonly slaHours: number;
  readonly channel: NotificationChannel;
  calculateDeadline(referenceDate: Date): Date;
  evaluateCompliance(task: Task, now?: Date): SlaComplianceStatus;
}

abstract class BaseSlaPolicyStrategy implements ISlaPolicyStrategy {
  abstract readonly priority: TaskPriority;
  abstract readonly slaHours: number;
  abstract readonly channel: NotificationChannel;

  public calculateDeadline(referenceDate: Date): Date {
    return new Date(referenceDate.getTime() + this.slaHours * 60 * 60 * 1000);
  }

  public evaluateCompliance(task: Task, now: Date = new Date()): SlaComplianceStatus {
    if (task.status === 'cancelled') {
      return 'cancelled';
    }

    const deadlineMs = task.slaDeadline.getTime();
    if (task.status === 'completed' && task.completedAt) {
      return task.completedAt.getTime() <= deadlineMs ? 'completed_on_time' : 'completed_late';
    }

    const nowMs = now.getTime();
    if (nowMs > deadlineMs) {
      return 'breached';
    }

    const totalWindowMs = deadlineMs - task.createdAt.getTime();
    const elapsedMs = nowMs - task.createdAt.getTime();
    if (totalWindowMs > 0 && elapsedMs / totalWindowMs >= 0.75) {
      return 'at_risk';
    }

    return 'on_track';
  }
}

export class CriticalSlaStrategy extends BaseSlaPolicyStrategy {
  readonly priority = 'critical' as const;
  readonly slaHours = 4;
  readonly channel = 'webhook-urgent' as const;
}

export class HighSlaStrategy extends BaseSlaPolicyStrategy {
  readonly priority = 'high' as const;
  readonly slaHours = 24;
  readonly channel = 'email-priority' as const;
}

export class MediumSlaStrategy extends BaseSlaPolicyStrategy {
  readonly priority = 'medium' as const;
  readonly slaHours = 72;
  readonly channel = 'email-standard' as const;
}

export class LowSlaStrategy extends BaseSlaPolicyStrategy {
  readonly priority = 'low' as const;
  readonly slaHours = 168;
  readonly channel = 'daily-digest' as const;
}

export class SlaStrategyResolver {
  private readonly strategies = new Map<TaskPriority, ISlaPolicyStrategy>();

  constructor(customStrategies?: Iterable<ISlaPolicyStrategy>) {
    const registered = customStrategies ?? [
      new CriticalSlaStrategy(),
      new HighSlaStrategy(),
      new MediumSlaStrategy(),
      new LowSlaStrategy()
    ];

    for (const strategy of registered) {
      this.strategies.set(strategy.priority, strategy);
    }
  }

  public resolve(priority: TaskPriority): ISlaPolicyStrategy {
    const strategy = this.strategies.get(priority);
    if (!strategy) {
      throw new ValidationError(`No existe estrategia SLA registrada para prioridad: ${priority}`);
    }
    return strategy;
  }
}
