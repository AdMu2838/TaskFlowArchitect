import { useCallback, useEffect, useState } from 'react';
import { apiClient } from './api/client';
import { AnalyticsPanel } from './components/AnalyticsPanel';
import { AuthView } from './components/AuthView';
import { TaskBoard } from './components/TaskBoard';
import type {
  AnalyticsReport,
  AuthResponse,
  TaskItem,
  TaskPriority,
  TaskStatus,
  UserProfile
} from './types';

const STORAGE_KEY = 'taskflow_session';

interface StoredSession {
  token: string;
  user: UserProfile;
}

function readStoredSession(): StoredSession | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredSession;
    if (typeof parsed.token === 'string' && parsed.user?.id) {
      return parsed;
    }
  } catch {
    window.localStorage.removeItem(STORAGE_KEY);
  }
  return null;
}

export function App() {
  const [session, setSession] = useState<StoredSession | null>(() => readStoredSession());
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

  const handleLogout = useCallback(() => {
    window.localStorage.removeItem(STORAGE_KEY);
    setSession(null);
    setTasks([]);
    setReport(null);
    setTaskError(null);
    setReportError(null);
  }, []);

  const handleAuthenticated = (auth: AuthResponse) => {
    const next: StoredSession = { token: auth.token, user: auth.user };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    setSession(next);
  };

  const fetchTasks = useCallback(async () => {
    if (!session) return;
    setLoadingTasks(true);
    setTaskError(null);
    try {
      const list = await apiClient.listTasks(
        session.token,
        { status: statusFilter, priority: priorityFilter },
        handleLogout
      );
      setTasks(list);
    } catch (err) {
      setTaskError(err instanceof Error ? err.message : 'Error al cargar tareas');
    } finally {
      setLoadingTasks(false);
    }
  }, [session, statusFilter, priorityFilter, handleLogout]);

  const fetchReport = useCallback(async () => {
    if (!session) return;
    setLoadingReport(true);
    setReportError(null);
    try {
      const nextReport = await apiClient.triggerAnalyticsReport(session.token, handleLogout);
      setReport(nextReport);
    } catch (err) {
      setReportError(err instanceof Error ? err.message : 'Error al consultar Servicio B');
    } finally {
      setLoadingReport(false);
    }
  }, [session, handleLogout]);

  useEffect(() => {
    if (!session) return;
    void fetchTasks();
  }, [session, fetchTasks]);

  useEffect(() => {
    if (!session) return;
    void fetchReport();
  }, [session, fetchReport]);

  const scheduleAnalyticsRefresh = () => {
    window.setTimeout(() => {
      void fetchReport();
    }, 300);
  };

  const handleCreateTask = async (payload: {
    title: string;
    description: string;
    priority: TaskPriority;
  }) => {
    if (!session) return;
    setTaskError(null);
    try {
      await apiClient.createTask(session.token, payload, handleLogout);
      await fetchTasks();
      scheduleAnalyticsRefresh();
    } catch (err) {
      setTaskError(err instanceof Error ? err.message : 'No se pudo crear la tarea');
      throw err;
    }
  };

  const handleChangeStatus = async (taskId: string, nextStatus: TaskStatus) => {
    if (!session) return;
    setBusyTaskId(taskId);
    setTaskError(null);
    try {
      await apiClient.updateTaskStatus(session.token, taskId, nextStatus, handleLogout);
      await fetchTasks();
      scheduleAnalyticsRefresh();
    } catch (err) {
      setTaskError(err instanceof Error ? err.message : 'No se pudo actualizar el estado');
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleDeleteTask = async (taskId: string) => {
    if (!session) return;
    setBusyTaskId(taskId);
    setTaskError(null);
    try {
      await apiClient.deleteTask(session.token, taskId, handleLogout);
      await fetchTasks();
      scheduleAnalyticsRefresh();
    } catch (err) {
      setTaskError(err instanceof Error ? err.message : 'No se pudo eliminar la tarea');
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleDownloadReport = async (format: 'csv' | 'json') => {
    if (!session) return;
    setDownloadingFormat(format);
    setReportError(null);
    try {
      await apiClient.downloadReportFile(session.token, format, handleLogout);
    } catch (err) {
      setReportError(err instanceof Error ? err.message : 'Error al descargar reporte');
    } finally {
      setDownloadingFormat(null);
    }
  };

  if (!session) {
    return <AuthView onAuthenticated={handleAuthenticated} />;
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div>
          <h1>TaskFlow Architect</h1>
          <span className="muted">
            Sesion activa: {session.user.name} ({session.user.email})
          </span>
        </div>
        <button type="button" className="btn btn-secondary" onClick={handleLogout}>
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
          onTriggerReport={fetchReport}
          onDownload={handleDownloadReport}
        />
      </main>
    </div>
  );
}
