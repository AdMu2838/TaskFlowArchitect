export type TaskStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled';
export type TaskPriority = 'low' | 'medium' | 'high' | 'critical';

export type SlaComplianceStatus =
  | 'completed_on_time'
  | 'completed_late'
  | 'on_track'
  | 'at_risk'
  | 'breached'
  | 'cancelled';

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  createdAt: string;
}

export interface AuthResponse {
  token: string;
  user: UserProfile;
}

export interface TaskItem {
  version: number;
  id: string;
  userId: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  slaDeadline: string;
  slaStatus: SlaComplianceStatus;
  notificationChannel: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface NotificationEntry {
  id: number;
  eventType: string;
  channel: string;
  taskId: string;
  taskTitle: string;
  priority: TaskPriority;
  message: string;
  dispatchedAt: string;
}

export interface AnalyticsReport {
  generatedAt: string;
  summary: {
    totalTasks: number;
    pendingTasks: number;
    inProgressTasks: number;
    completedTasks: number;
    cancelledTasks: number;
    completionRatePercent: number;
    averageResolutionSeconds: number | null;
    averageResolutionMinutes: number | null;
    slaComplianceRatePercent: number | null;
  };
  byPriority: Record<TaskPriority, number>;
  recentNotifications: NotificationEntry[];
}
