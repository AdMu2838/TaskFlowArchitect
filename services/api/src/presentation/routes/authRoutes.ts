import { Router } from 'express';
import { z } from 'zod';
import { NotFoundError, UnauthorizedError } from '../../domain/errors/DomainError';
import { AppContainer } from '../../infrastructure/container/AppContainerFactory';
import { createAuthMiddleware } from '../middlewares/authMiddleware';

const password = z.string().refine(value => Buffer.byteLength(value, 'utf8') <= 72,
  'La contraseña supera el límite de 72 bytes UTF-8');

const registerSchema = z.object({
  email: z.string().email('Correo electronico invalido').max(255),
  name: z.string().trim().min(2, 'Minimo 2 caracteres').max(120),
  password: z.string().min(8, 'Minimo 8 caracteres').pipe(password)
});

const loginSchema = z.object({
  email: z.string().email('Correo electronico invalido'),
  password: z.string().min(1, 'Contrasena requerida').pipe(password)
});

export function createAuthRouter(container: AppContainer): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(container.tokenService);

  router.post('/register', async (req, res, next) => {
    try {
      const body = registerSchema.parse(req.body);
      const result = await container.useCases.registerUser.execute(body);
      res.status(201).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.post('/login', async (req, res, next) => {
    try {
      const body = loginSchema.parse(req.body);
      const result = await container.useCases.loginUser.execute(body);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.get('/me', requireAuth, async (req, res, next) => {
    try {
      if (!req.user) {
        throw new UnauthorizedError();
      }
      const user = await container.userRepo.findById(req.user.sub);
      if (!user) {
        throw new NotFoundError('Usuario');
      }
      res.status(200).json({ user: user.toPublic() });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
