import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChartNoAxesColumn, ChevronDown, Columns3, LogOut } from 'lucide-react';
import { apiClient, type AuthRequest } from './api/client';
import { AnalyticsPanel } from './components/AnalyticsPanel';
import { AuthView } from './components/AuthView';
import { TaskBoard } from './components/TaskBoard';
import { Brand } from './components/Brand';
import { Menu } from './components/Menu';
import type { AnalyticsReport, AuthResponse } from './types';

const STORAGE_KEY = 'taskflow_session';

function readStoredSession(): AuthResponse | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthResponse;
    if (typeof parsed.token === 'string' && parsed.token &&
        typeof parsed.user?.id === 'string' && parsed.user.id &&
        typeof parsed.user.name === 'string' && parsed.user.name.trim() &&
        typeof parsed.user.email === 'string' && parsed.user.email) {
      return parsed;
    }
  } catch {
    // El almacenamiento puede estar bloqueado por el navegador.
  }
  return null;
}

export function App() {
  const [session, setSession] = useState(readStoredSession);
  const handleLogout = useCallback(() => {
    if (readStoredSession()?.token === session?.token) window.localStorage.removeItem(STORAGE_KEY);
    setSession(null);
  }, [session]);

  if (!session) {
    return <AuthView onAuthenticated={(auth) => {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(auth));
      setSession(auth);
    }} />;
  }
  return <Dashboard key={session.user.id} session={session} onLogout={handleLogout} />;
}

function Dashboard({ session, onLogout }: { session: AuthResponse; onLogout: () => void }) {
  const auth = useMemo(() => {
    const controller = new AbortController();
    return {
      token: session.token,
      signal: controller.signal,
      onUnauthorized() {
        if (controller.signal.aborted) return;
        controller.abort();
        onLogout();
      }
    } satisfies AuthRequest;
  }, [session, onLogout]);
  useEffect(() => {
    const checkSession = () => {
      if (readStoredSession()?.token !== auth.token) auth.onUnauthorized();
    };
    window.addEventListener('storage', checkSession);
    window.addEventListener('pageshow', checkSession);
    checkSession();
    return () => {
      window.removeEventListener('storage', checkSession);
      window.removeEventListener('pageshow', checkSession);
    };
  }, [auth]);
  const [analytics, setAnalytics] = useState(false);
  const [refreshAt, setRefreshAt] = useState(0);
  const [report, setReport] = useState<AnalyticsReport | null>(null);
  const [loadingReport, setLoadingReport] = useState(false);
  const [downloadingFormat, setDownloadingFormat] = useState<'csv' | 'json' | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [archiving, setArchiving] = useState(false);

  const reportRequest = useRef(0);

  const fetchReport = useCallback(async (archive = false) => {
    const request = ++reportRequest.current;
    setLoadingReport(true);
    setReportError(null);
    if (archive) {
      setArchiving(true);
      setArchiveError(null);
    }
    try {
      const nextReport = await apiClient.triggerAnalyticsReport(auth, archive);
      if (request === reportRequest.current) setReport(nextReport);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'No se pudo obtener el reporte.';
      if (archive) setArchiveError(message);
      else if (request === reportRequest.current) setReportError(message);
    } finally {
      if (archive) setArchiving(false);
      if (request === reportRequest.current) setLoadingReport(false);
    }
  }, [auth]);

  useEffect(() => {
    if (!analytics) return;
    // Si se acaba de guardar una tarea, damos tiempo al worker para procesarla.
    const delay = refreshAt - Date.now();
    if (delay <= 0) {
      void fetchReport();
      return;
    }
    setLoadingReport(true);
    const timer = window.setTimeout(() => void fetchReport(), delay);
    return () => window.clearTimeout(timer);
  }, [analytics, refreshAt, fetchReport]);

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
    <>
      <header className="bar">
        <div className="container topbar">
          <Brand />
          <nav aria-label="Principal">
            <button aria-current={!analytics ? 'page' : undefined} onClick={() => setAnalytics(false)}>
              <Columns3 /> Tablero
            </button>
            <button aria-current={analytics ? 'page' : undefined} onClick={() => setAnalytics(true)}>
              <ChartNoAxesColumn /> Analítica
            </button>
          </nav>
          <Menu label="Mi cuenta" className="profile" trigger={<>
            <span className="avatar">{session.user.name.slice(0, 1).toUpperCase()}</span>
            <span>{session.user.name}</span><ChevronDown />
          </>}>
            <small>{session.user.email}</small>
            <button onClick={auth.onUnauthorized}><LogOut /> Cerrar sesión</button>
          </Menu>
        </div>
      </header>
      <main className="container content">
        <div hidden={analytics}>
          <TaskBoard auth={auth} active={!analytics} onChange={() => setRefreshAt(Date.now() + 500)} />
        </div>
        {analytics && <AnalyticsPanel
          report={report}
          loading={loadingReport || archiving}
          downloading={downloadingFormat}
          error={archiveError || reportError}
          onTriggerReport={() => fetchReport(true)}
          onDownload={handleDownloadReport}
        />}
      </main>
    </>
  );
}
