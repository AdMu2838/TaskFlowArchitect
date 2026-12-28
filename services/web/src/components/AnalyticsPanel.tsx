import type { AnalyticsReport } from '../types';

interface AnalyticsPanelProps {
  report: AnalyticsReport | null;
  loading: boolean;
  downloading: 'csv' | 'json' | null;
  error: string | null;
  onTriggerReport: () => Promise<void>;
  onDownload: (format: 'csv' | 'json') => Promise<void>;
}

export function AnalyticsPanel({
  report,
  loading,
  downloading,
  error,
  onTriggerReport,
  onDownload
}: AnalyticsPanelProps) {
  return (
    <aside className="stack">
      <div className="card">
        <div className="toolbar">
          <h2>Analitica (Servicio B Python)</h2>
        </div>
        <p className="muted small-copy">
          Proyeccion asincrona alimentada por Redis Streams al crear, actualizar o completar tareas.
        </p>

        <div className="row-actions wrap-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void onTriggerReport()}
            disabled={loading}
          >
            {loading ? 'Consultando worker...' : 'Disparar / Actualizar Reporte'}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void onDownload('csv')}
            disabled={downloading !== null}
          >
            {downloading === 'csv' ? 'Descargando...' : 'Exportar CSV'}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void onDownload('json')}
            disabled={downloading !== null}
          >
            {downloading === 'json' ? 'Descargando...' : 'Exportar JSON'}
          </button>
        </div>

        {error && (
          <div className="alert alert-error" role="alert">
            <span>{error}</span>
          </div>
        )}

        {report && (
          <>
            <div className="metrics-grid">
              <div className="metric-box">
                <span className="metric-label">Pendientes</span>
                <strong className="metric-value">{report.summary.pendingTasks}</strong>
              </div>
              <div className="metric-box">
                <span className="metric-label">En progreso</span>
                <strong className="metric-value">{report.summary.inProgressTasks}</strong>
              </div>
              <div className="metric-box">
                <span className="metric-label">Completadas</span>
                <strong className="metric-value">{report.summary.completedTasks}</strong>
              </div>
              <div className="metric-box">
                <span className="metric-label">Tasa completitud</span>
                <strong className="metric-value">{report.summary.completionRatePercent}%</strong>
              </div>
              <div className="metric-box">
                <span className="metric-label">Resolucion prom.</span>
                <strong className="metric-value">
                  {report.summary.averageResolutionSeconds !== null
                    ? `${report.summary.averageResolutionSeconds}s`
                    : 'N/A'}
                </strong>
              </div>
              <div className="metric-box">
                <span className="metric-label">Cumplimiento SLA</span>
                <strong className="metric-value">
                  {report.summary.slaComplianceRatePercent !== null
                    ? `${report.summary.slaComplianceRatePercent}%`
                    : 'N/A'}
                </strong>
              </div>
            </div>
            <small className="muted">
              Ultimo calculo: {new Date(report.generatedAt).toLocaleTimeString()}
            </small>
          </>
        )}
      </div>

      <div className="card">
        <h3>Notificaciones Simuladas ({report?.recentNotifications.length ?? 0})</h3>
        {!report || report.recentNotifications.length === 0 ? (
          <p className="muted empty-state">
            Aun no hay eventos de notificacion registrados para este usuario.
          </p>
        ) : (
          <ul className="notif-list">
            {report.recentNotifications.map((item) => (
              <li key={item.id} className="notif-item">
                <div className="notif-meta">
                  <span className="badge badge-neutral">{item.eventType}</span>
                  <small className="muted">
                    {new Date(item.dispatchedAt).toLocaleTimeString()}
                  </small>
                </div>
                <p className="notif-msg">{item.message}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}
