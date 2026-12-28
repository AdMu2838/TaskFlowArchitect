import type {
  AnalyticsReport,
  AuthResponse,
  TaskItem,
  TaskPriority,
  TaskStatus
} from '../types';

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '/api';
const ANALYTICS_BASE =
  (import.meta.env.VITE_ANALYTICS_BASE_URL as string | undefined) ?? '/analytics';
const REQUEST_TIMEOUT_MS = 10_000;

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  token?: string | null;
  body?: unknown;
  onUnauthorized?: () => void;
}

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiClientError(408, 'REQUEST_TIMEOUT', 'La solicitud excedio el tiempo limite');
    }
    throw new ApiClientError(0, 'NETWORK_ERROR', 'No se pudo conectar con el servidor');
  } finally {
    window.clearTimeout(timer);
  }
}

async function parseErrorResponse(res: Response): Promise<ApiClientError> {
  try {
    const data = (await res.json()) as {
      error?: { code?: string; message?: string; details?: Array<{ field: string; message: string }> };
      detail?: string;
    };
    if (data.error) {
      const detailSuffix =
        data.error.details && data.error.details.length > 0
          ? ` (${data.error.details.map((d) => `${d.field}: ${d.message}`).join(', ')})`
          : '';
      return new ApiClientError(
        res.status,
        data.error.code ?? 'API_ERROR',
        `${data.error.message ?? 'Error en la solicitud'}${detailSuffix}`
      );
    }
    if (typeof data.detail === 'string') {
      return new ApiClientError(res.status, 'ANALYTICS_ERROR', data.detail);
    }
  } catch {
    // Respuesta no JSON (ej. 502 de gateway)
  }
  return new ApiClientError(res.status, 'HTTP_ERROR', `Error HTTP ${res.status}`);
}

async function requestJson<T>(url: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json'
  };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  const res = await fetchWithTimeout(url, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined
  });

  if (!res.ok) {
    if (res.status === 401 && options.onUnauthorized) {
      options.onUnauthorized();
    }
    throw await parseErrorResponse(res);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  return (await res.json()) as T;
}

export const apiClient = {
  register(payload: { email: string; name: string; password: string }): Promise<AuthResponse> {
    return requestJson<AuthResponse>(`${API_BASE}/auth/register`, {
      method: 'POST',
      body: payload
    });
  },

  login(payload: { email: string; password: string }): Promise<AuthResponse> {
    return requestJson<AuthResponse>(`${API_BASE}/auth/login`, {
      method: 'POST',
      body: payload
    });
  },

  listTasks(
    token: string,
    filters: { status?: TaskStatus | ''; priority?: TaskPriority | '' },
    onUnauthorized?: () => void
  ): Promise<TaskItem[]> {
    const params = new URLSearchParams();
    if (filters.status) params.set('status', filters.status);
    if (filters.priority) params.set('priority', filters.priority);
    const qs = params.toString();
    return requestJson<{ data: TaskItem[] }>(`${API_BASE}/tasks${qs ? `?${qs}` : ''}`, {
      token,
      onUnauthorized
    }).then((r) => r.data);
  },

  createTask(
    token: string,
    payload: { title: string; description?: string; priority: TaskPriority },
    onUnauthorized?: () => void
  ): Promise<TaskItem> {
    return requestJson<{ data: TaskItem }>(`${API_BASE}/tasks`, {
      method: 'POST',
      token,
      body: payload,
      onUnauthorized
    }).then((r) => r.data);
  },

  updateTaskStatus(
    token: string,
    taskId: string,
    status: TaskStatus,
    onUnauthorized?: () => void
  ): Promise<TaskItem> {
    return requestJson<{ data: TaskItem }>(`${API_BASE}/tasks/${taskId}/status`, {
      method: 'PATCH',
      token,
      body: { status },
      onUnauthorized
    }).then((r) => r.data);
  },

  deleteTask(token: string, taskId: string, onUnauthorized?: () => void): Promise<void> {
    return requestJson<void>(`${API_BASE}/tasks/${taskId}`, {
      method: 'DELETE',
      token,
      onUnauthorized
    });
  },

  triggerAnalyticsReport(token: string, onUnauthorized?: () => void): Promise<AnalyticsReport> {
    return requestJson<AnalyticsReport>(`${ANALYTICS_BASE}/reports?format=json`, {
      method: 'POST',
      token,
      onUnauthorized
    });
  },

  async downloadReportFile(
    token: string,
    format: 'csv' | 'json',
    onUnauthorized?: () => void
  ): Promise<void> {
    const res = await fetchWithTimeout(`${ANALYTICS_BASE}/reports?format=${format}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`
      }
    });

    if (!res.ok) {
      if (res.status === 401 && onUnauthorized) {
        onUnauthorized();
      }
      throw await parseErrorResponse(res);
    }

    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = `taskflow-report-${new Date().toISOString().slice(0, 10)}.${format}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(objectUrl);
  }
};
