import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';

export type ServerSseEventType = 'connected' | 'state_changed' | 'approval_requested';

export interface ServerSseEvent {
  type: ServerSseEventType;
  taskId?: string;
  approvalId?: string;
  timestamp: string;
}

export interface SseHubOptions {
  heartbeatMs?: number;
  dataVersionPollMs?: number;
  onClientDisconnect?: () => void;
  onExternalChange?: () => void;
}

const DEFAULT_HEARTBEAT_MS = 25_000;
const DEFAULT_DATA_VERSION_POLL_MS = 2_000;

function readDataVersion(db: DatabaseSync): number | null {
  try {
    const row = db.prepare('PRAGMA data_version;').get() as { data_version?: unknown } | undefined;
    if (typeof row?.data_version === 'number') {
      return row.data_version;
    }
    if (typeof row?.data_version === 'bigint') {
      return Number(row.data_version);
    }
    return null;
  } catch {
    return null;
  }
}

export class SseHub {
  private readonly clients = new Map<ServerResponse, () => void>();
  private readonly heartbeatMs: number;
  private readonly dataVersionPollMs: number;
  private readonly onClientDisconnect?: () => void;
  private readonly onExternalChange?: () => void;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private dataVersionTimer: ReturnType<typeof setInterval> | null = null;
  private lastDataVersion: number | null = null;
  private closed = false;

  public constructor(options: SseHubOptions = {}) {
    this.heartbeatMs = Math.max(50, options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);
    this.dataVersionPollMs = Math.max(50, options.dataVersionPollMs ?? DEFAULT_DATA_VERSION_POLL_MS);
    this.onClientDisconnect = options.onClientDisconnect;
    this.onExternalChange = options.onExternalChange;
  }

  public get clientCount(): number {
    return this.clients.size;
  }

  public startWatchers(db: DatabaseSync): void {
    if (this.closed) {
      return;
    }

    if (this.heartbeatTimer === null) {
      this.heartbeatTimer = setInterval(() => {
        for (const [res, cleanup] of Array.from(this.clients.entries())) {
          if (res.writableEnded || res.destroyed) {
            cleanup();
            continue;
          }
          try {
            res.write(': keepalive\n\n');
          } catch {
            cleanup();
          }
        }
      }, this.heartbeatMs);
      this.heartbeatTimer.unref();
    }

    if (this.dataVersionTimer === null) {
      this.lastDataVersion = readDataVersion(db);
      this.dataVersionTimer = setInterval(() => {
        if (this.closed) {
          return;
        }
        const currentVersion = readDataVersion(db);
        if (
          currentVersion !== null &&
          this.lastDataVersion !== null &&
          currentVersion !== this.lastDataVersion
        ) {
          this.lastDataVersion = currentVersion;
          this.onExternalChange?.();
          this.broadcast({
            type: 'state_changed',
            timestamp: new Date().toISOString(),
          });
        } else if (currentVersion !== null && this.lastDataVersion === null) {
          this.lastDataVersion = currentVersion;
        }
      }, this.dataVersionPollMs);
      this.dataVersionTimer.unref();
    }
  }

  public attach(req: IncomingMessage, res: ServerResponse): void {
    if (this.closed) {
      const body = JSON.stringify({ error: 'ServerClosing', message: 'Server is shutting down' });
      res.writeHead(503, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(body, 'utf8'),
      });
      res.end(body);
      return;
    }

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.flushHeaders?.();

    let detached = false;
    const cleanup = (): void => {
      if (detached) {
        return;
      }
      detached = true;
      req.off('close', cleanup);
      res.off('close', cleanup);
      res.off('error', cleanup);
      const removed = this.clients.delete(res);
      if (removed && !this.closed) {
        this.onClientDisconnect?.();
      }
    };

    this.clients.set(res, cleanup);
    req.once('close', cleanup);
    res.once('close', cleanup);
    res.once('error', cleanup);

    const connectedEvent: ServerSseEvent = {
      type: 'connected',
      timestamp: new Date().toISOString(),
    };
    this.writeEvent(res, cleanup, connectedEvent);
  }

  public broadcast(event: ServerSseEvent): void {
    for (const [res, cleanup] of Array.from(this.clients.entries())) {
      this.writeEvent(res, cleanup, event);
    }
  }

  public close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;

    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.dataVersionTimer !== null) {
      clearInterval(this.dataVersionTimer);
      this.dataVersionTimer = null;
    }

    for (const [res, cleanup] of Array.from(this.clients.entries())) {
      cleanup();
      try {
        if (!res.writableEnded && !res.destroyed) {
          res.end();
        }
      } catch {
        // Ignore socket errors during shutdown
      }
    }
    this.clients.clear();
  }

  private writeEvent(res: ServerResponse, cleanup: () => void, event: ServerSseEvent): void {
    if (res.writableEnded || res.destroyed) {
      cleanup();
      return;
    }
    try {
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    } catch {
      cleanup();
    }
  }
}
