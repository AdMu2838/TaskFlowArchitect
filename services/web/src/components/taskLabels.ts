import { CircleCheck, CircleDashed, CircleDot, CircleX } from 'lucide-react';
import type { TaskItem, TaskPriority, TaskStatus } from '../types';

export const statuses = ['pending', 'in_progress', 'completed', 'cancelled'] as const;
export const statusLabels = {
  pending: 'Pendientes', in_progress: 'En progreso', completed: 'Completadas', cancelled: 'Canceladas'
};
export const statusIcons = {
  pending: CircleDashed, in_progress: CircleDot, completed: CircleCheck, cancelled: CircleX
};
export const priorities = ['low', 'medium', 'high', 'critical'] as const;
export const priorityLabels = { low: 'Baja', medium: 'Media', high: 'Alta', critical: 'Crítica' };
export const hours = { low: 168, medium: 72, high: 24, critical: 4 };
export type TaskDetails = Pick<TaskItem, 'title' | 'description' | 'priority'>;
export const transitions: Record<TaskStatus, TaskStatus[]> = {
  pending: ['in_progress', 'completed', 'cancelled'],
  in_progress: ['pending', 'completed', 'cancelled'],
  completed: ['in_progress'],
  cancelled: []
};

export function dateLabel(date: Date) {
  const today = new Date();
  const tomorrow = new Date();
  tomorrow.setDate(today.getDate() + 1);
  const day = date.toDateString() === today.toDateString() ? 'Hoy'
    : date.toDateString() === tomorrow.toDateString() ? 'Mañana'
    : date.toLocaleDateString('es-AR', { day: 'numeric', month: 'short',
        year: today.getFullYear() === date.getFullYear() ? undefined : 'numeric' });
  return `${day}, ${date.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false })}`;
}

export function deadline(task: TaskItem | undefined, priority: TaskPriority) {
  if (task?.priority === priority) return new Date(task.slaDeadline);
  const start = task ? Date.parse(task.createdAt) : Date.now();
  return new Date(start + hours[priority] * 3600000);
}
