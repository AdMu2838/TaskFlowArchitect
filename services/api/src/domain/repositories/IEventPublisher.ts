import { TaskDomainEvent } from '../events/TaskEvents';

export interface IEventPublisher {
  publish(event: TaskDomainEvent): Promise<void>;
}
