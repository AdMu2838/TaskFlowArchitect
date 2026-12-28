import { Pool } from 'pg';
import { TaskDomainEvent } from '../../domain/events/TaskEvents';
import { IEventPublisher } from '../../domain/repositories/IEventPublisher';

export class OutboxRelay {
  constructor(private readonly pool: Pool, private readonly publisher: IEventPublisher) {}

  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        if (await this.flush()) continue;
        await new Promise(resolve => setTimeout(resolve, 150));
      } catch (error) {
        console.error(JSON.stringify({ level: 'error', msg: 'Reintentando outbox',
          error: error instanceof Error ? error.message : String(error) }));
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
    }
  }

  private async flush(): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Las réplicas esperan el mismo lote para no adelantar eventos de la misma tarea.
      const { rows } = await client.query<{ id: string; payload: TaskDomainEvent }>(
        'SELECT id, payload FROM outbox_events ORDER BY id LIMIT 25 FOR UPDATE'
      );
      for (const row of rows) await this.publisher.publish(row.payload);
      if (rows.length) {
        await client.query('DELETE FROM outbox_events WHERE id = ANY($1::bigint[])', [rows.map(r => r.id)]);
      }
      await client.query('COMMIT');
      return rows.length > 0;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
