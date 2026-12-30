import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import {
  SERVER_STATE_FILENAME,
  getDashboardStatus,
  readServerState,
  type DashboardHealthStatus,
} from '../mcp/daemon-bridge.js';

export const SERVER_LOCK_FILENAME = 'server.lock';

const LOCAL_HTTP_URL_REGEX = /^http:\/\/127\.0\.0\.1:(\d+)\/?$/;
// 5000ms safety ceiling for cold Node.js start under heavy CPU contention (returns in ~150ms normally)
const DEFAULT_WAIT_TIMEOUT_MS = 5000;
const POLL_INTERVAL_MS = 80;
const STALE_LOCK_MS = 10_000;

const lockFileSchema = z.object({
  pid: z.number().int().positive(),
  ownerId: z.string().min(1),
  createdAt: z.number().int().positive(),
});

const verifiedHealthSchema = z.object({
  ok: z.literal(true),
  pid: z.number().int().positive(),
});

export interface EnsureDaemonOptions {
  repoDir: string;
  roadmapDir?: string;
  preferredPort?: number;
  idleMinutes?: number;
  cliEntryPath?: string;
  waitTimeoutMs?: number;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error) {
      return String(error.code) === 'EPERM';
    }
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => {
    setTimeout(resolveSleep, ms);
  });
}

export function resolveBundledPublicDir(): string {
  // When running from bundled dist/cli.js, public assets sit at dist/public
  const bundledSibling = resolve(import.meta.dirname, 'public');
  if (existsSync(join(bundledSibling, 'index.html'))) {
    return bundledSibling;
  }

  // When running from source src/cli/daemon.ts (tests / dev), look at <repo>/dist/public
  const fromSource = resolve(import.meta.dirname, '..', '..', 'dist', 'public');
  if (existsSync(join(fromSource, 'index.html'))) {
    return fromSource;
  }

  return bundledSibling;
}

export function resolveCliEntryPath(): string {
  // When executing inside dist/cli.js
  const bundledSelf = resolve(import.meta.dirname, 'cli.js');
  if (existsSync(bundledSelf)) {
    return bundledSelf;
  }

  // When executing from source src/cli/*.ts
  const fromSource = resolve(import.meta.dirname, '..', '..', 'dist', 'cli.js');
  if (existsSync(fromSource)) {
    return fromSource;
  }

  throw new Error(
    'Unable to locate built dist/cli.js entrypoint. Run `npm run build` first or pass cliEntryPath.',
  );
}

interface LockAcquisition {
  acquired: boolean;
  lockPath: string;
  ownerId: string;
}

function tryAcquireServerLock(roadmapDir: string): LockAcquisition {
  mkdirSync(roadmapDir, { recursive: true });
  const lockPath = join(roadmapDir, SERVER_LOCK_FILENAME);
  const ownerId = randomUUID();

  const attemptCreate = (): boolean => {
    let fd: number | null = null;
    try {
      fd = openSync(lockPath, 'wx', 0o600);
      const payload = JSON.stringify({ pid: process.pid, ownerId, createdAt: Date.now() });
      writeSync(fd, payload, null, 'utf8');
      return true;
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        String(error.code) === 'EEXIST'
      ) {
        return false;
      }
      throw error;
    } finally {
      if (fd !== null) {
        closeSync(fd);
      }
    }
  };

  if (attemptCreate()) {
    return { acquired: true, lockPath, ownerId };
  }

  // Inspect existing lock; use atomic rename-then-unlink so two contenders can never unlink a fresh live lock
  try {
    const raw: unknown = JSON.parse(readFileSync(lockPath, 'utf8'));
    const parsed = lockFileSchema.safeParse(raw);
    const isStale =
      !parsed.success ||
      !isProcessAlive(parsed.data.pid) ||
      Date.now() - parsed.data.createdAt > STALE_LOCK_MS;

    if (isStale) {
      const staleTmpPath = `${lockPath}.stale.${process.pid}.${randomUUID()}`;
      try {
        renameSync(lockPath, staleTmpPath);
        // Double-check the renamed file was actually stale before discarding
        try {
          unlinkSync(staleTmpPath);
        } catch {
          // Ignore cleanup error on temp stale file
        }
      } catch {
        // Another contender already reclaimed or removed the lock
      }
      return { acquired: attemptCreate(), lockPath, ownerId };
    }
  } catch {
    // Lock disappeared or unreadable between EEXIST and readFileSync; attempt once more
    return { acquired: attemptCreate(), lockPath, ownerId };
  }

  return { acquired: false, lockPath, ownerId };
}

