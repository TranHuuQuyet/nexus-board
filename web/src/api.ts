import type {
  ApprovalModel,
  DashboardApiState,
  ProjectSettings,
  ReviewAnnotation,
  ServerSseEvent,
  TaskDetailView,
  TaskModel,
  TaskStatus,
} from './types.js';

export class ApiRequestError extends Error {
  public readonly status: number;

  public constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });

  const text = await response.text();
  let parsed: unknown = {};
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { message: text };
    }
  }

  if (!response.ok) {
    const msg =
      typeof parsed === 'object' &&
      parsed !== null &&
      'message' in parsed &&
      typeof parsed.message === 'string'
        ? parsed.message
        : `HTTP ${response.status}`;
    throw new ApiRequestError(response.status, msg);
  }

  return parsed as T;
}

export function fetchDashboardState(): Promise<DashboardApiState> {
  return requestJson<DashboardApiState>('/api/state');
}

export function fetchTaskDetail(taskId: string): Promise<TaskDetailView> {
  return requestJson<TaskDetailView>(`/api/tasks/${encodeURIComponent(taskId)}`);
}

export async function createUserTask(payload: {
  phaseId: string;
  title: string;
  description?: string | null;
  archNodeId?: string | null;
  sortOrder?: number;
}): Promise<TaskModel> {
  const res = await requestJson<{ task: TaskModel }>('/api/tasks', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return res.task;
}

export async function updateUserTask(
  taskId: string,
  payload: {
    title?: string;
    description?: string | null;
    status?: TaskStatus;
    sortOrder?: number;
    archNodeId?: string | null;
    note?: string | null;
  },
): Promise<TaskModel> {
  const res = await requestJson<{ task: TaskModel }>(
    `/api/tasks/${encodeURIComponent(taskId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
  );
  return res.task;
}

export async function deleteUserTask(taskId: string): Promise<string> {
  const res = await requestJson<{ deletedTaskId: string }>(
    `/api/tasks/${encodeURIComponent(taskId)}`,
    {
      method: 'DELETE',
    },
  );
  return res.deletedTaskId;
}

export async function resolveMilestoneApproval(
  approvalId: string,
  payload: {
    status: 'approved' | 'rejected';
    feedback?: string | null;
    annotations: ReviewAnnotation[];
  },
): Promise<ApprovalModel> {
  const res = await requestJson<{ approval: ApprovalModel }>(
    `/api/approvals/${encodeURIComponent(approvalId)}/resolve`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
  return res.approval;
}

export async function updateProjectSettings(
  payload: Partial<ProjectSettings>,
): Promise<ProjectSettings> {
  const res = await requestJson<{ settings: ProjectSettings }>('/api/settings', {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
  return res.settings;
}

export type SseConnectionState = 'connecting' | 'live' | 'reconnecting';

export function subscribeSseEvents(handlers: {
  onStateChange: (state: SseConnectionState) => void;
  onEvent: (event: ServerSseEvent) => void;
  onReconnect: () => void;
}): () => void {
  let disposed = false;
  let source: EventSource | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  let hasConnectedOnce = false;

  const cleanupSource = (): void => {
    if (source) {
      source.close();
      source = null;
    }
  };

  const connect = (): void => {
    if (disposed) {
      return;
    }
    cleanupSource();
    handlers.onStateChange(hasConnectedOnce ? 'reconnecting' : 'connecting');

    const es = new EventSource('/api/events');
    source = es;

    const parseAndDispatch = (fallbackType: ServerSseEvent['type'], rawData: string): void => {
      try {
        const parsed = JSON.parse(rawData) as ServerSseEvent;
        handlers.onEvent(parsed);
      } catch {
        handlers.onEvent({ type: fallbackType, timestamp: new Date().toISOString() });
      }
    };

    es.addEventListener('connected', (ev: MessageEvent<string>) => {
      if (disposed || source !== es) {
        return;
      }
      attempt = 0;
      const wasReconnect = hasConnectedOnce;
      hasConnectedOnce = true;
      handlers.onStateChange('live');
      if (wasReconnect) {
        handlers.onReconnect();
      }
      parseAndDispatch('connected', ev.data);
    });

    es.addEventListener('state_changed', (ev: MessageEvent<string>) => {
      if (disposed || source !== es) {
        return;
      }
      parseAndDispatch('state_changed', ev.data);
    });

    es.addEventListener('approval_requested', (ev: MessageEvent<string>) => {
      if (disposed || source !== es) {
        return;
      }
      parseAndDispatch('approval_requested', ev.data);
    });

    es.onerror = () => {
      if (disposed || source !== es) {
        return;
      }
      cleanupSource();
      handlers.onStateChange('reconnecting');
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
      }
      const delayMs = Math.min(10_000, 500 * 2 ** Math.min(attempt, 5));
      attempt += 1;
      reconnectTimer = setTimeout(connect, delayMs);
    };
  };

  connect();

  return () => {
    disposed = true;
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    cleanupSource();
  };
}
