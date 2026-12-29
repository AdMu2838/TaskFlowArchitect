import { readFileSync } from 'node:fs';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
  API_PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL es obligatorio'),
  REDIS_URL: z.string().min(1, 'REDIS_URL es obligatorio'),
  REDIS_STREAM_KEY: z.string().min(1).default('taskflow:events'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET debe tener al menos 32 caracteres'),
  JWT_EXPIRES_IN: z.string().regex(/^[1-9]\d{0,5}[smhd]$/, 'Usa una duración positiva: 30s, 15m, 8h o 7d').default('8h'),
  CORS_ORIGIN: z.string().default('*')
});

export type AppEnv = z.infer<typeof envSchema>;

export function loadEnv(rawEnv: NodeJS.ProcessEnv = process.env): AppEnv {
  const parsed = envSchema.safeParse({
    ...rawEnv,
    JWT_SECRET: rawEnv.JWT_SECRET_FILE ? readFileSync(rawEnv.JWT_SECRET_FILE, 'utf8') : rawEnv.JWT_SECRET
  });
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Configuracion de entorno invalida: ${issues}`);
  }
  if (rawEnv.POSTGRES_PASSWORD_FILE) {
    const url = new URL(parsed.data.DATABASE_URL);
    url.password = encodeURIComponent(readFileSync(rawEnv.POSTGRES_PASSWORD_FILE, 'utf8'));
    parsed.data.DATABASE_URL = url.href;
  }
  return parsed.data;
}
