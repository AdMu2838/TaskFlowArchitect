import { NextFunction, Request, Response } from 'express';
import { UnauthorizedError } from '../../domain/errors/DomainError';
import { ITokenService, TokenPayload } from '../../domain/repositories/ISecurityPorts';

declare global {
  namespace Express {
    interface Request {
      user?: TokenPayload;
    }
  }
}

export function createAuthMiddleware(tokenService: ITokenService) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      const header = req.headers.authorization;
      if (!header || !header.startsWith('Bearer ')) {
        throw new UnauthorizedError('Cabecera Authorization Bearer requerida');
      }
      const token = header.slice('Bearer '.length).trim();
      if (!token) {
        throw new UnauthorizedError('Token vacio');
      }
      req.user = tokenService.verify(token);
      next();
    } catch (error) {
      next(error);
    }
  };
}