function releaseServerLock(lockPath: string, ownerId: string): void {
  if (!existsSync(lockPath)) {
    return;
  }
  try {
    const raw: unknown = JSON.parse(readFileSync(lockPath, 'utf8'));
    const parsed = lockFileSchema.safeParse(raw);
    if (parsed.success && parsed.data.pid === process.pid && parsed.data.ownerId === ownerId) {
      unlinkSync(lockPath);
    }
  } catch {
    // Ignore if already removed or replaced
  }
}

function verifyRunningServerPid(
  port: number,
  expectedPid: number,
  timeoutMs: number,
): Promise<boolean> {
  return new Promise((resolveVerify) => {
    let settled = false;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = (result: boolean): void => {
      if (!settled) {
        settled = true;
        if (deadlineTimer !== undefined) {
          clearTimeout(deadlineTimer);
        }
        resolveVerify(result);
      }
    };

    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/api/internal/health',
        method: 'GET',
        headers: { connection: 'close' },
        agent: false,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > 16 * 1024) {
            req.destroy();
            finish(false);
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if ((res.statusCode ?? 0) < 200 || (res.statusCode ?? 0) >= 300) {
            finish(false);
            return;
          }
          try {
            const parsedJson: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            const validated = verifiedHealthSchema.safeParse(parsedJson);
            finish(validated.success && validated.data.pid === expectedPid);
          } catch {
            finish(false);
          }
        });
        res.on('error', () => finish(false));
      },
    );

    deadlineTimer = setTimeout(() => {
      req.destroy();
      finish(false);
    }, timeoutMs);

    req.on('timeout', () => {
      req.destroy();
      finish(false);
    });
    req.on('error', () => finish(false));
    req.end();
  });
}

async function pollUntilHealthy(
  roadmapDir: string,
  deadlineMs: number,
): Promise<DashboardHealthStatus> {
  while (Date.now() < deadlineMs) {
    const status = await getDashboardStatus(roadmapDir, 250);
    if (status.running) {
      return status;
    }
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) {
      break;
    }
    await sleep(Math.min(POLL_INTERVAL_MS, remaining));
  }
  return getDashboardStatus(roadmapDir, 250);
}

function spawnDetachedServeProcess(options: {
  cliEntryPath: string;
  repoDir: string;
  preferredPort?: number;
  idleMinutes?: number;
}): void {
  const args = [options.cliEntryPath, 'serve', '--dir', options.repoDir];
  if (options.preferredPort !== undefined) {
    args.push('--port', String(options.preferredPort));
  }
  if (options.idleMinutes !== undefined) {
    args.push('--idle-minutes', String(options.idleMinutes));
  }

  const child = spawn(process.execPath, args, {
    cwd: options.repoDir,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env },
  });

  child.on('error', () => {
    // Failure to spawn is reflected via health poll returning running: false
  });
  child.unref();
}

