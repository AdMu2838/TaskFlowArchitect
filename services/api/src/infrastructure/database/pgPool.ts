import fs from 'node:fs/promises';
import path from 'node:path';
import { Pool } from 'pg';

export function createPgPool(connectionString: string): Pool {
  return new Pool({
    connectionString,
    max: 15,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000
  });
}

export async function runMigrations(pool: Pool): Promise<void> {
  const sqlPath = path.resolve(__dirname, '../../../sql/001_init.sql');
  const sql = await fs.readFile(sqlPath, 'utf8');
  await pool.query(sql);
}
