import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request as httpRequest, type ClientRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openStorage } from '../../src/db/index.js';
import {
  SERVER_STATE_FILENAME,
  getDashboardStatus,
  notifyWebServer,
} from '../../src/mcp/daemon-bridge.js';
import {
  MAX_JSON_BODY_BYTES,
  startWebServer,
  type DashboardApiState,
  type WebServerHandle,
} from '../../src/server/index.js';

interface HttpResp {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
}

function rawLocalRequest(options: {
  port: number;
  path: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  flushHeadersOnly?: boolean;
}): Promise<HttpResp> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string | number> = {
      connection: 'close',
      ...(options.headers ?? {}),
    };
    if (options.body !== undefined && headers['content-length'] === undefined) {
      headers['content-length'] = Buffer.byteLength(options.body, 'utf8');
    }

    let settled = false;
    let gotResponse = false;
    let pendingSocketError: Error | null = null;

    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: options.port,
        path: options.path,
        method: options.method ?? 'GET',
        headers,
        agent: false,
      },
      (res) => {
        gotResponse = true;
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          if (!settled) {
            settled = true;
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              text: Buffer.concat(chunks).toString('utf8'),
            });
          }
        });
        res.on('error', (err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
      },
    );

    // When the server rejects an oversized request early (e.g. 413) and closes the socket
    // while the client is still flushing the body, Node may emit EPIPE/ECONNRESET on `req`
    // before delivering the buffered HTTP response. Defer rejection until `close` if no response arrives.
    req.on('error', (err: NodeJS.ErrnoException) => {
      if (settled) {
        return;
      }
      if (err.code === 'EPIPE' || err.code === 'ECONNRESET') {
        pendingSocketError = err;
        return;
      }
      settled = true;
      reject(err);
    });
    req.on('close', () => {
      if (!settled && !gotResponse) {
        settled = true;
        reject(pendingSocketError ?? new Error('Connection closed before receiving HTTP response'));
      }
    });

    if (options.flushHeadersOnly) {
      // Send only headers (e.g. oversized Content-Length) so the server can reply 413
      // and destroy the socket without racing against in-flight body bytes (Windows RST/ECONNRESET).
      req.flushHeaders();
    } else if (options.body !== undefined) {
      const bodyBuf = Buffer.from(options.body, 'utf8');
      const chunkSize = 16 * 1024;
      if (bodyBuf.length <= chunkSize) {
        req.end(bodyBuf);
      } else {
        // Flush headers and stream large bodies in small chunks so an early server 413
        // does not race against a single >SO_SNDBUF write and trigger client EPIPE.
        req.flushHeaders();
        let offset = 0;
        const writeNext = (): void => {
          if (settled || gotResponse || req.destroyed) {
            return;
          }
          if (offset >= bodyBuf.length) {
            req.end();
            return;
          }
          const slice = bodyBuf.subarray(offset, offset + chunkSize);
          offset += slice.length;
          req.write(slice, () => {
            setImmediate(writeNext);
          });
        };
        setImmediate(writeNext);
      }
    } else {
      req.end();
    }
  });
}

interface SseClientHandle {
  events: Array<{ event: string; data: unknown }>;
  waitForEvent(eventName: string, minCount?: number, timeoutMs?: number): Promise<void>;
  close(): void;
}

function connectSseClient(port: number): Promise<SseClientHandle> {
  return new Promise((resolve, reject) => {
    const events: Array<{ event: string; data: unknown }> = [];
    const waiters: Array<() => void> = [];
    let buffer = '';
    let resolved = false;

    const req: ClientRequest = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/api/events',
        method: 'GET',
        headers: { accept: 'text/event-stream' },
        agent: false,
      },
      (res) => {
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          buffer += chunk;
          const frames = buffer.split('\n\n');
          buffer = frames.pop() ?? '';
          for (const frame of frames) {
            if (!frame.trim() || frame.startsWith(':')) {
              continue;
            }
            let eventName = 'message';
            let dataStr = '';
            for (const line of frame.split('\n')) {
              if (line.startsWith('event:')) {
                eventName = line.slice(6).trim();
              } else if (line.startsWith('data:')) {
                dataStr += line.slice(5).trim();
              }
            }
            let parsedData: unknown = dataStr;
            try {
              parsedData = JSON.parse(dataStr);
            } catch {
              // keep raw string
            }
            events.push({ event: eventName, data: parsedData });
            for (const notify of waiters.splice(0)) {
              notify();
            }
            if (!resolved && eventName === 'connected') {
              resolved = true;
              resolve(handle);
            }
          }
        });
      },
    );

    const handle: SseClientHandle = {
      events,
      waitForEvent(eventName: string, minCount = 1, timeoutMs = 2500): Promise<void> {
        const countMatching = (): number =>
          events.filter((item) => item.event === eventName).length;
        if (countMatching() >= minCount) {
          return Promise.resolve();
        }
        return new Promise((resWait, rejWait) => {
          const timer = setTimeout(() => {
            rejWait(new Error(`Timed out waiting for SSE event "${eventName}" (count=${minCount})`));
          }, timeoutMs);
          const check = (): void => {
            if (countMatching() >= minCount) {
              clearTimeout(timer);
              resWait();
            } else {
              waiters.push(check);
            }
          };
          waiters.push(check);
        });
      },
      close(): void {
        req.destroy();
      },
    };

    req.on('error', (err) => {
      if (!resolved) {
        reject(err);
      }
    });
    req.end();
  });
}

