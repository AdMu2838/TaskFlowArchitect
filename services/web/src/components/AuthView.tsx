import { FormEvent, useState } from 'react';
import { apiClient } from '../api/client';
import type { AuthResponse } from '../types';

interface AuthViewProps {
  onAuthenticated: (auth: AuthResponse) => void;
}

export function AuthView({ onAuthenticated }: AuthViewProps) {
  const [mode, setMode] = useState<'login' | 'register'>('register');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fillDemoCredentials = () => {
    setMode('register');
    setName('Evaluador Tecnico');
    setEmail('evaluador@taskflow.local');
    setPassword('TaskFlow2026!');
    setError(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);

    try {
      const response =
        mode === 'register'
          ? await apiClient.register({ email, name, password })
          : await apiClient.login({ email, password });
      onAuthenticated(response);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error inesperado de autenticacion');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-wrapper">
      <div className="card auth-card">
        <header className="auth-header">
          <h1>TaskFlow Architect</h1>
          <p className="muted">
            Sistema distribuido de gestion de tareas (Node.js API + Redis Streams + Python Worker)
          </p>
        </header>

        <div className="tabs" role="tablist">
          <button
            type="button"
            className={mode === 'register' ? 'tab active' : 'tab'}
            onClick={() => {
              setMode('register');
              setError(null);
            }}
          >
            Crear cuenta
          </button>
          <button
            type="button"
            className={mode === 'login' ? 'tab active' : 'tab'}
            onClick={() => {
              setMode('login');
              setError(null);
            }}
          >
            Iniciar sesion
          </button>
        </div>

        {error && (
          <div className="alert alert-error" role="alert">
            <span>{error}</span>
            <button type="button" className="btn-link" onClick={() => setError(null)}>
              Cerrar
            </button>
          </div>
        )}

        <form onSubmit={handleSubmit} className="stack">
          {mode === 'register' && (
            <label className="field">
              <span>Nombre</span>
              <input
                type="text"
                required
                minLength={2}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ej. Evaluador Tecnico"
                disabled={submitting}
              />
            </label>
          )}

          <label className="field">
            <span>Correo electronico</span>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="usuario@empresa.com"
              disabled={submitting}
            />
          </label>

          <label className="field">
            <span>Contrasena</span>
            <input
              type="password"
              required
              minLength={mode === 'register' ? 8 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimo 8 caracteres"
              disabled={submitting}
            />
          </label>

          <div className="row-actions">
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting
                ? 'Procesando...'
                : mode === 'register'
                  ? 'Registrar e ingresar'
                  : 'Ingresar'}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={fillDemoCredentials}
              disabled={submitting}
            >
              Autocompletar demo
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
