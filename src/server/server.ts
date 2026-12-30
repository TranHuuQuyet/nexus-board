import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { atomicWriteFile, openStorage } from '../db/index.js';
import {
  SERVER_STATE_FILENAME,
  serverStateFileSchema,
  type ServerStateFile,
} from '../mcp/daemon-bridge.js';
import { getCurrentGitBranch } from '../mcp/git.js';
import { handleHttpRequest } from './api.js';
import { SseHub } from './sse.js';

const DEFAULT_PREFERRED_PORT = 4321;
const MAX_PORT_FALLBACK_ATTEMPTS = 10;
const DEFAULT_IDLE_SHUTDOWN_MS = 30 * 60 * 1000; // 30 minutes
const DEFAULT_IDLE_CHECK_INTERVAL_MS = 60 * 1000; // 1 minute
const SHUTDOWN_DRAIN_TIMEOUT_MS = 2_000;

export interface WebServerOptions {
  repoDir: string;
  roadmapDir?: string;
  publicDir?: string;
  preferredPort?: number;
  idleShutdownMs?: number;
  idleCheckIntervalMs?: number;
  dataVersionPollMs?: number;
  sseHeartbeatMs?: number;
  onAutoShutdown?: () => void;
}

export interface WebServerHandle {
  readonly port: number;
  readonly url: string;
  readonly activeSseClients: number;
  close(): Promise<void>;
}

function listenOnLocalhost(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException): void => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off('error', onError);
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to determine bound TCP port'));
        return;
      }
      resolve(addr.port);
    };

    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

async function bindWithFallback(server: Server, preferredPort: number): Promise<number> {
  if (preferredPort === 0) {
    return listenOnLocalhost(server, 0);
  }

  for (let offset = 0; offset < MAX_PORT_FALLBACK_ATTEMPTS; offset += 1) {
    const candidate = preferredPort + offset;
    if (candidate > 65535) {
      break;
    }
    try {
      return await listenOnLocalhost(server, candidate);
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        String(error.code) === 'EADDRINUSE'
      ) {
        continue;
      }
      throw error;
    }
  }

  // Final fallback: let OS pick any available ephemeral port on 127.0.0.1
  return listenOnLocalhost(server, 0);
}

function removeServerStateIfOwned(statePath: string, expectedPid: number, expectedPort: number): void {
  if (!existsSync(statePath)) {
    return;
  }
  try {
    const raw: unknown = JSON.parse(readFileSync(statePath, 'utf8'));
    const parsed = serverStateFileSchema.safeParse(raw);
    if (parsed.success && parsed.data.pid === expectedPid && parsed.data.port === expectedPort) {
      unlinkSync(statePath);
    }
  } catch {
    // Ignore cleanup errors if server.json was already replaced or removed
  }
}

function closeHttpServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

