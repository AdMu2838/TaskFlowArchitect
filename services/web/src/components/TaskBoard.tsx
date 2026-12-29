import { useEffect, useRef, useState } from 'react';
import {
  Ban, Check, ChevronDown, ChevronRight, CircleCheck, CircleDashed, Clock3, Ellipsis,
  Flag, ListFilter, Pencil, Play, Plus, RefreshCw, Search, Trash2, X
} from 'lucide-react';
import { apiClient, ApiClientError, type AuthRequest } from '../api/client';
import type { TaskItem, TaskPriority, TaskStatus } from '../types';
import { Menu } from './Menu';
import { Dialog, TaskDialog } from './TaskDialog';
import { useTasks } from './useTasks';
import { dateLabel, priorities, priorityLabels, statusIcons, statusLabels, statuses, transitions, type TaskDetails } from './taskLabels';

const actions = {
  pending: 'Volver a pendiente', in_progress: 'Iniciar tarea', completed: 'Completar', cancelled: 'Cancelar tarea'
};
const actionIcons = { pending: CircleDashed, in_progress: Play, completed: Check, cancelled: Ban };
const empty = {
  pending: 'No hay tareas pendientes', in_progress: 'Arrastrá una tarea para empezar',
  completed: 'Tus tareas terminadas aparecerán acá', cancelled: 'No hay tareas canceladas'
};

function DueDate({ task, now }: { task: TaskItem; now: number }) {
  if (task.status === 'cancelled') return <small><Ban /> Cancelada</small>;
  if (task.status === 'completed') {
    const late = task.slaStatus === 'completed_late';
    return <small className={late ? 'warning' : 'success'}><CircleCheck /> {late ? 'Fuera de plazo' : 'A tiempo'}</small>;
  }
  const date = new Date(task.slaDeadline);
  const expired = task.slaStatus === 'breached' || date.getTime() < now;
  const risk = task.slaStatus === 'at_risk' || date.getTime() - now <= (date.getTime() - Date.parse(task.createdAt)) / 4;
  return (
    <small className={expired ? 'danger' : risk ? 'warning' : ''}>
      <Clock3 /> {expired ? 'Vencida · ' : risk ? 'Por vencer · ' : ''}{dateLabel(date)}
    </small>
  );
}

type Change = { task: TaskItem; target: TaskStatus | 'delete' };

