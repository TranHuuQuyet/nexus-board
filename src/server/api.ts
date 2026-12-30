import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import {
  EntityNotFoundError,
  StorageIntegrityError,
  StorageValidationError,
  nonEmptyStringSchema,
  parseOrThrow,
  reviewAnnotationSchema,
  taskStatusSchema,
  updateSettingsInputSchema,
  type AgentModel,
  type FullDashboardState,
  type StorageInstance,
} from '../db/index.js';
import { getCurrentGitBranch } from '../mcp/git.js';
import { detectCodeDrift, type CodeDriftReport } from './drift.js';
import type { SseHub } from './sse.js';
import { serveStaticAsset } from './static.js';

export const MAX_JSON_BODY_BYTES = 256 * 1024; // 256 KB

const ALLOWED_LOCAL_HOST_REGEX = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;

const notifyPayloadSchema = z.object({
  type: z.enum(['roadmap_updated', 'task_updated', 'architecture_updated', 'approval_requested']),
  taskId: z.string().trim().min(1).optional(),
  approvalId: z.string().trim().min(1).optional(),
  timestamp: z.string().trim().min(1),
});

const createUserTaskBodySchema = z.object({
  id: nonEmptyStringSchema.optional(),
  phaseId: nonEmptyStringSchema,
  title: nonEmptyStringSchema,
  description: z.string().nullable().optional(),
  archNodeId: z.string().trim().min(1).nullable().optional(),
  sortOrder: z.number().int().min(0).optional(),
});

const patchUserTaskBodySchema = z.object({
  title: nonEmptyStringSchema.optional(),
  description: z.string().nullable().optional(),
  status: taskStatusSchema.optional(),
  sortOrder: z.number().int().min(0).optional(),
  archNodeId: z.string().trim().min(1).nullable().optional(),
  note: z.string().trim().min(1).nullable().optional(),
});

const resolveApprovalBodySchema = z.object({
  status: z.enum(['approved', 'rejected']),
  feedback: z.string().trim().min(1).nullable().optional(),
  annotations: z.array(reviewAnnotationSchema).default([]),
});

export interface DashboardApiState {
  projectMeta: {
    repoDir: string;
    gitBranch: string | null;
    serverUrl: string;
  };
  state: FullDashboardState;
  drift: CodeDriftReport;
  hasPendingUserEvents: boolean;
}

class PayloadTooLargeError extends Error {
  public constructor() {
    super(`Request body exceeds ${MAX_JSON_BODY_BYTES} bytes limit`);
    this.name = 'PayloadTooLargeError';
  }
}

class MalformedJsonError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'MalformedJsonError';
  }
}

export interface ApiRouterContext {
  readonly repoDir: string;
  readonly roadmapDir: string;
  readonly publicDir: string;
  readonly startedAtMs: number;
  readonly storage: StorageInstance;
  readonly sseHub: SseHub;
  getServerUrl(): string;
  touchActivity(): void;
  isClosing(): boolean;
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  payload: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  if (res.headersSent || res.writableEnded || res.destroyed) {
    return;
  }
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body, 'utf8'),
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function isAllowedLocalHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) {
    return false;
  }
  return ALLOWED_LOCAL_HOST_REGEX.test(hostHeader.trim());
}

function isAllowedLocalOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) {
    return true;
  }
  try {
    const parsed = new URL(originHeader);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === '127.0.0.1' ||
        parsed.hostname === 'localhost' ||
        parsed.hostname === '[::1]' ||
        parsed.hostname === '::1')
    );
  } catch {
    return false;
  }
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const contentLengthHeader = req.headers['content-length'];
    if (typeof contentLengthHeader === 'string') {
      const declaredLength = Number.parseInt(contentLengthHeader, 10);
      if (!Number.isNaN(declaredLength) && declaredLength > MAX_JSON_BODY_BYTES) {
        reject(new PayloadTooLargeError());
        return;
      }
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const cleanup = (): void => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('aborted', onAborted);
      req.off('close', onClose);
    };

    const succeed = (val: unknown): void => {
      if (!settled) {
        settled = true;
        cleanup();
        resolve(val);
      }
    };

    const fail = (err: Error): void => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      }
    };

    const onData = (chunk: Buffer): void => {
      if (settled) {
        return;
      }
      totalBytes += chunk.length;
      if (totalBytes > MAX_JSON_BODY_BYTES) {
        req.pause();
        fail(new PayloadTooLargeError());
        return;
      }
      chunks.push(chunk);
    };

    const onEnd = (): void => {
      if (settled) {
        return;
      }
      if (totalBytes === 0) {
        succeed({});
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        succeed(JSON.parse(raw));
      } catch (error) {
        fail(
          new MalformedJsonError(
            `Invalid JSON body: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
      }
    };

    const onError = (error: Error): void => fail(error);
    const onAborted = (): void => fail(new MalformedJsonError('Request body aborted by client'));
    const onClose = (): void => {
      if (!req.complete) {
        fail(new MalformedJsonError('Request closed before body completed'));
      }
    };

    req.on('data', onData);
    req.once('end', onEnd);
    req.once('error', onError);
    req.once('aborted', onAborted);
    req.once('close', onClose);
  });
}

function computeAgentsWithIdleStatus(
  agents: readonly AgentModel[],
  agentIdleMinutes: number,
  nowMs: number,
): AgentModel[] {
  const idleThresholdMs = agentIdleMinutes * 60_000;
  return agents.map((agent) => {
    const lastSeenMs = Date.parse(agent.lastSeenAt);
    if (Number.isNaN(lastSeenMs) || nowMs - lastSeenMs > idleThresholdMs) {
      return { ...agent, status: 'idle' };
    }
    return agent;
  });
}

function decodeRouteParam(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new StorageValidationError(`Malformed route parameter: ${raw}`);
  }
}

export async function handleHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ApiRouterContext,
): Promise<void> {
  // 1. Strict DNS Rebinding protection
  if (!isAllowedLocalHost(req.headers.host)) {
    sendJson(res, 403, { error: 'Forbidden', message: 'Host header must be localhost or 127.0.0.1' });
    return;
  }

  const method = (req.method ?? 'GET').toUpperCase();

  // 2. Cross-site CSRF protection for state-changing requests carrying browser Origin
  if (method !== 'GET' && method !== 'HEAD' && !isAllowedLocalOrigin(req.headers.origin)) {
    sendJson(res, 403, { error: 'Forbidden', message: 'Cross-origin requests are not permitted' });
    return;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
  } catch {
    sendJson(res, 400, { error: 'BadRequest', message: 'Malformed request URL' });
    return;
  }

  const pathname = parsedUrl.pathname;

  try {
    // Non-API routes serve static frontend assets (inspect raw URL path before WHATWG URL collapses '..' / '%2e%2e')
    if (!pathname.startsWith('/api/')) {
      if (method !== 'GET' && method !== 'HEAD') {
        sendJson(res, 405, { error: 'MethodNotAllowed', message: `Method ${method} not allowed` });
        return;
      }
      ctx.touchActivity();
      const rawPathname = (req.url ?? '/').split('?')[0] ?? '/';
      serveStaticAsset(rawPathname, ctx.publicDir, res, method === 'HEAD');
      return;
    }

    if (ctx.isClosing()) {
      sendJson(res, 503, { error: 'ServerClosing', message: 'Server is shutting down' });
      return;
    }

    ctx.touchActivity();

    // Internal health endpoint (used by SPEC-002 daemon-bridge)
    if (method === 'GET' && pathname === '/api/internal/health') {
      sendJson(res, 200, {
        ok: true,
        activeSseClients: ctx.sseHub.clientCount,
        pid: process.pid,
        uptimeSec: Math.floor((Date.now() - ctx.startedAtMs) / 1000),
      });
      return;
    }

    // Internal notify endpoint (used by SPEC-002 daemon-bridge)
    if (method === 'POST' && pathname === '/api/internal/notify') {
      const body = await readJsonBody(req);
      const payload = parseOrThrow(notifyPayloadSchema, body, 'POST /api/internal/notify');
      ctx.sseHub.broadcast({
        type: payload.type === 'approval_requested' ? 'approval_requested' : 'state_changed',
        ...(payload.taskId ? { taskId: payload.taskId } : {}),
        ...(payload.approvalId ? { approvalId: payload.approvalId } : {}),
        timestamp: payload.timestamp,
      });
      sendJson(res, 200, { ok: true });
      return;
    }

    // Realtime SSE stream
    if (method === 'GET' && pathname === '/api/events') {
      ctx.sseHub.attach(req, res);
      return;
    }

    // Full Dashboard state + computed idle status + Code Drift report
    if (method === 'GET' && pathname === '/api/state') {
      const rawState = ctx.storage.repo.getFullDashboardState();
      const nowMs = Date.now();
      const stateWithIdle: FullDashboardState = {
        ...rawState,
        agents: computeAgentsWithIdleStatus(
          rawState.agents,
          rawState.settings.agentIdleMinutes,
          nowMs,
        ),
      };
      const drift = detectCodeDrift(ctx.repoDir, stateWithIdle.tasks, ctx.roadmapDir);
      const hasPendingUserEvents = ctx.storage.repo.hasPendingUserEvents();

      const response: DashboardApiState = {
        projectMeta: {
          repoDir: ctx.repoDir,
          gitBranch: getCurrentGitBranch(ctx.repoDir),
          serverUrl: ctx.getServerUrl(),
        },
        state: stateWithIdle,
        drift,
        hasPendingUserEvents,
      };
      sendJson(res, 200, response);
      return;
    }

    // Create task from Web (2-way control: User -> Agent)
    if (method === 'POST' && pathname === '/api/tasks') {
      const body = await readJsonBody(req);
      const parsed = parseOrThrow(createUserTaskBodySchema, body, 'POST /api/tasks');
      const task = ctx.storage.repo.createTask({
        ...parsed,
        createdBy: 'user',
      });
      ctx.storage.repo.recordUserEvent({
        eventType: 'task_created',
        taskId: task.id,
        summary: `User created task "${task.title}" in phase ${task.phaseId}`,
      });
      ctx.sseHub.broadcast({
        type: 'state_changed',
        taskId: task.id,
        timestamp: new Date().toISOString(),
      });
      sendJson(res, 201, { task });
      return;
    }

    // Task detail / update / delete: /api/tasks/:id
    const taskMatch = /^\/api\/tasks\/([^/]+)$/.exec(pathname);
    if (taskMatch?.[1]) {
      const taskId = decodeRouteParam(taskMatch[1]);

      if (method === 'GET') {
        const detail = ctx.storage.repo.getTaskDetail(taskId);
        sendJson(res, 200, detail);
        return;
      }

      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        const parsed = parseOrThrow(patchUserTaskBodySchema, body, 'PATCH /api/tasks/:id');
        const task = ctx.storage.repo.updateTask({
          taskId,
          ...parsed,
          actor: 'user',
        });
        const isReorder =
          parsed.sortOrder !== undefined &&
          parsed.title === undefined &&
          parsed.description === undefined &&
          parsed.status === undefined &&
          parsed.archNodeId === undefined &&
          parsed.note === undefined;
        ctx.storage.repo.recordUserEvent({
          eventType: isReorder ? 'task_reordered' : 'task_edited',
          taskId: task.id,
          summary: isReorder
            ? `User reordered task "${task.title}" to position ${task.sortOrder}`
            : `User updated task "${task.title}" (${task.status})`,
        });
        ctx.sseHub.broadcast({
          type: 'state_changed',
          taskId: task.id,
          timestamp: new Date().toISOString(),
        });
        sendJson(res, 200, { task });
        return;
      }

      if (method === 'DELETE') {
        const deleted = ctx.storage.repo.deleteTask(taskId);
        ctx.storage.repo.recordUserEvent({
          eventType: 'task_deleted',
          taskId: deleted.id,
          summary: `User deleted task "${deleted.title}"`,
        });
        ctx.sseHub.broadcast({
          type: 'state_changed',
          taskId: deleted.id,
          timestamp: new Date().toISOString(),
        });
        sendJson(res, 200, { deletedTaskId: deleted.id });
        return;
      }

      sendJson(res, 405, { error: 'MethodNotAllowed', message: `Method ${method} not allowed` });
      return;
    }

    // Resolve Milestone Approval (with Point-and-Comment annotations): POST /api/approvals/:id/resolve
    const approvalMatch = /^\/api\/approvals\/([^/]+)\/resolve$/.exec(pathname);
    if (approvalMatch?.[1] && method === 'POST') {
      const approvalId = decodeRouteParam(approvalMatch[1]);
      const body = await readJsonBody(req);
      const parsed = parseOrThrow(
        resolveApprovalBodySchema,
        body,
        'POST /api/approvals/:id/resolve',
      );
      const approval = ctx.storage.repo.resolveApproval({
        approvalId,
        status: parsed.status,
        feedback: parsed.feedback,
        annotations: parsed.annotations,
      });
      ctx.sseHub.broadcast({
        type: 'state_changed',
        taskId: approval.taskId,
        approvalId: approval.id,
        timestamp: new Date().toISOString(),
      });
      sendJson(res, 200, { approval });
      return;
    }

    // Update local alert/approval settings: PATCH /api/settings
    if (method === 'PATCH' && pathname === '/api/settings') {
      const body = await readJsonBody(req);
      const parsed = parseOrThrow(updateSettingsInputSchema, body, 'PATCH /api/settings');
      const settings = ctx.storage.repo.updateSettings(parsed);
      ctx.sseHub.broadcast({
        type: 'state_changed',
        timestamp: new Date().toISOString(),
      });
      sendJson(res, 200, { settings });
      return;
    }

    sendJson(res, 404, { error: 'NotFound', message: `Route not found: ${method} ${pathname}` });
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      res.once('finish', () => {
        req.destroy();
      });
      sendJson(res, 413, { error: error.name, message: error.message }, { connection: 'close' });
      return;
    }
    if (error instanceof MalformedJsonError || error instanceof StorageValidationError) {
      sendJson(res, 400, { error: error.name, message: error.message });
      return;
    }
    if (error instanceof EntityNotFoundError) {
      sendJson(res, 404, { error: error.name, message: error.message });
      return;
    }
    if (error instanceof StorageIntegrityError) {
      sendJson(res, 500, { error: error.name, message: error.message });
      return;
    }
    sendJson(res, 500, {
      error: 'InternalServerError',
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
