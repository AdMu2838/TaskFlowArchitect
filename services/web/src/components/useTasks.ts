import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient, type AuthRequest } from '../api/client';
import type { TaskItem, TaskPriority, TaskStatus } from '../types';
import { statuses } from './taskLabels';

type Cursors = Partial<Record<TaskStatus, string | null>>;

function mergeTasks(tasks: TaskItem[]) {
  const unique = new Map<string, TaskItem>();
  for (const task of tasks) {
    const previous = unique.get(task.id);
    if (!previous || task.version >= previous.version) unique.set(task.id, task);
  }
  return [...unique.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}

export function useTasks(auth: AuthRequest, priority: TaskPriority | '', statusFilter: TaskStatus | '', searching: boolean) {
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [cursors, setCursors] = useState<Cursors>({});
  const [loading, setLoading] = useState(true);
  const [loadingPage, setLoadingPage] = useState<TaskStatus | null>(null);
  const [failure, setFailure] = useState<{ message: string; status?: TaskStatus }>();
  const request = useRef(0);
  const visible = (status?: TaskStatus | null) => !statusFilter || !status || status === statusFilter;
  const loadingMore = visible(loadingPage) ? loadingPage : null;
  const error = visible(failure?.status) ? failure?.message : undefined;

  const refresh = useCallback(async () => {
    const id = ++request.current;
    setLoading(true);
    setLoadingPage(null);
    setFailure(undefined);
    try {
      const pages = await Promise.all(statuses.map(status => apiClient.listTasks(auth, { status, priority })));
      if (id !== request.current) return;
      setTasks(mergeTasks(pages.flatMap(page => page.data)));
      setCursors(Object.fromEntries(pages.map((page, i) => [statuses[i], page.nextCursor])));
    } catch (err) {
      if (id === request.current) setFailure({ message: err instanceof Error ? err.message : 'No se pudo cargar el tablero.' });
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
    const id = ++request.current;
    setLoadingPage(status);
    setFailure(undefined);
    try {
      const page = await apiClient.listTasks(auth, { status, priority, cursor });
      if (id !== request.current) return;
      setTasks(current => mergeTasks(current.concat(page.data)));
      setCursors(current => ({ ...current, [status]: page.nextCursor }));
    } catch (err) {
      if (id === request.current) {
        setFailure({ status, message: err instanceof Error ? err.message : 'No se pudieron cargar más tareas.' });
      }
    } finally {
      if (id === request.current) setLoadingPage(null);
    }
  }, [auth, priority, cursors]);

  const next = searching && statuses.find(status => visible(status) && cursors[status]);
  useEffect(() => {
    if (!next || loading || loadingMore || error) return;
    const timer = window.setTimeout(() => void loadMore(next), 300);
    return () => window.clearTimeout(timer);
  }, [next, loading, loadingMore, error, loadMore]);

  const replace = (task: TaskItem, deleted = false) => {
    // Una página anterior al cambio puede incluir una tarea que ya se eliminó.
    ++request.current;
    setLoadingPage(null);
    setTasks(current => deleted || (priority && priority !== task.priority)
      ? current.filter(item => item.id !== task.id)
      : mergeTasks(current.concat(task)));
  };

  return {
    tasks, cursors, loading, loadingMore, searching: !!next && !error, error,
    setError: (message: string) => setFailure(message ? { message } : undefined),
    refresh, loadMore, replace
  };
}
