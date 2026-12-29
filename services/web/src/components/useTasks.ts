import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient, type AuthRequest } from '../api/client';
import type { TaskItem, TaskPriority, TaskStatus } from '../types';
import { statuses } from './taskLabels';

type Cursors = Partial<Record<TaskStatus, string | null>>;

export function useTasks(auth: AuthRequest, priority: TaskPriority | '', searching: boolean) {
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [cursors, setCursors] = useState<Cursors>({});
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState<TaskStatus | null>(null);
  const [error, setError] = useState('');
  const request = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++request.current;
    setLoading(true);
    setLoadingMore(null);
    setError('');
    try {
      const pages = await Promise.all(statuses.map(status => apiClient.listTasks(auth, { status, priority })));
      if (id !== request.current) return;
      const unique = new Map(pages.flatMap(page => page.data).map(task => [task.id, task]));
      setTasks([...unique.values()]);
      setCursors(Object.fromEntries(pages.map((page, i) => [statuses[i], page.nextCursor])));
    } catch (err) {
      if (id === request.current) setError(err instanceof Error ? err.message : 'No se pudo cargar el tablero.');
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [auth, priority]);

  useEffect(() => {
    setTasks([]);
    setCursors({});
    void refresh();
  }, [refresh]);

  const loadMore = useCallback(async (status: TaskStatus) => {
    const cursor = cursors[status];
    if (!cursor) return;
    const id = request.current;
    setLoadingMore(status);
    setError('');
    try {
      const page = await apiClient.listTasks(auth, { status, priority, cursor });
      if (id !== request.current) return;
      setTasks(current => {
        const ids = new Set(current.map(task => task.id));
        return [...current, ...page.data.filter(task => !ids.has(task.id))];
      });
      setCursors(current => ({ ...current, [status]: page.nextCursor }));
    } catch (err) {
      if (id === request.current) setError(err instanceof Error ? err.message : 'No se pudieron cargar más tareas.');
    } finally {
      if (id === request.current) setLoadingMore(null);
    }
  }, [auth, priority, cursors]);

  // La API solo filtra por estado y prioridad. Continuamos la búsqueda en las páginas restantes.
  useEffect(() => {
    const next = statuses.find(status => cursors[status]);
    if (!searching || !next || loading || loadingMore || error) return;
    const timer = window.setTimeout(() => void loadMore(next), 300);
    return () => window.clearTimeout(timer);
  }, [searching, cursors, loading, loadingMore, error, loadMore]);

  const replace = (task: TaskItem, deleted = false) => {
    setTasks(current => {
      const rest = current.filter(item => item.id !== task.id);
      if (deleted || (priority && priority !== task.priority)) return rest;
      return [task, ...rest].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    });
  };

  return { tasks, cursors, loading, loadingMore, error, setError, refresh, loadMore, replace };
}
