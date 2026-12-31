import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  NexusToolRuntime,
  architectureUpdateToolShape,
  requestMilestoneApprovalToolShape,
  roadmapGetToolShape,
  roadmapUpsertToolShape,
  taskUpdateToolShape,
  type McpServerOptions,
} from './tools.js';

const packageVersionSchema = z.object({
  name: z.literal('nexus-board'),
  version: z.string().trim().min(1),
});

export function resolvePackageVersion(): string {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(currentDir, '../package.json'),
    resolve(currentDir, '../../package.json'),
  ];
  for (const candidate of candidates) {
    if (!existsSync(candidate)) {
      continue;
    }
    try {
      const parsedJson: unknown = JSON.parse(readFileSync(candidate, 'utf8'));
      const validated = packageVersionSchema.safeParse(parsedJson);
      if (validated.success) {
        return validated.data.version;
      }
    } catch {
      // Try next candidate
    }
  }
  return '0.0.0';
}

export const MCP_SERVER_NAME = 'nexus-board';
export const MCP_SERVER_VERSION = resolvePackageVersion();

export const REGISTERED_TOOL_NAMES = [
  'roadmap_get',
  'roadmap_upsert',
  'task_update',
  'request_milestone_approval',
  'architecture_update',
] as const;

export interface NexusMcpServerHandle {
  readonly mcpServer: McpServer;
  readonly runtime: NexusToolRuntime;
  readonly toolNames: readonly string[];
  startStdio(): Promise<void>;
  close(): Promise<void>;
}

export function createNexusMcpServer(options: McpServerOptions): NexusMcpServerHandle {
  const runtime = new NexusToolRuntime(options);

  const mcpServer = new McpServer({
    name: MCP_SERVER_NAME,
    version: MCP_SERVER_VERSION,
  });

  mcpServer.registerTool(
    'roadmap_get',
    {
      title: 'Get Compact Roadmap or Task Detail',
      description:
        'Read compact Token-Diet roadmap status, active/next tasks, dashboard URL, and pending approvals. Pass taskId to inspect full logs, git summary, and approval details for one task.',
      inputSchema: roadmapGetToolShape,
    },
    async (args) => runtime.handleRoadmapGet(args),
  );

  mcpServer.registerTool(
    'roadmap_upsert',
    {
      title: 'Upsert Roadmap Phases & Tasks',
      description:
        'Initialize or update phases and tasks by ID without overwriting existing progress or user-created tasks on the Dashboard. Attach optional archNodeId to link tasks to the Live Architecture Radar.',
      inputSchema: roadmapUpsertToolShape,
    },
    async (args) => runtime.handleRoadmapUpsert(args),
  );

  mcpServer.registerTool(
    'task_update',
    {
      title: 'Update Task Status & Progress',
      description:
        'Update a task status/note/archNodeId. Automatically tracks agent heartbeat, retry count, baseline git snapshot (on in_progress), and scoped git diff summary (on done).',
      inputSchema: taskUpdateToolShape,
    },
    async (args) => runtime.handleTaskUpdate(args),
  );

  mcpServer.registerTool(
    'request_milestone_approval',
    {
      title: 'Request Milestone / Design Gate Approval',
      description:
        'Request human review on the Dashboard for major plans, architecture changes (optional mermaidCode), or phase sign-off. Uses Smart Hybrid Wait (waits up to 45s only when a Dashboard tab is open, else returns pending immediately).',
      inputSchema: requestMilestoneApprovalToolShape,
    },
    async (args) => runtime.handleRequestMilestoneApproval(args),
  );

  mcpServer.registerTool(
    'architecture_update',
    {
      title: 'Update Living Architecture Diagram',
      description:
        'Save a new Mermaid.js system architecture version (recommended <= 12 high-level nodes preserving active archNodeId links) and update ARCHITECTURE.md.',
      inputSchema: architectureUpdateToolShape,
    },
    async (args) => runtime.handleArchitectureUpdate(args),
  );

  let closed = false;
  let cleanupListeners: (() => void) | null = null;

  const close = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    cleanupListeners?.();
    cleanupListeners = null;
    try {
      await mcpServer.close();
    } finally {
      runtime.close();
    }
  };

  const startStdio = async (): Promise<void> => {
    const transport = new StdioServerTransport();

    const onShutdown = (): void => {
      void close()
        .catch(() => undefined)
        .finally(() => {
          process.exitCode = 0;
        });
    };

    const detach = (): void => {
      process.off('SIGINT', onShutdown);
      process.off('SIGTERM', onShutdown);
      process.stdin.off('end', onShutdown);
      process.stdin.off('close', onShutdown);
    };

    cleanupListeners = detach;
    process.once('SIGINT', onShutdown);
    process.once('SIGTERM', onShutdown);
    process.stdin.once('end', onShutdown);
    process.stdin.once('close', onShutdown);

    try {
      await mcpServer.connect(transport);
    } catch (error) {
      detach();
      cleanupListeners = null;
      throw error;
    }
  };

  return {
    mcpServer,
    runtime,
    toolNames: REGISTERED_TOOL_NAMES,
    startStdio,
    close,
  };
}
