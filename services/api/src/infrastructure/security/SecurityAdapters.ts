import bcrypt from 'bcryptjs';
import jwt, { SignOptions } from 'jsonwebtoken';
import { UnauthorizedError } from '../../domain/errors/DomainError';
import {
  IPasswordHasher,
  ITokenService,
  TokenPayload
} from '../../domain/repositories/ISecurityPorts';

export class BcryptPasswordHasher implements IPasswordHasher {
  constructor(private readonly rounds: number = 10) {}

  public async hash(plain: string): Promise<string> {
    return bcrypt.hash(plain, this.rounds);
  }

  public async verify(plain: string, hashed: string): Promise<boolean> {
    return bcrypt.compare(plain, hashed);
  }
}

export class JwtTokenService implements ITokenService {
  constructor(
    private readonly secret: string,
    private readonly expiresIn: string = '8h'
  ) {}

  public sign(payload: TokenPayload): string {
    const options: SignOptions = {
      algorithm: 'HS256',
      expiresIn: this.expiresIn as SignOptions['expiresIn']
    };
    return jwt.sign(payload, this.secret, options);
  }

  public verify(token: string): TokenPayload {
    try {
      const decoded = jwt.verify(token, this.secret, { algorithms: ['HS256'] });
      if (
        typeof decoded !== 'object' ||
        decoded === null ||
        typeof decoded.sub !== 'string' ||
        typeof decoded.email !== 'string' ||
        typeof decoded.name !== 'string'
      ) {
        throw new UnauthorizedError('Estructura de token invalida');
      }
      return {
        sub: decoded.sub,
        email: decoded.email,
        name: decoded.name
      };
    } catch (error) {
      if (error instanceof UnauthorizedError) {
        throw error;
      }
      throw new UnauthorizedError('Token JWT invalido o expirado');
    }
  }
}
