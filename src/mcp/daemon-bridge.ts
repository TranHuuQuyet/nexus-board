import { existsSync, readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { z } from 'zod';

export const SERVER_STATE_FILENAME = 'server.json';
const HEALTH_TIMEOUT_MS = 150;
const NOTIFY_TIMEOUT_MS = 100;
const MAX_LOCAL_RESPONSE_BYTES = 64 * 1024;

export const serverStateFileSchema = z.object({
  pid: z.number().int().positive(),
  port: z.number().int().min(1).max(65535),
  host: z.literal('127.0.0.1'),
  startedAt: z.string().trim().min(1),
});

export type ServerStateFile = z.infer<typeof serverStateFileSchema>;

const healthResponseSchema = z.object({
  ok: z.boolean(),
  activeSseClients: z.number().int().min(0),
});

export interface DashboardHealthStatus {
  running: boolean;
  url: string | null;
  activeSseClients: number;
}

export type NotifyEventType =
  | 'roadmap_updated'
  | 'task_updated'
  | 'architecture_updated'
  | 'approval_requested';

export interface NotifyPayload {
  type: NotifyEventType;
  taskId?: string;
  approvalId?: string;
  timestamp: string;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error) {
      // EPERM means process exists but is owned by another user
      return String(error.code) === 'EPERM';
    }
    return false;
  }
}

interface LocalHttpResult {
  statusCode: number;
  body: string;
}

function localHttpRequest(options: {
  port: number;
  path: string;
  method: 'GET' | 'POST';
  timeoutMs: number;
  jsonBody?: string;
}): Promise<LocalHttpResult | null> {
  return new Promise((resolve) => {
    let settled = false;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = (result: LocalHttpResult | null): void => {
      if (!settled) {
        settled = true;
        if (deadlineTimer !== undefined) {
          clearTimeout(deadlineTimer);
        }
        resolve(result);
      }
    };

    const headers: Record<string, string | number> = {
      connection: 'close',
    };
    if (options.jsonBody !== undefined) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = Buffer.byteLength(options.jsonBody, 'utf8');
    }

    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: options.port,
        path: options.path,
        method: options.method,
        headers,
        agent: false,
        timeout: options.timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let totalBytes = 0;

        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes > MAX_LOCAL_RESPONSE_BYTES) {
            req.destroy();
            finish(null);
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          finish({
            statusCode: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', () => finish(null));
      },
    );

    // Enforce hard wall-clock deadline (not just socket idle timeout)
    deadlineTimer = setTimeout(() => {
      req.destroy();
      finish(null);
    }, options.timeoutMs);
    deadlineTimer.unref();

    req.on('timeout', () => {
      req.destroy();
      finish(null);
    });
    req.on('error', () => finish(null));

    if (options.jsonBody !== undefined) {
      req.write(options.jsonBody);
    }
    req.end();
  });
}

export function readServerState(roadmapDir: string): ServerStateFile | null {
  const statePath = join(roadmapDir, SERVER_STATE_FILENAME);
  if (!existsSync(statePath)) {
    return null;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(readFileSync(statePath, 'utf8'));
  } catch {
    return null;
  }

  const parsed = serverStateFileSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return null;
  }

  if (!isProcessAlive(parsed.data.pid)) {
    return null;
  }

  return parsed.data;
}

export async function getDashboardStatus(
  roadmapDir: string,
  timeoutMs: number = HEALTH_TIMEOUT_MS,
): Promise<DashboardHealthStatus> {
  const state = readServerState(roadmapDir);
  if (!state) {
    return { running: false, url: null, activeSseClients: 0 };
  }

  const baseUrl = `http://127.0.0.1:${state.port}`;
  const res = await localHttpRequest({
    port: state.port,
    path: '/api/internal/health',
    method: 'GET',
    timeoutMs,
  });

  if (!res || res.statusCode < 200 || res.statusCode >= 300) {
    return { running: false, url: null, activeSseClients: 0 };
  }

  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(res.body);
  } catch {
    return { running: false, url: null, activeSseClients: 0 };
  }

  const validated = healthResponseSchema.safeParse(parsedBody);
  if (!validated.success || !validated.data.ok) {
    return { running: false, url: null, activeSseClients: 0 };
  }

  return {
    running: true,
    url: baseUrl,
    activeSseClients: validated.data.activeSseClients,
  };
}

export async function notifyWebServer(
  roadmapDir: string,
  payload: NotifyPayload,
): Promise<boolean> {
  const state = readServerState(roadmapDir);
  if (!state) {
    return false;
  }

  const res = await localHttpRequest({
    port: state.port,
    path: '/api/internal/notify',
    method: 'POST',
    timeoutMs: NOTIFY_TIMEOUT_MS,
    jsonBody: JSON.stringify(payload),
  });

  return res !== null && res.statusCode >= 200 && res.statusCode < 300;
}