export function TaskBoard({ auth, active, onChange }: {
  auth: AuthRequest; active: boolean; onChange: () => void;
}) {
  const [priority, setPriority] = useState<TaskPriority | ''>('');
  const [status, setStatus] = useState<TaskStatus | ''>('');
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [editor, setEditor] = useState<TaskItem | null | undefined>();
  const [confirm, setConfirm] = useState<Change | null>(null);
  const [moving, setMoving] = useState<Change | null>(null);
  const [dragged, setDragged] = useState<TaskItem | null>(null);
  const [over, setOver] = useState<TaskStatus | null>(null);
  const [notice, setNotice] = useState('');
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const clock = window.setInterval(() => setNow(Date.now()), 60000);
    return () => window.clearInterval(clock);
  }, [active]);
  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(''), 3200);
    return () => window.clearTimeout(timeout);
  }, [notice]);
  const searchRef = useRef<HTMLInputElement>(null);
  const query = search.trim().toLowerCase();
  const board = useTasks(auth, priority, status, active && !!query);
  const busy = !!moving || board.loading;
  const filtered = !!query || !!priority || !!status;
  const matches = (task: TaskItem) => (!priority || priority === task.priority)
    && (!status || status === task.status)
    && (!query || task.title.toLowerCase().includes(query) || task.description.toLowerCase().includes(query));
  const visible = board.tasks.map(task => {
    if (moving?.task.id !== task.id || moving.target === 'delete') return task;
    return { ...task, status: moving.target };
  }).filter(matches);

  useEffect(() => {
    if (!active || editor !== undefined || confirm || busy) return;
    function shortcut(e: KeyboardEvent) {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat ||
          (e.target as HTMLElement).matches('input, select, textarea, [contenteditable]')) return;
      if (e.key === 'n' || e.key === '/') {
        e.preventDefault();
        if (e.key === 'n') setEditor(null);
        else searchRef.current?.focus();
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [active, editor, confirm, busy]);

  function clearFilters() {
    setSearch('');
    setPriority('');
    setStatus('');
    setNotice('');
  }

  async function change({ task, target }: Change) {
    if (busy) return;
    if (target !== 'delete' && !transitions[task.status].includes(target)) return;
    if ((target === 'delete' || target === 'cancelled') && !confirm) {
      setConfirm({ task, target });
      return;
    }
    setConfirm(null);
    setMoving({ task, target });
    board.setError('');
    setNotice('');
    try {
      if (target === 'delete') {
        await apiClient.deleteTask(auth, task);
        board.replace(task, true);
      } else {
        const updated = await apiClient.updateTaskStatus(auth, task, target);
        board.replace(updated);
      }
      setNotice(target === 'delete' ? 'Tarea eliminada.' : `Tarea movida a ${statusLabels[target]}.`);
      onChange();
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 409) await board.refresh();
      board.setError(err instanceof Error ? err.message : 'No se pudo modificar la tarea.');
    } finally {
      setMoving(null);
    }
  }

  async function save(details: TaskDetails, requestId: string) {
    let result: TaskItem;
    try {
      result = editor ? await apiClient.updateTask(auth, editor, details)
        : await apiClient.createTask(auth, { ...details, requestId });
    } catch (err) {
      if (!editor || !(err instanceof ApiClientError) || err.status !== 409) throw err;
      const latest = await apiClient.getTask(auth, editor.id);
      board.replace(latest);
      setEditor(latest);
      return { conflict: latest };
    }
    board.replace(result);
    if (!matches(result)) clearFilters();
    setNotice(editor ? 'Cambios guardados.' : 'Tarea creada.');
    onChange();
  }

  function endDrag() {
    setDragged(null);
    setOver(null);
  }

  function column(value: TaskStatus) {
    const tasks = visible.filter(task => task.status === value);
    const cancelled = value === 'cancelled';
    const open = !cancelled || expanded || !!status || !!query;
    const valid = dragged && transitions[dragged.status].includes(value);
    const Icon = statusIcons[value];
    const heading = <>
      <Icon /> {statusLabels[value]}
      <span className="count">{tasks.length}{board.cursors[value] ? '+' : ''}</span>
    </>;
    return (
      <section key={value} aria-label={statusLabels[value]}
        className={`column ${value}${over === value ? ' over' : ''}${valid ? ' allowed' : ''}`}
        onDragOver={e => {
          if (valid) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            setOver(value);
          }
        }}
        onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null); }}
        onDrop={e => {
          e.preventDefault();
          if (dragged && valid) void change({ task: dragged, target: value });
          endDrag();
        }}>
        <header className="row">
          {cancelled && !status && !query
            ? <button className="column-title" aria-expanded={open} onClick={() => setExpanded(!expanded)}>
                {open ? <ChevronDown /> : <ChevronRight />}{heading}
              </button>
            : <h2 className="column-title">{heading}</h2>}
          {value === 'pending' && <button className="icon" onClick={() => setEditor(null)} disabled={busy}
            aria-label="Añadir tarea pendiente"><Plus /></button>}
        </header>
        {open && <>
          <div className="cards">
            {tasks.map(task => (
              <article key={task.id} className={`task${dragged?.id === task.id ? ' dragging' : ''}`}
                draggable={!cancelled && !busy} onDragStart={e => {
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', task.id);
                  setDragged(task);
                }} onDragEnd={endDrag}>
                <div className="row">
                  <span className={`badge ${task.priority}`}><i className="dot" />{priorityLabels[task.priority]}</span>
                  <Menu label={`Acciones de ${task.title}`} trigger={<Ellipsis />} disabled={busy}>
                    {!cancelled && <button disabled={busy} onClick={() => setEditor(task)}><Pencil /> Editar</button>}
                    {transitions[task.status].map(target => {
                      const ActionIcon = actionIcons[target];
                      return <button key={target} disabled={busy} onClick={() => void change({ task, target })}>
                        <ActionIcon />{task.status === 'completed' ? 'Reabrir' : actions[target]}
                      </button>;
                    })}
                    <button className="danger" disabled={busy} onClick={() => void change({ task, target: 'delete' })}>
                      <Trash2 /> Eliminar
                    </button>
                  </Menu>
                </div>
                <button className="task-title" onClick={() => setEditor(task)} disabled={busy}>{task.title}</button>
                {task.description && <p>{task.description}</p>}
                {moving?.task.id === task.id
                  ? <small role="status">Guardando…</small>
                  : <DueDate task={task} now={now} />}
              </article>
            ))}
          </div>
          {!tasks.length && <div className="empty">
            <Icon />
            {board.loading ? 'Cargando…' : filtered ? 'Sin coincidencias' : empty[value]}
          </div>}
          {board.cursors[value] && <button className="load" disabled={busy || !!board.loadingMore}
            onClick={() => void board.loadMore(value)}>
            {board.loadingMore === value ? 'Cargando…' : 'Cargar más'}
          </button>}
          {value === 'pending' && <button className="add" disabled={busy} onClick={() => setEditor(null)}>
            <Plus /> Añadir tarea
          </button>}
        </>}
      </section>
    );
  }

  return (
    <section className="stack board">
      <header className="row page-title">
        <div><h1>Mis tareas</h1><p>Organizá y seguí el progreso de tus tareas.</p></div>
        <button className="btn primary" onClick={() => setEditor(null)} disabled={busy} aria-keyshortcuts="n">
            <Plus /> Nueva tarea <kbd aria-hidden="true">N</kbd>
        </button>
      </header>
      <div className="tools">
        <label className="control search"><Search />
          <input ref={searchRef} type="search" aria-label="Buscar tareas" placeholder="Buscar tareas…"
            value={search} onChange={e => setSearch(e.target.value)} aria-keyshortcuts="/" />
          {!search && <kbd aria-hidden="true">/</kbd>}
        </label>
        <label className="control"><Flag />
          <select aria-label="Filtrar por prioridad" value={priority} disabled={!!moving}
            onChange={e => setPriority(e.target.value as TaskPriority | '')}>
            <option value="">Prioridad</option>
            {priorities.map(p => <option key={p} value={p}>{priorityLabels[p]}</option>)}
          </select>
          <ChevronDown />
        </label>
        <label className="control"><ListFilter />
          <select aria-label="Filtrar por estado" value={status} onChange={e => setStatus(e.target.value as TaskStatus | '')}>
            <option value="">Estado</option>
            {statuses.map(s => <option key={s} value={s}>{statusLabels[s]}</option>)}
          </select>
          <ChevronDown />
        </label>
        <button className="btn refresh" disabled={busy} onClick={() => void board.refresh()}
          title="Actualizar tablero" aria-label="Actualizar tablero"><RefreshCw className={board.loading ? 'spin' : ''} /></button>
        {filtered && <button className="link" disabled={!!moving} onClick={clearFilters}>Limpiar filtros</button>}
      </div>
      {board.error && <div role="alert" className="alert row">{board.error}
        <button className="icon" aria-label="Cerrar aviso" onClick={() => board.setError('')}><X /></button>
      </div>}
      {board.searching && <small role="status">Buscando en las páginas restantes…</small>}
      <div className={`lanes${status ? ' single' : ''}`}>
        {statuses.filter(value => !status || value === status).map(column)}
      </div>
      {notice && <div className="toast" role="status"><CircleCheck />{notice}
        <button className="icon" aria-label="Cerrar aviso" onClick={() => setNotice('')}><X /></button>
      </div>}
      {editor !== undefined && <TaskDialog task={editor ?? undefined} close={() => setEditor(undefined)} onSave={save} />}
      {confirm && <Dialog title={confirm.target === 'delete' ? '¿Eliminar tarea?' : '¿Cancelar tarea?'}
        close={() => setConfirm(null)} busy={busy}>
        <p className="confirm-copy">«{confirm.task.title}». {confirm.target === 'delete'
          ? 'Se eliminará definitivamente.' : 'Una vez cancelada, no se podrá reabrir ni editar.'}</p>
        <footer>
          <button className="btn" onClick={() => setConfirm(null)}>Volver</button>
          <button className="btn destructive" onClick={() => void change(confirm)}>
            {confirm.target === 'delete' ? 'Eliminar tarea' : 'Cancelar tarea'}
          </button>
        </footer>
      </Dialog>}
    </section>
  );
}
