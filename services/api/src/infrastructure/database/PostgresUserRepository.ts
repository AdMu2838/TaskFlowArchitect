import { Pool } from 'pg';
import { User } from '../../domain/entities/User';
import { IUserRepository } from '../../domain/repositories/IUserRepository';
import { ConflictError } from '../../domain/errors/DomainError';

interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  created_at: Date | string;
}

export class PostgresUserRepository implements IUserRepository {
  constructor(private readonly pool: Pool) {}

  public async save(user: User): Promise<void> {
    const result = await this.pool.query(
      `INSERT INTO users (id, email, name, password_hash, created_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (email) DO NOTHING`,
      [user.id, user.email, user.name, user.passwordHash, user.createdAt]
    );
    if (!result.rowCount) throw new ConflictError('Ya existe una cuenta registrada con ese correo');
  }

  public async findByEmail(email: string): Promise<User | null> {
    const result = await this.pool.query<UserRow>(
      `SELECT id, email, name, password_hash, created_at
       FROM users
       WHERE email = $1
       LIMIT 1`,
      [email.trim().toLowerCase()]
    );
    const row = result.rows[0];
    return row ? this.mapRow(row) : null;
  }

  public async findById(id: string): Promise<User | null> {
    const result = await this.pool.query<UserRow>(
      `SELECT id, email, name, password_hash, created_at
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [id]
    );
    const row = result.rows[0];
    return row ? this.mapRow(row) : null;
  }

  private mapRow(row: UserRow): User {
    return User.rehydrate({
      id: row.id,
      email: row.email,
      name: row.name,
      passwordHash: row.password_hash,
      createdAt: new Date(row.created_at)
    });
  }
}
