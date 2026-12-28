import { UnauthorizedError } from '../../../domain/errors/DomainError';
import { IPasswordHasher, ITokenService } from '../../../domain/repositories/ISecurityPorts';
import { IUserRepository } from '../../../domain/repositories/IUserRepository';
import { AuthOutput } from './RegisterUser';

export interface LoginUserInput {
  email: string;
  password: string;
}

export class LoginUserUseCase {
  constructor(
    private readonly userRepo: IUserRepository,
    private readonly passwordHasher: IPasswordHasher,
    private readonly tokenService: ITokenService
  ) {}

  public async execute(input: LoginUserInput): Promise<AuthOutput> {
    const normalizedEmail = input.email.trim().toLowerCase();
    const user = await this.userRepo.findByEmail(normalizedEmail);
    if (!user) {
      throw new UnauthorizedError('Correo o contrasena incorrectos');
    }

    const matches = await this.passwordHasher.verify(input.password, user.passwordHash);
    if (!matches) {
      throw new UnauthorizedError('Correo o contrasena incorrectos');
    }

    const token = this.tokenService.sign({
      sub: user.id,
      email: user.email,
      name: user.name
    });

    return {
      token,
      user: user.toPublic()
    };
  }
}
