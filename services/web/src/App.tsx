import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiClient, type AuthRequest } from './api/client';
import { AnalyticsPanel } from './components/AnalyticsPanel';
import { AuthView } from './components/AuthView';
import { TaskBoard } from './components/TaskBoard';
import type {
  AnalyticsReport,
  AuthResponse,
  TaskItem,
  TaskPriority,
  TaskStatus
} from './types';

const STORAGE_KEY = 'taskflow_session';

function readStoredSession(): AuthResponse | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthResponse;
    if (typeof parsed.token === 'string' && parsed.user?.id) {
      return parsed;
    }
  } catch {
    window.localStorage.removeItem(STORAGE_KEY);
  }
  return null;
}

export function App() {
  const [session, setSession] = useState(readStoredSession);
  const handleLogout = useCallback(() => {
    window.localStorage.removeItem(STORAGE_KEY);
    setSession(null);
  }, []);

  if (!session) {
    return <AuthView onAuthenticated={(auth) => {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(auth));
      setSession(auth);
    }} />;
  }
  return <Dashboard key={session.user.id} session={session} onLogout={handleLogout} />;
}

function Dashboard({ session, onLogout }: { session: AuthResponse; onLogout: () => void }) {
  const refreshTimer = useRef<number | undefined>(undefined);
  const auth = useMemo(() => {
    const controller = new AbortController();
    return {
      token: session.token,
      signal: controller.signal,
      onUnauthorized() {
        if (controller.signal.aborted) return;
        controller.abort();
        window.clearTimeout(refreshTimer.current);
        onLogout();
      }
    } satisfies AuthRequest;
  }, [session, onLogout]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [loadingTasks, setLoadingTasks] = useState(false);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [taskError, setTaskError] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<TaskStatus | ''>('');
  const [priorityFilter, setPriorityFilter] = useState<TaskPriority | ''>('');

  const [report, setReport] = useState<AnalyticsReport | null>(null);
  const [loadingReport, setLoadingReport] = useState(false);
  const [downloadingFormat, setDownloadingFormat] = useState<'csv' | 'json' | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);

  const tasksRequest = useRef(0);
  const reportRequest = useRef(0);
  const fetchTasks = useCallback(async () => {
    const request = ++tasksRequest.current;
    setLoadingTasks(true);
    setTaskError(null);
    try {
      const list = await apiClient.listTasks(auth, { status: statusFilter, priority: priorityFilter });
      if (request === tasksRequest.current) setTasks(list);
    } catch (err) {
      if (request === tasksRequest.current) setTaskError(err instanceof Error ? err.message : 'Error al cargar tareas');
    } finally {
      if (request === tasksRequest.current) setLoadingTasks(false);
    }
  }, [auth, statusFilter, priorityFilter]);

  const fetchReport = useCallback(async (archive = false) => {
    window.clearTimeout(refreshTimer.current);
    const request = ++reportRequest.current;
    setLoadingReport(true);
    setReportError(null);
    try {
      const nextReport = await apiClient.triggerAnalyticsReport(auth, archive);
      if (request === reportRequest.current) setReport(nextReport);
    } catch (err) {
      if (request === reportRequest.current) setReportError(err instanceof Error ? err.message : 'Error al consultar Servicio B');
    } finally {
      if (request === reportRequest.current) setLoadingReport(false);
    }
  }, [auth]);

  useEffect(() => {
    void fetchTasks();
  }, [fetchTasks]);

  useEffect(() => {
    void fetchReport();
    return () => window.clearTimeout(refreshTimer.current);
  }, [fetchReport]);

  const scheduleAnalyticsRefresh = () => {
    if (auth.signal.aborted) return;
    window.clearTimeout(refreshTimer.current);
    refreshTimer.current = window.setTimeout(() => {
      void fetchReport();
    }, 500);
  };

  const handleCreateTask = async (payload: {
    title: string;
    description: string;
    priority: TaskPriority;
  }) => {
    setTaskError(null);
    try {
      await apiClient.createTask(auth, payload);
      await fetchTasks();
      scheduleAnalyticsRefresh();
    } catch (err) {
      setTaskError(err instanceof Error ? err.message : 'No se pudo crear la tarea');
      throw err;
    }
  };

  const handleChangeStatus = async (taskId: string, nextStatus: TaskStatus) => {
    setBusyTaskId(taskId);
    setTaskError(null);
    try {
      await apiClient.updateTaskStatus(auth, taskId, nextStatus);
      await fetchTasks();
      scheduleAnalyticsRefresh();
    } catch (err) {
      setTaskError(err instanceof Error ? err.message : 'No se pudo actualizar el estado');
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleDeleteTask = async (taskId: string) => {
    setBusyTaskId(taskId);
    setTaskError(null);
    try {
      await apiClient.deleteTask(auth, taskId);
      await fetchTasks();
      scheduleAnalyticsRefresh();
    } catch (err) {
      setTaskError(err instanceof Error ? err.message : 'No se pudo eliminar la tarea');
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleDownloadReport = async (format: 'csv' | 'json') => {
    setDownloadingFormat(format);
    setReportError(null);
    try {
      await apiClient.downloadReportFile(auth, format);
    } catch (err) {
      setReportError(err instanceof Error ? err.message : 'Error al descargar reporte');
    } finally {
      setDownloadingFormat(null);
    }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div>
          <h1>TaskFlow Architect</h1>
          <span className="muted">
            Sesion activa: {session.user.name} ({session.user.email})
          </span>
        </div>
        <button type="button" className="btn btn-secondary" onClick={auth.onUnauthorized}>
          Cerrar sesion
        </button>
      </header>

      {taskError && (
        <div className="alert alert-error" role="alert">
          <span>{taskError}</span>
          <button type="button" className="btn-link" onClick={() => setTaskError(null)}>
            Cerrar
          </button>
        </div>
      )}

      <main className="layout-grid">
        <TaskBoard
          tasks={tasks}
          loading={loadingTasks}
          busyTaskId={busyTaskId}
          statusFilter={statusFilter}
          priorityFilter={priorityFilter}
          onFilterChange={({ status, priority }) => {
            setStatusFilter(status);
            setPriorityFilter(priority);
          }}
          onCreateTask={handleCreateTask}
          onChangeStatus={handleChangeStatus}
          onDeleteTask={handleDeleteTask}
          onRefresh={fetchTasks}
        />

        <AnalyticsPanel
          report={report}
          loading={loadingReport}
          downloading={downloadingFormat}
          error={reportError}
          onTriggerReport={() => fetchReport(true)}
          onDownload={handleDownloadReport}
        />
      </main>
    </div>
  );
}
