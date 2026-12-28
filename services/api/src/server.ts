import Redis from 'ioredis';
import { loadEnv } from './infrastructure/config/env';
import { AppContainerFactory } from './infrastructure/container/AppContainerFactory';
import { createPgPool, runMigrations } from './infrastructure/database/pgPool';
import { createHttpApp } from './presentation/app';

async function waitForDatabaseAndMigrate(
  runFn: () => Promise<void>,
  maxAttempts = 12,
  delayMs = 2000
): Promise<void> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await runFn();
      return;
    } catch (error) {
      if (attempt === maxAttempts) {
        throw error;
      }
      console.warn(
        JSON.stringify({
          level: 'warn',
          msg: `Esperando disponibilidad de PostgreSQL (${attempt}/${maxAttempts})`,
          error: error instanceof Error ? error.message : String(error)
        })
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

async function bootstrap(): Promise<void> {
  const env = loadEnv();
  const pool = createPgPool(env.DATABASE_URL);
  const redis = new Redis(env.REDIS_URL, {
    enableOfflineQueue: false,
    commandTimeout: 3000,
    maxRetriesPerRequest: 2,
    enableReadyCheck: true
  });
  redis.on('error', (error) => console.warn(JSON.stringify({ level: 'warn', msg: error.message })));

  await waitForDatabaseAndMigrate(() => runMigrations(pool));

  const container = AppContainerFactory.create({
    mode: 'production',
    pool,
    redis,
    redisStreamKey: env.REDIS_STREAM_KEY,
    jwtSecret: env.JWT_SECRET,
    jwtExpiresIn: env.JWT_EXPIRES_IN
  });

  const app = createHttpApp(container, env.CORS_ORIGIN);
  const server = app.listen(env.API_PORT, '0.0.0.0', () => {
    console.log(
      JSON.stringify({
        level: 'info',
        service: 'taskflow-api',
        port: env.API_PORT,
        env: env.NODE_ENV
      })
    );
  });

  const shutdown = async (signal: string) => {
    console.log(JSON.stringify({ level: 'info', msg: `Recibida senal ${signal}, cerrando servidor` }));
    server.close(async () => {
      await container.shutdown();
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

bootstrap().catch((error) => {
  console.error(
    JSON.stringify({
      level: 'fatal',
      msg: 'Fallo al iniciar taskflow-api',
      error: error instanceof Error ? error.message : String(error)
    })
  );
  process.exit(1);
});
