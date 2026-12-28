import Redis from 'ioredis';
import { TaskDomainEvent } from '../../domain/events/TaskEvents';
import { IEventPublisher } from '../../domain/repositories/IEventPublisher';

export class RedisStreamEventPublisher implements IEventPublisher {
  constructor(
    private readonly redis: Redis,
    private readonly streamKey: string
  ) {}

  public async publish(event: TaskDomainEvent): Promise<void> {
    const serialized = JSON.stringify(event);
    try {
      await this.redis.xadd(
        this.streamKey,
        'MAXLEN',
        '~',
        '10000',
        '*',
        'event_id',
        event.eventId,
        'event_type',
        event.eventType,
        'payload',
        serialized
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          level: 'error',
          msg: 'Fallo al publicar evento en Redis Stream',
          eventId: event.eventId,
          eventType: event.eventType,
          error: error instanceof Error ? error.message : String(error)
        })
      );
    }
  }
}

export class InMemoryEventPublisher implements IEventPublisher {
  public readonly events: TaskDomainEvent[] = [];

  public async publish(event: TaskDomainEvent): Promise<void> {
    this.events.push(event);
  }
}
