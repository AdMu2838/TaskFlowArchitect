import { describe, expect, it } from 'vitest';
import {
  ISlaPolicyStrategy,
  SlaStrategyResolver
} from '../src/application/strategies/SlaPolicyStrategy';
import { Task } from '../src/domain/entities/Task';
import {
  ForbiddenError,
  InvalidStateTransitionError,
  ValidationError
} from '../src/domain/errors/DomainError';

describe('Task Entity & SLA Policy Strategies', () => {
  const baseDate = new Date('2026-06-01T10:00:00.000Z');
  const resolver = new SlaStrategyResolver();

  it('rechaza titulos demasiado cortos y aplica invariantes al crear', () => {
    expect(() =>
      Task.create({
        userId: 'user-1',
        title: 'a',
        priority: 'medium',
        slaDeadline: new Date('2026-06-04T10:00:00.000Z'),
        now: baseDate
      })
    ).toThrow(ValidationError);
  });

  it('gestiona transiciones validas, completedAt y bloquea estados terminales', () => {
    const deadline = resolver.resolve('high').calculateDeadline(baseDate);
    const task = Task.create({
      userId: 'user-1',
      title: 'Configurar pipeline CI',
      priority: 'high',
      slaDeadline: deadline,
      now: baseDate
    });

    expect(task.status).toBe('pending');
    expect(task.completedAt).toBeNull();

    const completedTime = new Date('2026-06-01T15:00:00.000Z');
    task.transitionTo('completed', completedTime);
    expect(task.status).toBe('completed');
    expect(task.completedAt?.toISOString()).toBe(completedTime.toISOString());

    // Reabrir tarea limpia completedAt
    const reopenTime = new Date('2026-06-01T16:00:00.000Z');
    task.transitionTo('in_progress', reopenTime);
    expect(task.status).toBe('in_progress');
    expect(task.completedAt).toBeNull();

    // Cancelar es estado terminal
    task.transitionTo('cancelled', reopenTime);
    expect(() => task.transitionTo('in_progress')).toThrow(InvalidStateTransitionError);
  });

  it('verifica propiedad de la tarea por usuario', () => {
    const task = Task.create({
      userId: 'owner-id',
      title: 'Auditar permisos IAM',
      priority: 'critical',
      slaDeadline: resolver.resolve('critical').calculateDeadline(baseDate),
      now: baseDate
    });

    expect(() => task.ensureOwnedBy('intruder-id')).toThrow(ForbiddenError);
    expect(() => task.ensureOwnedBy('owner-id')).not.toThrow();
  });

  it('calcula ventanas SLA y estado de cumplimiento segun estrategia de prioridad', () => {
    const critical = resolver.resolve('critical');
    expect(critical.slaHours).toBe(4);
    expect(critical.channel).toBe('webhook-urgent');

    const deadline = critical.calculateDeadline(baseDate);
    expect(deadline.toISOString()).toBe('2026-06-01T14:00:00.000Z');

    const task = Task.create({
      userId: 'user-1',
      title: 'Mitigar latencia en base de datos',
      priority: 'critical',
      slaDeadline: deadline,
      now: baseDate
    });

    // 1h transcurrida de 4h (25%) -> on_track
    expect(critical.evaluateCompliance(task, new Date('2026-06-01T11:00:00.000Z'))).toBe('on_track');
    // 3h15m transcurridas de 4h (>75%) -> at_risk
    expect(critical.evaluateCompliance(task, new Date('2026-06-01T13:15:00.000Z'))).toBe('at_risk');
    // 5h transcurridas (>4h) -> breached
    expect(critical.evaluateCompliance(task, new Date('2026-06-01T15:00:00.000Z'))).toBe('breached');
  });

  it('permite extender estrategias sin modificar SlaStrategyResolver (OCP)', () => {
    const customCritical: ISlaPolicyStrategy = {
      priority: 'critical',
      slaHours: 1,
      channel: 'webhook-urgent',
      calculateDeadline: (ref) => new Date(ref.getTime() + 3600_000),
      evaluateCompliance: () => 'on_track'
    };

    const customResolver = new SlaStrategyResolver([customCritical]);
    expect(customResolver.resolve('critical').slaHours).toBe(1);
  });
});
