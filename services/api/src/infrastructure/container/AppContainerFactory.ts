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
import { IEventPublisher } from '../../domain/repositories/IEventPublisher';
import { IPasswordHasher, ITokenService } from '../../domain/repositories/ISecurityPorts';
import { ITaskRepository } from '../../domain/repositories/ITaskRepository';
import { IUserRepository } from '../../domain/repositories/IUserRepository';
import { InMemoryTaskRepository, InMemoryUserRepository } from '../database/InMemoryRepositories';
import { PostgresTaskRepository } from '../database/PostgresTaskRepository';
import { PostgresUserRepository } from '../database/PostgresUserRepository';
import { InMemoryEventPublisher, RedisStreamEventPublisher } from '../messaging/EventPublishers';
import { BcryptPasswordHasher, JwtTokenService } from '../security/SecurityAdapters';

export interface AppContainer {
  tokenService: ITokenService;
  passwordHasher: IPasswordHasher;
  userRepo: IUserRepository;
  taskRepo: ITaskRepository;
  eventPublisher: IEventPublisher;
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
    let eventPublisher: IEventPublisher;
    let checkHealth: AppContainer['checkHealth'];
    let shutdown: AppContainer['shutdown'];

    if (config.mode === 'production') {
      userRepo = new PostgresUserRepository(config.pool);
      taskRepo = new PostgresTaskRepository(config.pool);
      eventPublisher = new RedisStreamEventPublisher(config.redis, config.redisStreamKey);

      checkHealth = async () => {
        await config.pool.query('SELECT 1');
        const pong = await config.redis.ping();
        return {
          postgres: 'up',
          redis: pong === 'PONG' ? 'up' : 'degraded'
        };
      };

      shutdown = async () => {
        await Promise.allSettled([config.redis.quit(), config.pool.end()]);
      };
    } else {
      userRepo = new InMemoryUserRepository();
      taskRepo = new InMemoryTaskRepository();
      eventPublisher = new InMemoryEventPublisher();
      checkHealth = async () => ({ postgres: 'in_memory', redis: 'in_memory' });
      shutdown = async () => {};
    }

    return {
      tokenService,
      passwordHasher,
      userRepo,
      taskRepo,
      eventPublisher,
      slaResolver,
      useCases: {
        registerUser: new RegisterUserUseCase(userRepo, passwordHasher, tokenService),
        loginUser: new LoginUserUseCase(userRepo, passwordHasher, tokenService),
        createTask: new CreateTaskUseCase(taskRepo, eventPublisher, slaResolver),
        listTasks: new ListTasksUseCase(taskRepo, slaResolver),
        updateTaskStatus: new UpdateTaskStatusUseCase(taskRepo, eventPublisher, slaResolver),
        updateTaskDetails: new UpdateTaskDetailsUseCase(taskRepo, eventPublisher, slaResolver),
        deleteTask: new DeleteTaskUseCase(taskRepo, eventPublisher, slaResolver)
      },
      checkHealth,
      shutdown
    };
  }
}
