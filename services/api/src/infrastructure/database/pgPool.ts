import fs from 'node:fs/promises';
import path from 'node:path';
import { Pool } from 'pg';

export function createPgPool(connectionString: string): Pool {
  const pool = new Pool({
    connectionString,
    max: 15,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000
  });
  pool.on('error', error => console.error(JSON.stringify({ level: 'error', msg: 'PostgreSQL desconectado', error: error.message })));
  return pool;
}

export async function runMigrations(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(71001)');
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY)');
    const dir = path.resolve(__dirname, '../../../sql');
    for (const file of (await fs.readdir(dir)).filter(name => name.endsWith('.sql')).sort()) {
      const claimed = await client.query('INSERT INTO schema_migrations VALUES ($1) ON CONFLICT DO NOTHING', [file]);
      if (claimed.rowCount) await client.query(await fs.readFile(path.join(dir, file), 'utf8'));
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
