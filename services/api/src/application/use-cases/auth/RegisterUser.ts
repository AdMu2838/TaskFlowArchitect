import { PublicUser, User } from '../../../domain/entities/User';
import { ConflictError, ValidationError } from '../../../domain/errors/DomainError';
import { IPasswordHasher, ITokenService } from '../../../domain/repositories/ISecurityPorts';
import { IUserRepository } from '../../../domain/repositories/IUserRepository';

export interface RegisterUserInput {
  email: string;
  name: string;
  password: string;
}

export interface AuthOutput {
  token: string;
  user: PublicUser;
}

export class RegisterUserUseCase {
  constructor(
    private readonly userRepo: IUserRepository,
    private readonly passwordHasher: IPasswordHasher,
    private readonly tokenService: ITokenService
  ) {}

  public async execute(input: RegisterUserInput): Promise<AuthOutput> {
    if (input.password.length < 8) {
      throw new ValidationError('La contrasena debe tener al menos 8 caracteres');
    }

    const normalizedEmail = input.email.trim().toLowerCase();
    const existing = await this.userRepo.findByEmail(normalizedEmail);
    if (existing) {
      throw new ConflictError('Ya existe una cuenta registrada con ese correo');
    }

    const passwordHash = await this.passwordHasher.hash(input.password);
    const user = User.create({
      email: normalizedEmail,
      name: input.name,
      passwordHash
    });

    await this.userRepo.save(user);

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
