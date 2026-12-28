import { randomUUID } from 'node:crypto';
import { ValidationError } from '../errors/DomainError';

export interface UserProps {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  createdAt: Date;
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  createdAt: string;
}

export class User {
  private readonly props: UserProps;

  private constructor(props: UserProps) {
    this.props = props;
  }

  public static create(params: {
    email: string;
    name: string;
    passwordHash: string;
    now?: Date;
  }): User {
    const normalizedEmail = params.email.trim().toLowerCase();
    const trimmedName = params.name.trim();

    if (!normalizedEmail.includes('@') || normalizedEmail.length < 5) {
      throw new ValidationError('Formato de correo invalido');
    }
    if (trimmedName.length < 2 || trimmedName.length > 120) {
      throw new ValidationError('El nombre debe tener entre 2 y 120 caracteres');
    }

    return new User({
      id: randomUUID(),
      email: normalizedEmail,
      name: trimmedName,
      passwordHash: params.passwordHash,
      createdAt: params.now ?? new Date()
    });
  }

  public static rehydrate(props: UserProps): User {
    return new User(props);
  }

  get id(): string {
    return this.props.id;
  }

  get email(): string {
    return this.props.email;
  }

  get name(): string {
    return this.props.name;
  }

  get passwordHash(): string {
    return this.props.passwordHash;
  }

  get createdAt(): Date {
    return this.props.createdAt;
  }

  public toPublic(): PublicUser {
    return {
      id: this.props.id,
      email: this.props.email,
      name: this.props.name,
      createdAt: this.props.createdAt.toISOString()
    };
  }
}
