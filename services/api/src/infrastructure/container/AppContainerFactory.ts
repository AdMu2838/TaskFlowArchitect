import Redis from 'ioredis';
import { Pool } from 'pg';
import { SlaStrategyResolver } from '../../application/strategies/SlaPolicyStrategy';
import { LoginUserUseCase } from '../../application/use-cases/auth/LoginUser';
import { RegisterUserUseCase } from '../../application/use-cases/auth/RegisterUser';
import { CreateTaskUseCase } from '../../application/use-cases/tasks/CreateTask';
import { DeleteTaskUseCase } from '../../application/use-cases/tasks/DeleteTask';
import { ListTasksUseCase } from '../../application/use-cases/tasks/ListTasks';
import {
  UpdateTaskDetailsUseCase,
  UpdateTaskStatusUseCase
} from '../../application/use-cases/tasks/UpdateTask';
import { IPasswordHasher, ITokenService } from '../../domain/repositories/ISecurityPorts';
import { ITaskRepository } from '../../domain/repositories/ITaskRepository';
import { IUserRepository } from '../../domain/repositories/IUserRepository';
import { InMemoryTaskRepository, InMemoryUserRepository } from '../database/InMemoryRepositories';
import { PostgresTaskRepository } from '../database/PostgresTaskRepository';
import { PostgresUserRepository } from '../database/PostgresUserRepository';
import { RedisStreamEventPublisher } from '../messaging/EventPublishers';
import { OutboxRelay } from '../messaging/OutboxRelay';
import { BcryptPasswordHasher, JwtTokenService } from '../security/SecurityAdapters';

export interface AppContainer {
  tokenService: ITokenService;
  passwordHasher: IPasswordHasher;
  userRepo: IUserRepository;
  taskRepo: ITaskRepository;
  slaResolver: SlaStrategyResolver;
  useCases: {
    registerUser: RegisterUserUseCase;
    loginUser: LoginUserUseCase;
    createTask: CreateTaskUseCase;
    listTasks: ListTasksUseCase;
    updateTaskStatus: UpdateTaskStatusUseCase;
    updateTaskDetails: UpdateTaskDetailsUseCase;
    deleteTask: DeleteTaskUseCase;
  };
  checkHealth: () => Promise<{ postgres: string; redis: string }>;
  shutdown: () => Promise<void>;
}

export type InfrastructureDriverConfig =
  | {
      mode: 'production';
      pool: Pool;
      redis: Redis;
      redisStreamKey: string;
      jwtSecret: string;
      jwtExpiresIn: string;
    }
  | {
      mode: 'memory';
      jwtSecret: string;
      jwtExpiresIn?: string;
      bcryptRounds?: number;
    };

export class AppContainerFactory {
  public static create(config: InfrastructureDriverConfig): AppContainer {
    const tokenService = new JwtTokenService(config.jwtSecret, config.jwtExpiresIn ?? '1h');
    const passwordHasher = new BcryptPasswordHasher(
      config.mode === 'memory' ? (config.bcryptRounds ?? 4) : 10
    );
    const slaResolver = new SlaStrategyResolver();

    let userRepo: IUserRepository;
    let taskRepo: ITaskRepository;
    let checkHealth: AppContainer['checkHealth'];
    let shutdown: AppContainer['shutdown'];

    if (config.mode === 'production') {
      userRepo = new PostgresUserRepository(config.pool);
      taskRepo = new PostgresTaskRepository(config.pool);
      const publisher = new RedisStreamEventPublisher(config.redis, config.redisStreamKey);
      const stop = new AbortController();
      const relay = new OutboxRelay(config.pool, publisher).run(stop.signal);

      checkHealth = async () => {
        await config.pool.query('SELECT 1');
        const pong = await config.redis.ping().catch(() => null);
        return {
          postgres: 'up',
          redis: pong === 'PONG' ? 'up' : 'degraded'
        };
      };

      shutdown = async () => {
        stop.abort();
        await relay;
        await Promise.allSettled([config.redis.quit(), config.pool.end()]);
      };
    } else {
      userRepo = new InMemoryUserRepository();
      taskRepo = new InMemoryTaskRepository();
      checkHealth = async () => ({ postgres: 'in_memory', redis: 'in_memory' });
      shutdown = async () => {};
    }

    return {
      tokenService,
      passwordHasher,
      userRepo,
      taskRepo,
      slaResolver,
      useCases: {
        registerUser: new RegisterUserUseCase(userRepo, passwordHasher, tokenService),
        loginUser: new LoginUserUseCase(userRepo, passwordHasher, tokenService),
        createTask: new CreateTaskUseCase(taskRepo, slaResolver),
        listTasks: new ListTasksUseCase(taskRepo, slaResolver),
        updateTaskStatus: new UpdateTaskStatusUseCase(taskRepo, slaResolver),
        updateTaskDetails: new UpdateTaskDetailsUseCase(taskRepo, slaResolver),
        deleteTask: new DeleteTaskUseCase(taskRepo, slaResolver)
      },
      checkHealth,
      shutdown
    };
  }
}
