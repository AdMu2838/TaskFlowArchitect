import cors from 'cors';
import express, { Express } from 'express';
import helmet from 'helmet';
import path from 'node:path';
import { AppContainer } from '../infrastructure/container/AppContainerFactory';
import { errorHandler } from './middlewares/errorHandler';
import { createAuthRouter } from './routes/authRoutes';
import { createTaskRouter } from './routes/taskRoutes';

export function createHttpApp(container: AppContainer, corsOrigin: string = '*'): Express {
  const app = express();

  app.use(helmet());
  app.use(
    cors({
      origin: corsOrigin,
      methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Task-Version']
    })
  );
  app.use(express.json({ limit: '100kb' }));

  app.get('/api/openapi.yaml', (_req, res) => {
    res.type('application/yaml').sendFile(path.resolve(__dirname, '../../openapi.yaml'));
  });

  app.get('/api/health', async (_req, res) => {
    try {
      const dependencies = await container.checkHealth();
      res.status(200).json({
        service: 'taskflow-api',
        status: dependencies.redis === 'degraded' ? 'degraded' : 'ok',
        dependencies,
        timestamp: new Date().toISOString()
      });
    } catch {
      res.status(503).json({
        service: 'taskflow-api',
        status: 'degraded'
      });
    }
  });

  app.use('/api/auth', createAuthRouter(container));
  app.use('/api/tasks', createTaskRouter(container));

  app.use((_req, res) => {
    res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: 'Endpoint no encontrado'
      }
    });
  });

  app.use(errorHandler);

  return app;
}
