import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SERVER_STATE_FILENAME,
  getDashboardStatus,
  notifyWebServer,
  readServerState,
  type NotifyPayload,
} from '../../src/mcp/daemon-bridge.js';

function startMockServer(
  handler: (reqUrl: string, method: string, body: string) => { status: number; json: unknown },
): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => {
        body += chunk.toString('utf8');
      });
      req.on('end', () => {
        const result = handler(req.url ?? '/', req.method ?? 'GET', body);
        res.writeHead(result.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(result.json));
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to bind ephemeral port'));
        return;
      }
      resolve({ server, port: addr.port });
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

describe('SPEC-002 Cross-Process Daemon Bridge (127.0.0.1 only)', () => {
  let roadmapDir: string;
  let mockServer: Server | null = null;

  beforeEach(() => {
    roadmapDir = mkdtempSync(join(tmpdir(), 'nexus-board-bridge-'));
  });

  afterEach(async () => {
    if (mockServer) {
      await closeServer(mockServer);
      mockServer = null;
    }
    rmSync(roadmapDir, { recursive: true, force: true });
  });

  it('AC-5: gracefully handles missing, corrupt, non-localhost, or stale-PID server.json', async () => {
    expect(readServerState(roadmapDir)).toBeNull();
    expect(await getDashboardStatus(roadmapDir)).toEqual({
      running: false,
      url: null,
      activeSseClients: 0,
    });
    expect(
      await notifyWebServer(roadmapDir, {
        type: 'task_updated',
        timestamp: new Date().toISOString(),
      }),
    ).toBe(false);

    // Corrupt JSON
    writeFileSync(join(roadmapDir, SERVER_STATE_FILENAME), '{bad json', 'utf8');
    expect(readServerState(roadmapDir)).toBeNull();

    // Non-127.0.0.1 host must be rejected strictly
    writeFileSync(
      join(roadmapDir, SERVER_STATE_FILENAME),
      JSON.stringify({
        pid: process.pid,
        port: 4321,
        host: '0.0.0.0',
        startedAt: new Date().toISOString(),
      }),
      'utf8',
    );
    expect(readServerState(roadmapDir)).toBeNull();

    // Dead PID (very high unlikely PID)
    writeFileSync(
      join(roadmapDir, SERVER_STATE_FILENAME),
      JSON.stringify({
        pid: 99999999,
        port: 4321,
        host: '127.0.0.1',
        startedAt: new Date().toISOString(),
      }),
      'utf8',
    );
    expect(readServerState(roadmapDir)).toBeNull();
  });

  it('AC-5: queries /api/internal/health and posts /api/internal/notify to 127.0.0.1', async () => {
    const receivedNotifications: NotifyPayload[] = [];
    const started = await startMockServer((url, method, body) => {
      if (method === 'GET' && url === '/api/internal/health') {
        return { status: 200, json: { ok: true, activeSseClients: 2 } };
      }
      if (method === 'POST' && url === '/api/internal/notify') {
        receivedNotifications.push(JSON.parse(body) as NotifyPayload);
        return { status: 200, json: { ok: true } };
      }
      return { status: 404, json: { ok: false } };
    });
    mockServer = started.server;

    writeFileSync(
      join(roadmapDir, SERVER_STATE_FILENAME),
      JSON.stringify({
        pid: process.pid,
        port: started.port,
        host: '127.0.0.1',
        startedAt: new Date().toISOString(),
      }),
      'utf8',
    );

    const status = await getDashboardStatus(roadmapDir, 1000);
    expect(status).toEqual({
      running: true,
      url: `http://127.0.0.1:${started.port}`,
      activeSseClients: 2,
    });

    const payload = {
      type: 'approval_requested' as const,
      taskId: 't-1',
      approvalId: 'app-1',
      timestamp: '2026-12-30T10:00:00.000Z',
    };
    const notified =
      (await notifyWebServer(roadmapDir, payload)) || (await notifyWebServer(roadmapDir, payload));
    expect(notified).toBe(true);
    expect(receivedNotifications).toHaveLength(1);
    expect(receivedNotifications[0]?.type).toBe('approval_requested');
    expect(receivedNotifications[0]?.approvalId).toBe('app-1');
  });
});