describe('SPEC-003 Local HTTP/SSE Server, 2-Way REST API, Security & Auto-Shutdown', () => {
  let tempDir: string;
  let repoDir: string;
  let roadmapDir: string;
  let publicDir: string;
  const openServers: WebServerHandle[] = [];

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'nexus-board-srv-'));
    repoDir = join(tempDir, 'repo');
    roadmapDir = join(repoDir, '.agent-roadmap');
    publicDir = join(repoDir, 'dist', 'public');
    mkdirSync(repoDir, { recursive: true });
  });

  afterEach(async () => {
    for (const srv of openServers.splice(0)) {
      await srv.close();
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('AC-1: handles EADDRINUSE port fallback, manages server.json, and interoperates with SPEC-002 daemon-bridge', async () => {
    const serverA = await startWebServer({
      repoDir,
      roadmapDir,
      preferredPort: 0,
    });
    openServers.push(serverA);

    // Start second server on the exact same port as serverA -> must fall back to port+1
    const repoB = join(tempDir, 'repo-b');
    const roadmapB = join(repoB, '.agent-roadmap');
    mkdirSync(repoB, { recursive: true });

    const serverB = await startWebServer({
      repoDir: repoB,
      roadmapDir: roadmapB,
      preferredPort: serverA.port,
    });
    openServers.push(serverB);

    expect(serverB.port).not.toBe(serverA.port);
    expect(existsSync(join(roadmapB, SERVER_STATE_FILENAME))).toBe(true);

    // Real cross-layer integration with SPEC-002 daemon-bridge
    const health = await getDashboardStatus(roadmapB, 1000);
    expect(health).toEqual({
      running: true,
      url: serverB.url,
      activeSseClients: 0,
    });

    const notified = await notifyWebServer(roadmapB, {
      type: 'task_updated',
      taskId: 't-1',
      timestamp: new Date().toISOString(),
    });
    expect(notified).toBe(true);

    await serverB.close();
    expect(existsSync(join(roadmapB, SERVER_STATE_FILENAME))).toBe(false);
  });

  it('AC-2: pushes SSE events immediately on /api/internal/notify AND via PRAGMA data_version fallback on external SQLite writes', async () => {
    const server = await startWebServer({
      repoDir,
      roadmapDir,
      preferredPort: 0,
      dataVersionPollMs: 60,
    });
    openServers.push(server);

    const sse = await connectSseClient(server.port);
    try {
      expect(server.activeSseClients).toBe(1);

      // 1. Instant delivery via /api/internal/notify
      const ok = await notifyWebServer(roadmapDir, {
        type: 'approval_requested',
        taskId: 't-1',
        approvalId: 'app-99',
        timestamp: new Date().toISOString(),
      });
      expect(ok).toBe(true);
      await sse.waitForEvent('approval_requested', 1);

      // 2. Fallback delivery via PRAGMA data_version when another process writes directly to SQLite without notifying
      const externalDb = openStorage(roadmapDir);
      try {
        externalDb.repo.upsertRoadmap({
          projectName: 'External Write',
          phases: [{ id: 'p-1', title: 'P1', tasks: [{ id: 't-ext', title: 'From MCP' }] }],
        });
      } finally {
        externalDb.close();
      }

      await sse.waitForEvent('state_changed', 1);
    } finally {
      sse.close();
    }
  });

  it('AC-3: executes all 2-way REST API endpoints, computes stale agent idle status, and queues user_events', async () => {
    // Seed initial phase, approval, and a stale agent (last seen 1 hour ago)
    const seed = openStorage(roadmapDir);
    seed.repo.upsertRoadmap({
      projectName: 'Control Plane API',
      phases: [
        {
          id: 'p-1',
          title: 'Phase 1',
          tasks: [{ id: 't-agent', title: 'Agent Task', archNodeId: 'CoreAPI' }],
        },
      ],
    });
    seed.repo.createApproval({
      id: 'app-1',
      taskId: 't-agent',
      summary: 'Review Phase 1',
    });
    seed.db
      .prepare(
        "INSERT INTO agents (id, name, role, status, current_task_id, last_seen_at) VALUES ('stale-1', 'Claude', 'dev', 'working', 't-agent', ?)",
      )
      .run(new Date(Date.now() - 60 * 60 * 1000).toISOString());
    seed.close();

    const server = await startWebServer({
      repoDir,
      roadmapDir,
      preferredPort: 0,
    });
    openServers.push(server);

    // 1. POST /api/tasks -> creates user task
    const createRes = await rawLocalRequest({
      port: server.port,
      path: '/api/tasks',
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        phaseId: 'p-1',
        title: 'User Dark Mode',
        description: 'Add theme switcher',
        archNodeId: 'WebUI',
      }),
    });
    expect(createRes.status).toBe(201);
    const createdBody = JSON.parse(createRes.text) as { task: { id: string; createdBy: string } };
    expect(createdBody.task.createdBy).toBe('user');
    const userTaskId = createdBody.task.id;

    // 2. GET /api/tasks/:id
    const detailRes = await rawLocalRequest({
      port: server.port,
      path: `/api/tasks/${encodeURIComponent(userTaskId)}`,
    });
    expect(detailRes.status).toBe(200);
    expect(detailRes.text).toContain('User Dark Mode');

    // 3. PATCH /api/tasks/:id (edit + reorder)
    const editRes = await rawLocalRequest({
      port: server.port,
      path: `/api/tasks/${encodeURIComponent(userTaskId)}`,
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'User Dark Mode v2', status: 'todo' }),
    });
    expect(editRes.status).toBe(200);

    const reorderRes = await rawLocalRequest({
      port: server.port,
      path: `/api/tasks/${encodeURIComponent(userTaskId)}`,
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sortOrder: 0 }),
    });
    expect(reorderRes.status).toBe(200);

    // 4. POST /api/approvals/:id/resolve with Point-and-Comment annotations
    const resolveRes = await rawLocalRequest({
      port: server.port,
      path: '/api/approvals/app-1/resolve',
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        status: 'rejected',
        feedback: 'Tighten schema',
        annotations: [{ targetType: 'node', targetId: 'CoreAPI', comment: 'Add rate limit' }],
      }),
    });
    expect(resolveRes.status).toBe(200);
    expect(resolveRes.text).toContain('Add rate limit');

    // 5. PATCH /api/settings
    const settingsRes = await rawLocalRequest({
      port: server.port,
      path: '/api/settings',
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ maxRetryWarning: 5 }),
    });
    expect(settingsRes.status).toBe(200);

    // 6. DELETE /api/tasks/:id
    const deleteRes = await rawLocalRequest({
      port: server.port,
      path: `/api/tasks/${encodeURIComponent(userTaskId)}`,
      method: 'DELETE',
    });
    expect(deleteRes.status).toBe(200);

    // 7. GET /api/state -> verifies computed idle agent & hasPendingUserEvents
    const stateRes = await rawLocalRequest({ port: server.port, path: '/api/state' });
    expect(stateRes.status).toBe(200);
    const apiState = JSON.parse(stateRes.text) as DashboardApiState;
    expect(apiState.state.settings.maxRetryWarning).toBe(5);
    expect(apiState.hasPendingUserEvents).toBe(true);
    const staleAgent = apiState.state.agents.find((a) => a.id === 'stale-1');
    expect(staleAgent?.status).toBe('idle');

    // Verify all 5 user_events were queued for MCP piggybacking
    const verifier = openStorage(roadmapDir);
    try {
      const events = verifier.repo.consumePendingUserEvents();
      expect(events.map((e) => e.eventType)).toEqual([
        'task_created',
        'task_edited',
        'task_reordered',
        'approval_resolved',
        'task_deleted',
      ]);
    } finally {
      verifier.close();
    }
  });

  it('AC-4: enforces DNS rebinding, CSRF Origin, 256KB body limit, static path traversal/symlink blocks, and fallback HTML', async () => {
    mkdirSync(publicDir, { recursive: true });
    writeFileSync(join(publicDir, 'index.html'), '<html><body>Built UI</body></html>', 'utf8');
    writeFileSync(join(tempDir, 'secret.txt'), 'TOP_SECRET', 'utf8');
    symlinkSync(join(tempDir, 'secret.txt'), join(publicDir, 'escaped-link.txt'));

    const server = await startWebServer({
      repoDir,
      roadmapDir,
      publicDir,
      preferredPort: 0,
    });
    openServers.push(server);

    // DNS rebinding Host header -> 403
    const evilHost = await rawLocalRequest({
      port: server.port,
      path: '/api/state',
      headers: { host: 'evil.example.com' },
    });
    expect(evilHost.status).toBe(403);

    // Cross-site Origin on mutating POST -> 403
    const evilOrigin = await rawLocalRequest({
      port: server.port,
      path: '/api/settings',
      method: 'PATCH',
      headers: { origin: 'https://evil.example.com', 'content-type': 'application/json' },
      body: JSON.stringify({ maxRetryWarning: 9 }),
    });
    expect(evilOrigin.status).toBe(403);

    // Oversized JSON body > 256KB -> 413 (headers-only avoids Windows TCP RST on early req.destroy())
    const tooLarge = await rawLocalRequest({
      port: server.port,
      path: '/api/settings',
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        'content-length': String(MAX_JSON_BODY_BYTES + 1024),
      },
      flushHeadersOnly: true,
    });
    expect(tooLarge.status).toBe(413);

    // Malformed JSON -> 400
    const badJson = await rawLocalRequest({
      port: server.port,
      path: '/api/settings',
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: '{invalid',
    });
    expect(badJson.status).toBe(400);

    // Static valid index.html -> 200
    const okHtml = await rawLocalRequest({ port: server.port, path: '/' });
    expect(okHtml.status).toBe(200);
    expect(okHtml.text).toContain('Built UI');

    // Path traversal -> 403
    const traversal = await rawLocalRequest({ port: server.port, path: '/%2e%2e/secret.txt' });
    expect(traversal.status).toBe(403);

    // Symlink escaping publicDir -> 403
    const symlinkEscape = await rawLocalRequest({ port: server.port, path: '/escaped-link.txt' });
    expect(symlinkEscape.status).toBe(403);

    // HEAD request returns content-length with empty body
    const headRes = await rawLocalRequest({ port: server.port, path: '/', method: 'HEAD' });
    expect(headRes.status).toBe(200);
    expect(Number(headRes.headers['content-length'])).toBeGreaterThan(0);
    expect(headRes.text).toBe('');

    // Unknown /api/* route & missing task -> 404
    const unknownApi = await rawLocalRequest({ port: server.port, path: '/api/nope' });
    expect(unknownApi.status).toBe(404);
    const missingTask = await rawLocalRequest({ port: server.port, path: '/api/tasks/missing-id' });
    expect(missingTask.status).toBe(404);

    // Preserves newer server.json if overwritten by another PID/port before close()
    const statePath = join(roadmapDir, SERVER_STATE_FILENAME);
    writeFileSync(
      statePath,
      JSON.stringify({
        pid: process.pid + 12345,
        port: 9999,
        host: '127.0.0.1',
        startedAt: new Date().toISOString(),
      }),
      'utf8',
    );
    await server.close();
    expect(existsSync(statePath)).toBe(true);
  });

  it('AC-4: stays alive while SSE client is open, resets idle window on SSE disconnect (browser refresh), and auto-shuts down once truly idle', async () => {
    let autoShutdownFired = false;
    const server = await startWebServer({
      repoDir,
      roadmapDir,
      preferredPort: 0,
      idleShutdownMs: 180,
      idleCheckIntervalMs: 30,
      onAutoShutdown: () => {
        autoShutdownFired = true;
      },
    });
    openServers.push(server);

    const sse = await connectSseClient(server.port);
    // Stay connected longer than idleShutdownMs -> must NOT shut down while SSE client is active
    await new Promise((r) => setTimeout(r, 240));
    expect(autoShutdownFired).toBe(false);
    expect(existsSync(join(roadmapDir, SERVER_STATE_FILENAME))).toBe(true);

    // Disconnect SSE client (simulating browser refresh Cmd+R): idle window MUST reset fresh, not fire immediately!
    sse.close();
    await new Promise((r) => setTimeout(r, 70));
    expect(autoShutdownFired).toBe(false);

    // Wait past the fresh idleShutdownMs window -> server auto-shuts down cleanly and deletes server.json
    await new Promise((r) => setTimeout(r, 260));

    expect(autoShutdownFired).toBe(true);
    expect(existsSync(join(roadmapDir, SERVER_STATE_FILENAME))).toBe(false);
  });
});
