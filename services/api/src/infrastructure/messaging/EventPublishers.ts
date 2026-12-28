import Redis from 'ioredis';
import { TaskDomainEvent } from '../../domain/events/TaskEvents';
import { IEventPublisher } from '../../domain/repositories/IEventPublisher';

export class RedisStreamEventPublisher implements IEventPublisher {
  constructor(
    private readonly redis: Redis,
    private readonly streamKey: string
  ) {}

  public async publish(event: TaskDomainEvent): Promise<void> {
    await this.redis.xadd(this.streamKey, '*', 'event_id', event.eventId,
      'event_type', event.eventType, 'payload', JSON.stringify(event));
  }
}