export async function startWebServer(options: WebServerOptions): Promise<WebServerHandle> {
  const repoDir = options.repoDir;
  const roadmapDir = options.roadmapDir ?? join(repoDir, '.agent-roadmap');
  const publicDir = options.publicDir ?? join(repoDir, 'dist', 'public');
  const preferredPort = options.preferredPort ?? DEFAULT_PREFERRED_PORT;
  const idleShutdownMs = Math.max(50, options.idleShutdownMs ?? DEFAULT_IDLE_SHUTDOWN_MS);
  const idleCheckIntervalMs = Math.max(
    25,
    options.idleCheckIntervalMs ?? DEFAULT_IDLE_CHECK_INTERVAL_MS,
  );

  const startedAtMs = Date.now();
  let lastActivityAtMs = startedAtMs;
  let boundPort = 0;
  let closed = false;
  const inFlight = new Set<Promise<void>>();

  const touchActivity = (): void => {
    lastActivityAtMs = Date.now();
  };

  const storage = openStorage(roadmapDir, {
    getCurrentGitBranch: () => getCurrentGitBranch(repoDir),
  });
  const sseHub = new SseHub({
    heartbeatMs: options.sseHeartbeatMs,
    dataVersionPollMs: options.dataVersionPollMs,
    // Reset idle countdown when the last SSE client disconnects (prevents immediate shutdown on Cmd+R refresh)
    onClientDisconnect: touchActivity,
    onExternalChange: touchActivity,
  });

  const server = createServer((req, res) => {
    const task = handleHttpRequest(req, res, {
      repoDir,
      roadmapDir,
      publicDir,
      startedAtMs,
      storage,
      sseHub,
      getServerUrl: () => `http://127.0.0.1:${boundPort}`,
      touchActivity,
      isClosing: () => closed,
    }).catch(() => {
      if (!res.headersSent && !res.writableEnded && !res.destroyed) {
        const body = JSON.stringify({
          error: 'InternalServerError',
          message: 'Unhandled request error',
        });
        res.writeHead(500, {
          'content-type': 'application/json; charset=utf-8',
          'content-length': Buffer.byteLength(body, 'utf8'),
        });
        res.end(body);
      } else if (!res.destroyed) {
        res.destroy();
      }
    });

    inFlight.add(task);
    void task.finally(() => {
      inFlight.delete(task);
    });
  });

  const statePath = join(roadmapDir, SERVER_STATE_FILENAME);
  try {
    boundPort = await bindWithFallback(server, preferredPort);

    const stateFile: ServerStateFile = {
      pid: process.pid,
      port: boundPort,
      host: '127.0.0.1',
      startedAt: new Date(startedAtMs).toISOString(),
    };
    atomicWriteFile(statePath, `${JSON.stringify(stateFile, null, 2)}\n`);
    sseHub.startWatchers(storage.db);
  } catch (error) {
    sseHub.close();
    if (server.listening) {
      server.closeAllConnections?.();
      await closeHttpServer(server);
    }
    if (boundPort > 0) {
      removeServerStateIfOwned(statePath, process.pid, boundPort);
    }
    storage.close();
    throw error;
  }

  const serverUrl = `http://127.0.0.1:${boundPort}`;
  let closePromise: Promise<void> | null = null;
  let idleTimer: ReturnType<typeof setInterval> | null = null;

  const close = (): Promise<void> => {
    if (closePromise !== null) {
      return closePromise;
    }
    closed = true;

    closePromise = (async () => {
      if (idleTimer !== null) {
        clearInterval(idleTimer);
        idleTimer = null;
      }

      sseHub.close();
      const httpCloseDone = closeHttpServer(server);
      server.closeIdleConnections?.();

      // Drain in-flight HTTP requests before closing SQLite to avoid ERR_INVALID_STATE
      if (inFlight.size > 0) {
        let drainTimer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          Promise.allSettled(Array.from(inFlight)),
          new Promise<void>((resolve) => {
            drainTimer = setTimeout(resolve, SHUTDOWN_DRAIN_TIMEOUT_MS);
            drainTimer.unref();
          }),
        ]);
        if (drainTimer !== undefined) {
          clearTimeout(drainTimer);
        }
      }

      server.closeAllConnections?.();
      await httpCloseDone;

      removeServerStateIfOwned(statePath, process.pid, boundPort);
      storage.close();
    })();

    return closePromise;
  };

  idleTimer = setInterval(() => {
    if (closed) {
      return;
    }
    if (
      sseHub.clientCount === 0 &&
      inFlight.size === 0 &&
      Date.now() - lastActivityAtMs >= idleShutdownMs
    ) {
      void close()
        .then(() => {
          try {
            options.onAutoShutdown?.();
          } catch {
            // Isolate callback errors from process unhandledRejection
          }
        })
        .catch(() => undefined);
    }
  }, idleCheckIntervalMs);
  idleTimer.unref();

  return {
    get port(): number {
      return boundPort;
    },
    get url(): string {
      return serverUrl;
    },
    get activeSseClients(): number {
      return sseHub.clientCount;
    },
    close,
  };
}
