import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Clock3, X } from 'lucide-react';
import type { TaskItem, TaskPriority } from '../types';
import { dateLabel, deadline, hours, priorities, priorityLabels, statusLabels, type TaskDetails } from './taskLabels';

export function Dialog({ title, children, close, busy }: {
  title: string; children: ReactNode; close: () => void; busy: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector('input')?.focus();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} aria-labelledby="dialog-title" onCancel={e => {
      e.preventDefault();
      if (!busy) close();
    }}>
      <header className="row">
        <h2 id="dialog-title">{title}</h2>
        <button className="icon" aria-label="Cerrar" onClick={close} disabled={busy}><X /></button>
      </header>
      {children}
    </dialog>
  );
}

export function TaskDialog({ task, close, onSave }: {
  task?: TaskItem;
  close: () => void;
  onSave: (details: TaskDetails, requestId: string) => Promise<{ conflict: TaskItem } | void>;
}) {
  const [title, setTitle] = useState(task?.title ?? '');
  const [description, setDescription] = useState(task?.description ?? '');
  const [priority, setPriority] = useState<TaskPriority>(task?.priority ?? 'medium');
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const pending = useRef<{ body: string; requestId: string } | null>(null);
  const readOnly = task?.status === 'cancelled';

  async function save(e: FormEvent) {
    e.preventDefault();
    if (readOnly || saving) return;
    if (title.trim().length < 2) {
      setError('Escribí un título de al menos dos caracteres.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const details = { title: title.trim(), description: description.trim(), priority };
      const body = JSON.stringify(details);
      if (pending.current?.body !== body) pending.current = { body, requestId: crypto.randomUUID() };
      const result = await onSave(details, pending.current.requestId);
      if (result && task) {
        const latest = result.conflict;
        // Conservamos el borrador solo en los campos que el usuario modificó.
        if (details.title === task.title) setTitle(latest.title);
        if (details.description === task.description) setDescription(latest.description);
        if (priority === task.priority) setPriority(latest.priority);
        setConflict(true);
        return;
      }
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar la tarea.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog title={readOnly ? 'Tarea cancelada' : task ? 'Editar tarea' : 'Nueva tarea'} close={close} busy={saving}>
      <form onSubmit={save} className="stack" onKeyDown={e => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          e.currentTarget.requestSubmit();
        }
      }}>
        <label className="field">Título
          <input required minLength={2} maxLength={200} value={title} onChange={e => setTitle(e.target.value)}
            placeholder="¿Qué tenés que hacer?" readOnly={readOnly} disabled={saving} />
        </label>
        <label className="field">
          <span>Descripción <small>(opcional)</small></span>
          <textarea rows={4} maxLength={2000} value={description} onChange={e => setDescription(e.target.value)}
            placeholder="Agregá detalles o instrucciones…" readOnly={readOnly} disabled={saving} />
        </label>
        <fieldset disabled={saving || readOnly}>
          <legend>Prioridad</legend>
          <div className="choices">
            {priorities.map(value => (
              <label key={value} className={value}>
                <input type="radio" name="priority" value={value} checked={value === priority}
                  onChange={() => setPriority(value)} />
                <i className="dot" />{priorityLabels[value]}
              </label>
            ))}
          </div>
        </fieldset>
        {!readOnly && <div className="deadline" aria-live="polite">
          <Clock3 /> Plazo de {hours[priority]} h · {dateLabel(deadline(task, priority))}
        </div>}
        {task && <small>Creada el {new Date(task.createdAt).toLocaleString('es-AR')}</small>}
        {conflict && task && <div className="alert" role="alert">
          <strong>{readOnly ? 'Se canceló la tarea. Ya no se puede editar.'
            : 'La tarea cambió. Revisá la versión guardada antes de volver a guardar.'}</strong>
          <div>{task.title} · {priorityLabels[task.priority]} · {statusLabels[task.status]}</div>
          <div>{task.description || 'Sin descripción'}</div>
        </div>}
        {error && <p className="alert" role="alert">{error}</p>}
        <footer>
          <button className="btn" type="button" disabled={saving} onClick={close}>{readOnly ? 'Volver' : 'Cancelar'}</button>
          {!readOnly && <button className="btn primary" disabled={saving}>
            {saving ? 'Guardando…' : task ? 'Guardar cambios' : 'Crear tarea'}
          </button>}
        </footer>
      </form>
    </Dialog>
  );
}
