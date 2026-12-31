import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { openStorage, runInTransaction } from '../db/index.js';
import { notifyWebServer } from '../mcp/daemon-bridge.js';
import { getCurrentGitBranch } from '../mcp/git.js';
import { REGISTERED_TOOL_NAMES, createNexusMcpServer } from '../mcp/server.js';
import { NexusToolRuntime, type McpToolTextResult } from '../mcp/tools.js';
import { startWebServer } from '../server/index.js';
import { CliConfigError, parseAgentsFlag, runClean, runInit } from './adapters.js';
import {
  ensureWebDaemonStarted,
  openBrowserSafely,
  resolveBundledPublicDir,
} from './daemon.js';

const STRICT_DIGITS_REGEX = /^\d+$/;
const portSchema = z.coerce.number().int().min(1).max(65535);
const idleMinutesSchema = z.coerce.number().int().min(1).max(1440);

export const MAX_CALL_STDIN_BYTES = 256 * 1024; // 256 KB
export const nexusToolNameSchema = z.enum(REGISTERED_TOOL_NAMES);
export type NexusToolName = z.infer<typeof nexusToolNameSchema>;

export interface ExecuteCallOptions {
  tool: string;
  jsonArg?: string;
  stdin?: boolean;
  dir?: string;
  cliEntryPath?: string;
}

export interface CliIo {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
}

const DEFAULT_IO: CliIo = {
  stdout: (line) => process.stdout.write(`${line}\n`),
  stderr: (line) => process.stderr.write(`${line}\n`),
};

export function parsePortOption(raw?: string): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!STRICT_DIGITS_REGEX.test(trimmed)) {
    throw new CliConfigError(`Invalid --port value "${raw}". Must be an integer between 1 and 65535.`);
  }
  const parsed = portSchema.safeParse(trimmed);
  if (!parsed.success) {
    throw new CliConfigError(`Invalid --port value "${raw}". Must be an integer between 1 and 65535.`);
  }
  return parsed.data;
}

export function parseIdleMinutesOption(raw?: string): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!STRICT_DIGITS_REGEX.test(trimmed)) {
    throw new CliConfigError(
      `Invalid --idle-minutes value "${raw}". Must be an integer between 1 and 1440.`,
    );
  }
  const parsed = idleMinutesSchema.safeParse(trimmed);
  if (!parsed.success) {
    throw new CliConfigError(
      `Invalid --idle-minutes value "${raw}". Must be an integer between 1 and 1440.`,
    );
  }
  return parsed.data;
}

export function executeInitCommand(
  options: {
    dir?: string;
    agents?: string;
    dryRun?: boolean;
  },
  io: CliIo = DEFAULT_IO,
): void {
  const repoDir = resolve(options.dir ?? process.cwd());
  const agents = parseAgentsFlag(options.agents);
  const result = runInit({
    repoDir,
    agents,
    dryRun: options.dryRun === true,
  });

  if (result.dryRun) {
    io.stdout(`[dry-run] Nexus Board init plan for ${repoDir} (agents: ${agents.join(', ')}):`);
    for (const act of result.actions) {
      io.stdout(`  - [${act.action}] ${act.targetPath}: ${act.detail}`);
    }
    io.stdout('[dry-run] No files were written.');
    return;
  }

  io.stdout(`Initialized Nexus Board in ${repoDir} (agents: ${agents.join(', ')}):`);
  for (const act of result.actions) {
    io.stdout(`  ✓ ${act.targetPath} — ${act.detail}`);
  }
  io.stdout(
    'Next: run `npx nexus-board start --ide` for Split-View. AI agents can immediately use `npx nexus-board call <tool>` (zero restart) or reload IDE for native MCP.',
  );
}

export async function executeStartCommand(
  options: {
    dir?: string;
    port?: string;
    ide?: boolean;
    open?: boolean;
    cliEntryPath?: string;
  },
  io: CliIo = DEFAULT_IO,
): Promise<string> {
  const repoDir = resolve(options.dir ?? process.cwd());
  const preferredPort = parsePortOption(options.port);
  const status = await ensureWebDaemonStarted({
    repoDir,
    preferredPort,
    cliEntryPath: options.cliEntryPath,
  });

  if (!status.running || !status.url) {
    throw new Error('Failed to start Nexus Board Web Server on 127.0.0.1.');
  }

  if (preferredPort !== undefined) {
    const activePort = Number(new URL(status.url).port);
    if (activePort !== preferredPort) {
      io.stdout(
        `Note: Reusing active Nexus Board server on port ${activePort} (requested --port ${preferredPort}).`,
      );
    }
  }

  if (options.ide) {
    io.stdout(`Nexus Board Dashboard ready (100% local): ${status.url}`);
    io.stdout(
      `IDE Split-View: Open Command Palette -> "Simple Browser: Show" -> paste ${status.url}`,
    );
    return status.url;
  }

  const shouldOpen = options.open !== false;
  if (shouldOpen) {
    const opened = openBrowserSafely(status.url);
    io.stdout(
      opened
        ? `Opened Nexus Board Dashboard: ${status.url}`
        : `Nexus Board Dashboard ready: ${status.url}`,
    );
  } else {
    io.stdout(`Nexus Board Dashboard ready: ${status.url}`);
  }
  return status.url;
}

