import { FormEvent, useRef, useState } from 'react';
import type { TaskItem, TaskPriority, TaskStatus } from '../types';

interface TaskBoardProps {
  tasks: TaskItem[];
  loading: boolean;
  changingTask: boolean;
  statusFilter: TaskStatus | '';
  priorityFilter: TaskPriority | '';
  onFilterChange: (next: { status: TaskStatus | ''; priority: TaskPriority | '' }) => void;
  onCreateTask: (payload: {
    requestId: string;
    title: string;
    description: string;
    priority: TaskPriority;
  }) => Promise<void>;
  onChangeStatus: (task: TaskItem, nextStatus: TaskStatus) => Promise<void>;
  onDeleteTask: (task: TaskItem) => Promise<void>;
  onLoadMore?: () => Promise<void>;
  onRefresh: () => Promise<void>;
}

const STATUS_LABELS: Record<TaskStatus, string> = {
  pending: 'Pendiente',
  in_progress: 'En progreso',
  completed: 'Completada',
  cancelled: 'Cancelada'
};

const PRIORITY_LABELS: Record<TaskPriority, string> = {
  low: 'Baja (SLA 168h)',
  medium: 'Media (SLA 72h)',
  high: 'Alta (SLA 24h)',
  critical: 'Critica (SLA 4h)'
};

const NEXT_TRANSITIONS: Record<TaskStatus, TaskStatus[]> = {
  pending: ['in_progress', 'completed', 'cancelled'],
  in_progress: ['pending', 'completed', 'cancelled'],
  completed: ['in_progress'],
  cancelled: []
};

export function TaskBoard({
  tasks,
  loading,
  changingTask,
  statusFilter,
  priorityFilter,
  onFilterChange,
  onCreateTask,
  onChangeStatus,
  onDeleteTask,
  onLoadMore,
  onRefresh
}: TaskBoardProps) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('medium');
  const [creating, setCreating] = useState(false);
  const pending = useRef<{ body: string; requestId: string } | null>(null);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setCreating(true);
    try {
      const payload = { title: title.trim(), description: description.trim(), priority };
      const body = JSON.stringify(payload);
      if (pending.current?.body !== body) pending.current = { body, requestId: crypto.randomUUID() };
      await onCreateTask({ ...payload, requestId: pending.current.requestId });
      pending.current = null;
      setTitle('');
      setDescription('');
      setPriority('medium');
    } catch {
      // El padre muestra el error. Conservamos el formulario para reintentar.
    } finally {
      setCreating(false);
    }
  };

  return (
    <section className="stack">
      <div className="card">
        <h2>Nueva Tarea</h2>
        <form onSubmit={handleCreate} className="stack">
          <div className="grid-form">
            <label className="field">
              <span>Titulo</span>
              <input
                type="text"
                required
                minLength={2}
                maxLength={200}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ej. Configurar politica IAM de minimo privilegio"
                disabled={creating}
              />
            </label>

            <label className="field">
              <span>Prioridad (Estrategia SLA)</span>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as TaskPriority)}
                disabled={creating}
              >
                <option value="low">{PRIORITY_LABELS.low}</option>
                <option value="medium">{PRIORITY_LABELS.medium}</option>
                <option value="high">{PRIORITY_LABELS.high}</option>
                <option value="critical">{PRIORITY_LABELS.critical}</option>
              </select>
            </label>
          </div>

          <label className="field">
            <span>Descripcion (opcional)</span>
            <input
              type="text"
                maxLength={2000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Contexto tecnico o criterios de aceptacion"
              disabled={creating}
            />
          </label>

          <div>
            <button type="submit" className="btn btn-primary" disabled={creating}>
              {creating ? 'Guardando...' : 'Crear tarea'}
            </button>
          </div>
        </form>
      </div>

      <div className="card">
        <div className="toolbar">
          <h2>Tareas ({tasks.length})</h2>
          <div className="filters">
            <select
              aria-label="Filtrar por estado"
              value={statusFilter}
              onChange={(e) =>
                onFilterChange({
                  status: e.target.value as TaskStatus | '',
                  priority: priorityFilter
                })
              }
            >
              <option value="">Todos los estados</option>
              <option value="pending">Pendientes</option>
              <option value="in_progress">En progreso</option>
              <option value="completed">Completadas</option>
              <option value="cancelled">Canceladas</option>
            </select>

            <select
              aria-label="Filtrar por prioridad"
              value={priorityFilter}
              onChange={(e) =>
                onFilterChange({
                  status: statusFilter,
                  priority: e.target.value as TaskPriority | ''
                })
              }
            >
              <option value="">Todas las prioridades</option>
              <option value="critical">Critica</option>
              <option value="high">Alta</option>
              <option value="medium">Media</option>
              <option value="low">Baja</option>
            </select>

            <button type="button" className="btn btn-secondary" onClick={() => void onRefresh()} disabled={loading}>
              {loading ? 'Cargando...' : 'Refrescar'}
            </button>
          </div>
        </div>

        {loading && tasks.length === 0 ? (
          <p className="muted empty-state">Cargando tareas desde el Servicio A...</p>
        ) : tasks.length === 0 ? (
          <p className="muted empty-state">
            No hay tareas para los filtros actuales. Crea una arriba para disparar eventos hacia Redis.
          </p>
        ) : (
          <ul className="task-list">
            {tasks.map((task) => {
              const transitions = NEXT_TRANSITIONS[task.status];

              return (
                <li key={task.id} className="task-item">
                  <div className="task-main">
                    <div className="task-badges">
                      <span className={`badge status-${task.status}`}>
                        {STATUS_LABELS[task.status]}
                      </span>
                      <span className={`badge priority-${task.priority}`}>{task.priority}</span>
                      <span className="badge badge-neutral">SLA: {task.slaStatus}</span>
                      <span className="badge badge-neutral">Canal: {task.notificationChannel}</span>
                    </div>
                    <strong className="task-title">{task.title}</strong>
                    {task.description && <p className="task-desc">{task.description}</p>}
                    <small className="muted">
                      Creada: {new Date(task.createdAt).toLocaleString()} | Limite SLA:{' '}
                      {new Date(task.slaDeadline).toLocaleString()}
                    </small>
                  </div>

                  <div className="task-actions">
                    {transitions.map((nextStatus) => (
                      <button
                        key={nextStatus}
                        type="button"
                        className="btn btn-small btn-secondary"
                        disabled={changingTask || loading}
                        onClick={() => void onChangeStatus(task, nextStatus)}
                      >
                        Pasar a {STATUS_LABELS[nextStatus]}
                      </button>
                    ))}
                    <button
                      type="button"
                      className="btn btn-small btn-danger"
                      disabled={changingTask || loading}
                      onClick={() => void onDeleteTask(task)}
                    >
                      Eliminar
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {onLoadMore && (
          <button type="button" className="btn btn-secondary" disabled={loading} onClick={() => void onLoadMore()}>
            Cargar más
          </button>
        )}
      </div>
    </section>
  );
}
