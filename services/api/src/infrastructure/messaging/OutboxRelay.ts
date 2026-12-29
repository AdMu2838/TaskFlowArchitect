import { Pool, PoolClient } from 'pg';
import { TaskDomainEvent } from '../../domain/events/TaskEvents';
import Redis from 'ioredis';

export class OutboxRelay {
  constructor(private readonly pool: Pool, private readonly redis: Redis, private readonly streamKey: string) {}

  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        await this.publishWhileLeader(signal);
      } catch (error) {
        console.error(JSON.stringify({ level: 'error', msg: 'Reintentando outbox',
          error: error instanceof Error ? error.message : String(error) }));
      }
      if (!signal.aborted) await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }

  private async publishWhileLeader(signal: AbortSignal): Promise<void> {
    const client = await this.pool.connect();
    let leader = false;
    let disconnected = false;
    const onDisconnect = () => { disconnected = true; };
    client.on('error', onDisconnect);
    try {
      const lock = await client.query('SELECT pg_try_advisory_lock(71002) AS acquired');
      leader = lock.rows[0].acquired;
      while (leader && !signal.aborted && !disconnected) {
        if (!(await this.flush(client))) await new Promise(resolve => setTimeout(resolve, 150));
      }
    } finally {
      client.off('error', onDisconnect);
      // El bloqueo pertenece a la sesión: nunca devolver la conexión líder al pool.
      client.release(leader || disconnected);
    }
  }

  private async flush(client: PoolClient): Promise<boolean> {
    const { rows } = await client.query<{ id: string; payload: TaskDomainEvent }>(
      'SELECT id, payload FROM outbox_events ORDER BY id LIMIT 25'
    );
    if (!rows.length) return false;
    for (const { payload } of rows) {
      await this.redis.xadd(this.streamKey, '*', 'event_id', payload.eventId,
        'event_type', payload.eventType, 'payload', JSON.stringify(payload));
    }
    await client.query('DELETE FROM outbox_events WHERE id = ANY($1::bigint[])', [rows.map(r => r.id)]);
    return true;
  }
}