export async function ensureWebDaemonStarted(
  options: EnsureDaemonOptions,
): Promise<DashboardHealthStatus> {
  const repoDir = resolve(options.repoDir);
  const roadmapDir = options.roadmapDir ? resolve(options.roadmapDir) : join(repoDir, '.agent-roadmap');
  const waitTimeoutMs = Math.max(200, options.waitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS);

  const existing = await getDashboardStatus(roadmapDir, 250);
  if (existing.running) {
    return existing;
  }

  const cliEntryPath = options.cliEntryPath ? resolve(options.cliEntryPath) : resolveCliEntryPath();
  const deadlineMs = Date.now() + waitTimeoutMs;

  const lock = tryAcquireServerLock(roadmapDir);
  if (lock.acquired) {
    try {
      // Double-check after acquiring lock in case another process finished right before us
      const recheck = await getDashboardStatus(roadmapDir, 250);
      if (recheck.running) {
        return recheck;
      }
      spawnDetachedServeProcess({
        cliEntryPath,
        repoDir,
        preferredPort: options.preferredPort,
        idleMinutes: options.idleMinutes,
      });
      return await pollUntilHealthy(roadmapDir, deadlineMs);
    } finally {
      releaseServerLock(lock.lockPath, lock.ownerId);
    }
  }

  // Another concurrent process holds the startup lock; wait for health or reclaim if holder died/expired
  while (Date.now() < deadlineMs) {
    const status = await getDashboardStatus(roadmapDir, 250);
    if (status.running) {
      return status;
    }

    const retryLock = tryAcquireServerLock(roadmapDir);
    if (retryLock.acquired) {
      try {
        const recheck = await getDashboardStatus(roadmapDir, 250);
        if (recheck.running) {
          return recheck;
        }
        spawnDetachedServeProcess({
          cliEntryPath,
          repoDir,
          preferredPort: options.preferredPort,
          idleMinutes: options.idleMinutes,
        });
        return await pollUntilHealthy(roadmapDir, deadlineMs);
      } finally {
        releaseServerLock(retryLock.lockPath, retryLock.ownerId);
      }
    }

    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) {
      break;
    }
    await sleep(Math.min(POLL_INTERVAL_MS, remaining));
  }

  return getDashboardStatus(roadmapDir, 250);
}

export async function stopWebDaemon(
  roadmapDir: string,
  timeoutMs: number = 2000,
): Promise<boolean> {
  const statePath = join(roadmapDir, SERVER_STATE_FILENAME);
  const state = readServerState(roadmapDir);

  if (!state) {
    // Clean up stale/corrupt server.json if process is already dead
    if (existsSync(statePath)) {
      try {
        unlinkSync(statePath);
      } catch {
        // Ignore race if already removed
      }
    }
    return false;
  }

  // Verify the server on state.port genuinely belongs to state.pid (guards against OS PID reuse)
  const verified = await verifyRunningServerPid(state.port, state.pid, 1000);
  if (!verified) {
    return false;
  }

  try {
    process.kill(state.pid, 'SIGTERM');
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      String(error.code) === 'ESRCH'
    ) {
      return true;
    }
    return false;
  }

  const deadline = Date.now() + Math.max(100, timeoutMs);
  while (Date.now() < deadline && isProcessAlive(state.pid)) {
    await sleep(50);
  }

  if (!isProcessAlive(state.pid) && existsSync(statePath)) {
    try {
      unlinkSync(statePath);
    } catch {
      // Ignore cleanup race
    }
  }

  return true;
}

export function isAllowedLocalDashboardUrl(url: string): boolean {
  const match = LOCAL_HTTP_URL_REGEX.exec(url);
  if (!match?.[1]) {
    return false;
  }
  const port = Number(match[1]);
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

export function openBrowserSafely(url: string): boolean {
  if (!isAllowedLocalDashboardUrl(url)) {
    return false;
  }

  let command: string;
  let args: string[];

  if (process.platform === 'darwin') {
    command = 'open';
    args = [url];
  } else if (process.platform === 'win32') {
    // Pass empty string '' so libuv serializes "" cleanly as cmd.exe start's empty window title
    command = 'cmd.exe';
    args = ['/c', 'start', '', url];
  } else {
    command = 'xdg-open';
    args = [url];
  }

  try {
    const child = spawn(command, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on('error', () => {
      // Non-fatal if OS browser opener is unavailable (e.g. headless container)
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}