export async function executeCleanCommand(
  options: { dir?: string },
  io: CliIo = DEFAULT_IO,
): Promise<void> {
  const repoDir = resolve(options.dir ?? process.cwd());
  const result = await runClean(repoDir);

  if (result.alreadyClean) {
    io.stdout(`Nexus Board is already clean in ${repoDir}.`);
    return;
  }

  if (result.stoppedDaemon) {
    io.stdout('  ✓ Stopped running local Web Server daemon');
  }
  for (const restored of result.restoredPaths) {
    io.stdout(`  ✓ Restored ${restored} (preserved other user settings)`);
  }
  for (const removed of result.removedPaths) {
    io.stdout(`  ✓ Removed ${removed}`);
  }
  io.stdout('Nexus Board cleanly uninstalled.');
}

export async function executeMcpCommand(options: {
  dir?: string;
  cliEntryPath?: string;
}): Promise<void> {
  const repoDir = resolve(options.dir ?? process.cwd());
  const server = createNexusMcpServer({
    repoDir,
    ensureWebServerStarted: async (roadmapDir) => {
      await ensureWebDaemonStarted({
        repoDir,
        roadmapDir,
        cliEntryPath: options.cliEntryPath,
      });
    },
  });

  // Never log to stdout — stdio MCP transport owns stdout exclusively
  await server.startStdio();
}

export function parseCallJsonPayload(raw?: string): Record<string, unknown> {
  if (raw === undefined || raw.trim().length === 0) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new CliConfigError(`Invalid JSON payload for \`nexus-board call\`: ${detail}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new CliConfigError('JSON payload for `nexus-board call` must be a JSON object.');
  }
  return parsed as Record<string, unknown>;
}

async function readBoundedStdin(maxBytes: number = MAX_CALL_STDIN_BYTES): Promise<string> {
  if (process.stdin.readableEnded) {
    return '';
  }

  return new Promise((resolvePromise, rejectPromise) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const cleanup = (): void => {
      process.stdin.off('data', onData);
      process.stdin.off('end', onEnd);
      process.stdin.off('close', onClose);
      process.stdin.off('error', onError);
    };

    const fail = (err: Error): void => {
      if (!settled) {
        settled = true;
        cleanup();
        process.stdin.pause();
        if (typeof process.stdin.unref === 'function') {
          process.stdin.unref();
        }
        rejectPromise(err);
      }
    };

    const onData = (chunk: Buffer | string): void => {
      if (settled) {
        return;
      }
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        fail(
          new CliConfigError(
            `Stdin payload exceeds ${maxBytes} bytes limit for \`nexus-board call\`.`,
          ),
        );
        return;
      }
      chunks.push(buf);
    };

    const onEnd = (): void => {
      if (!settled) {
        settled = true;
        cleanup();
        resolvePromise(Buffer.concat(chunks).toString('utf8'));
      }
    };

    const onClose = (): void => {
      if (!settled) {
        settled = true;
        cleanup();
        resolvePromise(Buffer.concat(chunks).toString('utf8'));
      }
    };

    const onError = (err: Error): void => {
      fail(err);
    };

    process.stdin.on('data', onData);
    process.stdin.on('end', onEnd);
    process.stdin.on('close', onClose);
    process.stdin.on('error', onError);
    process.stdin.resume();
  });
}

async function dispatchRuntimeTool(
  runtime: NexusToolRuntime,
  toolName: NexusToolName,
  payload: Record<string, unknown>,
): Promise<McpToolTextResult> {
  switch (toolName) {
    case 'roadmap_get':
      return runtime.handleRoadmapGet(payload);
    case 'roadmap_upsert':
      return runtime.handleRoadmapUpsert(payload);
    case 'task_update':
      return runtime.handleTaskUpdate(payload);
    case 'request_milestone_approval':
      return runtime.handleRequestMilestoneApproval(payload);
    case 'architecture_update':
      return runtime.handleArchitectureUpdate(payload);
  }
}

