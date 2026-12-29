import {
  ChartPie, ChevronDown, CircleCheck, CirclePlus, Clock3, Download,
  FileJson, FileSpreadsheet, ListChecks, RefreshCw, ShieldCheck
} from 'lucide-react';
import type { AnalyticsReport } from '../types';
import { Menu } from './Menu';
import { dateLabel, priorities, priorityLabels, statuses, statusLabels } from './taskLabels';

interface AnalyticsPanelProps {
  report: AnalyticsReport | null;
  loading: boolean;
  downloading: 'csv' | 'json' | null;
  error: string | null;
  onTriggerReport: () => Promise<void>;
  onDownload: (format: 'csv' | 'json') => Promise<void>;
}

function duration(seconds: number | null) {
  if (seconds === null) return 'Sin datos';
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  const parts = [];
  if (minutes >= 60) parts.push(`${Math.floor(minutes / 60)} h`);
  if (minutes) parts.push(`${minutes % 60} min`);
  if (remainder || !minutes) parts.push(`${remainder.toLocaleString('es-AR', { maximumFractionDigits: 2 })} s`);
  return parts.join(' ');
}

function Charts({ report }: { report: AnalyticsReport }) {
  const { summary, byPriority, recentNotifications } = report;
  const counts = {
    pending: summary.pendingTasks, in_progress: summary.inProgressTasks,
    completed: summary.completedTasks, cancelled: summary.cancelledTasks
  };
  const total = summary.totalTasks;
  let end = 0;
  const slices = statuses.map(status => {
    const start = end;
    end += counts[status] * 100 / (total || 1);
    return `var(--${status}) ${start}% ${end}%`;
  });
  const metrics = [
    { label: 'Total de tareas', value: total, icon: ListChecks },
    { label: 'Progreso', value: `${summary.completionRatePercent.toLocaleString('es-AR')} %`, icon: ChartPie },
    { label: 'Tiempo promedio', value: duration(summary.averageResolutionSeconds), icon: Clock3 },
    { label: 'Cumplimiento SLA', value: summary.slaComplianceRatePercent === null
      ? 'Sin datos' : `${summary.slaComplianceRatePercent.toLocaleString('es-AR')} %`, icon: ShieldCheck }
  ];
  return (
    <>
      <div className="metrics">
        {metrics.map(({ label, value, icon: Icon }) => (
          <div className="panel metric" key={label}>
            <span><Icon />{label}</span>
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      <div className="charts">
        <section className="panel">
          <h2>Tareas por estado</h2>
          <div className="distribution">
            <div className="ring" aria-hidden="true" style={{ background: total ? `conic-gradient(${slices})` : undefined }}>
              <div><strong>{total}</strong> Tareas</div>
            </div>
            <div className="legend">
              {statuses.map(value => <div key={value} className={value}>
                <i className="dot" />{statusLabels[value]} <b>{counts[value]}</b>
              </div>)}
            </div>
          </div>
          <small>El progreso excluye las tareas canceladas.</small>
        </section>
        <section className="panel">
          <h2>Tareas por prioridad</h2>
          <div className="bars">
            {[...priorities].reverse().map(priority => (
              <div key={priority} className={priority}>
                {priorityLabels[priority]}
                <div className="track"><div style={{ width: `${(byPriority[priority] / (total || 1)) * 100}%` }} /></div>
                <b>{byPriority[priority]}</b>
              </div>
            ))}
          </div>
          <small>El tiempo promedio y el cumplimiento del plazo (SLA) se calculan sobre tareas completadas.</small>
        </section>
      </div>
      <section className="panel history">
        <h2>Actividad reciente</h2>
        {recentNotifications.length === 0 && <p>Acá verás las tareas que crees y completes.</p>}
        {recentNotifications.map(item => {
          const done = item.eventType === 'task.completed';
          return <div key={item.id}>
            {done ? <CircleCheck className="success" /> : <CirclePlus />}
            <span>{done ? 'Tarea completada' : 'Tarea creada'}: <b>{item.taskTitle}</b></span>
            <time dateTime={item.dispatchedAt}>{dateLabel(new Date(item.dispatchedAt))}</time>
          </div>;
        })}
      </section>
    </>
  );
}

export function AnalyticsPanel({ report, loading, downloading, error, onTriggerReport, onDownload }: AnalyticsPanelProps) {
  return (
    <section className="stack analytics">
      <header className="row page-title">
        <div>
          <h1>Analítica</h1>
          <p>{report ? `Último cálculo: ${dateLabel(new Date(report.generatedAt))}` : 'Resumen de todas tus tareas'}</p>
        </div>
        <div className="tools">
          <button className="btn" disabled={loading} onClick={() => void onTriggerReport()}>
            <RefreshCw className={loading ? 'spin' : ''} /> Actualizar
          </button>
          <Menu label="Exportar" className="btn primary" disabled={!!downloading}
            trigger={<><Download /> {downloading ? 'Descargando…' : 'Exportar'}<ChevronDown /></>}>
            <button onClick={() => void onDownload('csv')}><FileSpreadsheet /> Exportar CSV</button>
            <button onClick={() => void onDownload('json')}><FileJson /> Exportar JSON</button>
          </Menu>
        </div>
      </header>
      {error && <p className="alert" role="alert">{error}</p>}
      {!report && loading && <p role="status">Calculando métricas…</p>}
      {report && <Charts report={report} />}
    </section>
  );
}
