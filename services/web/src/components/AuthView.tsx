import { FormEvent, useState } from 'react';
import { ArrowRight, Check, Circle, CircleDashed, Eye, EyeOff, LockKeyhole, Mail, UserRound } from 'lucide-react';
import { apiClient } from '../api/client';
import type { AuthResponse } from '../types';
import { Brand } from './Brand';

function Illustration() {
  return (
    <div className="illustration" aria-hidden="true">
      <svg viewBox="0 0 520 360" fill="none" className="flight">
        <path d="M-40 246C68 300 151 185 78 163C8 141 20 363 306 296S401 143 385 199C366 257 553 145 439 54"
          stroke="#9792ed" strokeDasharray="6 8" strokeLinecap="round" strokeWidth="2.5" />
        <path d="M375 39 471 7 439 92 420 59Z" fill="#6559ef" />
        <path d="m420 59 51-52-62 44-3 30Z" fill="#ada7fc" />
        <path d="m406 81 14-22 7 12Z" fill="#4338ca" />
        <path d="M76 36q1 19 19 20-18 1-19 20-1-19-19-20 18-1 19-20M443 267q1 15 15 16-14 1-15 16-1-15-15-16 14-1 15-16" fill="#8179ec" />
        <circle cx="111" cy="30" r="5" fill="#ffb55d" />
        <circle cx="467" cy="252" r="4" fill="#8b80ef" />
      </svg>
      <div className="sample sample-one"><CircleDashed /><span>Planificar la semana</span><i /></div>
      <div className="sample sample-two"><Circle /><span>Diseñar la propuesta</span><i /></div>
      <div className="sample sample-three"><Check /><span>Presentar el proyecto</span><i /></div>
    </div>
  );
}

export function AuthView({ onAuthenticated }: { onAuthenticated: (auth: AuthResponse) => void }) {
  const [register, setRegister] = useState(true);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (new TextEncoder().encode(password).length > 72) {
      setError('La contraseña supera el límite de 72 bytes UTF-8.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      onAuthenticated(register
        ? await apiClient.register({ email, name, password })
        : await apiClient.login({ email, password }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo iniciar la sesión.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="auth">
      <section className="welcome">
        <Brand />
        <Illustration />
        <h2>Tus tareas, <em>en orden.</em></h2>
        <p>Organizá tus prioridades y seguí tu progreso en un solo lugar.</p>
      </section>
      <section className="access">
        <form onSubmit={handleSubmit} className="stack">
          <header>
            <h1>{register ? 'Creá tu cuenta' : '¡Hola de nuevo!'}</h1>
            <p>{register ? 'Empezá a organizar tus tareas con TaskFlow.' : 'Ingresá para continuar con tus tareas.'}</p>
          </header>
          {error && <p className="alert" role="alert">{error}</p>}
          {register && (
            <label className="field">
              Nombre
              <span className="control"><UserRound />
                <input required minLength={2} maxLength={120} autoComplete="name" value={name}
                  onChange={e => setName(e.target.value)} placeholder="Tu nombre" disabled={submitting} />
              </span>
            </label>
          )}
          <label className="field">
            Correo electrónico
            <span className="control"><Mail />
              <input type="email" required maxLength={255} autoComplete="email" value={email}
                onChange={e => setEmail(e.target.value)} placeholder="nombre@ejemplo.com" disabled={submitting} />
            </span>
          </label>
          <div className="field">
            <label htmlFor="password">Contraseña</label>
            <div className="control"><LockKeyhole />
              <input id="password" type={visible ? 'text' : 'password'} required minLength={register ? 8 : 1}
                autoComplete={register ? 'new-password' : 'current-password'} value={password}
                onChange={e => setPassword(e.target.value)} placeholder={register ? 'Mínimo 8 caracteres' : 'Tu contraseña'}
                disabled={submitting} />
              <button type="button" className="icon" onClick={() => setVisible(!visible)}
                aria-label={visible ? 'Ocultar contraseña' : 'Mostrar contraseña'}>{visible ? <EyeOff /> : <Eye />}</button>
            </div>
          </div>
          <button className="btn primary" disabled={submitting}>
            {submitting ? 'Procesando…' : register ? 'Crear cuenta' : 'Iniciar sesión'} <ArrowRight />
          </button>
          <p className="switch">{register ? '¿Ya tenés una cuenta?' : '¿Todavía no tenés cuenta?'}{' '}
            <button type="button" className="link" disabled={submitting} onClick={() => {
              setRegister(!register);
              setVisible(false);
              setError('');
            }}>{register ? 'Iniciá sesión' : 'Creá una cuenta'}</button>
          </p>
        </form>
      </section>
    </main>
  );
}