export async function executeCallCommand(
  options: ExecuteCallOptions,
  io: CliIo = DEFAULT_IO,
): Promise<boolean> {
  const parsedTool = nexusToolNameSchema.safeParse(options.tool);
  if (!parsedTool.success) {
    throw new CliConfigError(
      `Unknown tool "${options.tool}". Allowed tools: ${REGISTERED_TOOL_NAMES.join(', ')}`,
    );
  }

  if (options.stdin === true && options.jsonArg !== undefined) {
    throw new CliConfigError('Pass either inline [json] or --stdin to `nexus-board call`, not both.');
  }

  const rawJson = options.stdin === true ? await readBoundedStdin() : options.jsonArg;
  const payload = parseCallJsonPayload(rawJson);
  const repoDir = resolve(options.dir ?? process.cwd());

  const runtime = new NexusToolRuntime({
    repoDir,
    ensureWebServerStarted: async (roadmapDir) => {
      await ensureWebDaemonStarted({
        repoDir,
        roadmapDir,
        cliEntryPath: options.cliEntryPath,
      });
    },
  });

  try {
    const result = await dispatchRuntimeTool(runtime, parsedTool.data, payload);
    const outputText = result.content.map((item) => item.text).join('\n');
    if (result.isError) {
      io.stderr(outputText);
      process.exitCode = 1;
      return false;
    }
    io.stdout(outputText);
    return true;
  } finally {
    runtime.close();
  }
}

export async function executeServeCommand(options: {
  dir?: string;
  port?: string;
  idleMinutes?: string;
}): Promise<void> {
  const repoDir = resolve(options.dir ?? process.cwd());
  const preferredPort = parsePortOption(options.port);
  const idleMinutes = parseIdleMinutesOption(options.idleMinutes);
  const publicDir = resolveBundledPublicDir();

  const handle = await startWebServer({
    repoDir,
    publicDir,
    preferredPort,
    idleShutdownMs: idleMinutes !== undefined ? idleMinutes * 60 * 1000 : undefined,
    onAutoShutdown: () => {
      process.exit(0);
    },
  });

  const shutdown = (): void => {
    void handle
      .close()
      .catch(() => undefined)
      .finally(() => {
        process.exit(0);
      });
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

export interface HookStopResult {
  updatedCount: number;
  notified: boolean;
}

export async function runHookStop(options: {
  repoDir: string;
  agentId?: string;
}): Promise<HookStopResult> {
  const repoDir = resolve(options.repoDir);
  const roadmapDir = join(repoDir, '.agent-roadmap');
  const dbPath = join(roadmapDir, 'state.db');

  // Invisible fast-path: exit without creating .agent-roadmap if uninitialized
  if (!existsSync(dbPath)) {
    return { updatedCount: 0, notified: false };
  }

  const now = new Date().toISOString();
  let updatedCount = 0;

  const storage = openStorage(roadmapDir, {
    getCurrentGitBranch: () => getCurrentGitBranch(repoDir),
  });
  try {
    updatedCount = runInTransaction(storage.db, () => {
      if (options.agentId && options.agentId.trim().length > 0) {
        const res = storage.db
          .prepare(
            "UPDATE agents SET status = 'idle', last_seen_at = ? WHERE id = ? AND status = 'working'",
          )
          .run(now, options.agentId.trim());
        return Number(res.changes);
      }

      // First prefer agents explicitly identified as Claude
      const claudeRes = storage.db
        .prepare(
          "UPDATE agents SET status = 'idle', last_seen_at = ? WHERE status = 'working' AND (LOWER(id) LIKE '%claude%' OR LOWER(name) LIKE '%claude%')",
        )
        .run(now);
      if (Number(claudeRes.changes) > 0) {
        return Number(claudeRes.changes);
      }

      // Fallback: if exactly one working agent is active (e.g. default agent ID), mark it idle
      const countRow = storage.db
        .prepare("SELECT COUNT(*) AS cnt FROM agents WHERE status = 'working'")
        .get() as { cnt?: number } | undefined;
      if (countRow?.cnt === 1) {
        const singleRes = storage.db
          .prepare("UPDATE agents SET status = 'idle', last_seen_at = ? WHERE status = 'working'")
          .run(now);
        return Number(singleRes.changes);
      }

      return 0;
    });
  } finally {
    storage.close();
  }

  let notified = false;
  if (updatedCount > 0) {
    try {
      notified = await notifyWebServer(roadmapDir, {
        type: 'task_updated',
        timestamp: now,
      });
    } catch {
      notified = false;
    }
  }

  return { updatedCount, notified };
}
