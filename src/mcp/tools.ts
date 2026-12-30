import { join } from 'node:path';
import { z } from 'zod';
import {
  EntityNotFoundError,
  StorageIntegrityError,
  StorageValidationError,
  nonEmptyStringSchema,
  openStorage,
  parseOrThrow,
  saveArchitectureInputSchema,
  taskStatusSchema,
  upsertPhaseInputSchema,
  upsertRoadmapInputSchema,
  type StorageInstance,
} from '../db/index.js';
import {
  getDashboardStatus,
  notifyWebServer,
  type NotifyEventType,
} from './daemon-bridge.js';
import {
  appendUserUpdates,
  formatApprovalDecision,
  formatArchitectureResult,
  formatCompactRoadmap,
  formatTaskDetail,
  formatTaskUpdateResult,
  formatUpsertResult,
} from './formatter.js';
import {
  captureGitBaseline,
  computeGitDiffSummary,
  getCurrentGitBranch,
  serializeGitBaseline,
} from './git.js';

export interface McpToolTextResult {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export interface McpServerOptions {
  repoDir: string;
  roadmapDir?: string;
  approvalPollIntervalMs?: number;
  ensureWebServerStarted?: (roadmapDir: string) => Promise<void> | void;
}

export const roadmapGetToolShape = {
  taskId: nonEmptyStringSchema.optional(),
};

export const roadmapUpsertToolShape = {
  projectName: nonEmptyStringSchema.optional(),
  phases: z.array(upsertPhaseInputSchema).min(1),
  agentId: nonEmptyStringSchema.optional(),
  agentName: nonEmptyStringSchema.optional(),
  agentRole: z.string().trim().min(1).nullable().optional(),
};

export const taskUpdateToolShape = {
  taskId: nonEmptyStringSchema,
  status: taskStatusSchema.optional(),
  title: nonEmptyStringSchema.optional(),
  description: z.string().nullable().optional(),
  archNodeId: z.string().trim().min(1).nullable().optional(),
  note: z.string().trim().min(1).nullable().optional(),
  agentId: nonEmptyStringSchema.optional(),
  agentName: nonEmptyStringSchema.optional(),
  agentRole: z.string().trim().min(1).nullable().optional(),
};

export const requestMilestoneApprovalToolShape = {
  taskId: nonEmptyStringSchema,
  summary: nonEmptyStringSchema,
  detailOrDiff: z.string().nullable().optional(),
  mermaidCode: nonEmptyStringSchema.optional(),
  archTitle: nonEmptyStringSchema.optional(),
  agentId: nonEmptyStringSchema.optional(),
  agentName: nonEmptyStringSchema.optional(),
  agentRole: z.string().trim().min(1).nullable().optional(),
};

export const architectureUpdateToolShape = {
  title: nonEmptyStringSchema,
  mermaidCode: nonEmptyStringSchema,
  changeSummary: z.string().trim().min(1).nullable().optional(),
  agentId: nonEmptyStringSchema.optional(),
  agentName: nonEmptyStringSchema.optional(),
  agentRole: z.string().trim().min(1).nullable().optional(),
};

export const roadmapGetToolSchema = z.object(roadmapGetToolShape);
export const roadmapUpsertToolSchema = upsertRoadmapInputSchema;
export const taskUpdateToolSchema = z.object(taskUpdateToolShape);
export const requestMilestoneApprovalToolSchema = z.object(requestMilestoneApprovalToolShape);
export const architectureUpdateToolSchema = saveArchitectureInputSchema;

export type RoadmapGetToolInput = z.input<typeof roadmapGetToolSchema>;
export type RoadmapUpsertToolInput = z.input<typeof roadmapUpsertToolSchema>;
export type TaskUpdateToolInput = z.input<typeof taskUpdateToolSchema>;
export type RequestMilestoneApprovalToolInput = z.input<
  typeof requestMilestoneApprovalToolSchema
>;
export type ArchitectureUpdateToolInput = z.input<typeof architectureUpdateToolSchema>;

const DEFAULT_POLL_INTERVAL_MS = 500;
const MIN_POLL_INTERVAL_MS = 10;

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function toErrorResult(error: unknown): McpToolTextResult {
  if (
    error instanceof StorageValidationError ||
    error instanceof EntityNotFoundError ||
    error instanceof StorageIntegrityError
  ) {
    return {
      isError: true,
      content: [{ type: 'text', text: `[${error.name}] ${error.message}` }],
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [{ type: 'text', text: `[InternalError] ${message}` }],
  };
}

export class NexusToolRuntime {
  private readonly repoDir: string;
  private readonly roadmapDir: string;
  private readonly pollIntervalMs: number;
  private readonly ensureWebServerStarted?: (roadmapDir: string) => Promise<void> | void;
  private readonly shutdownController = new AbortController();
  private storage: StorageInstance | null = null;
  private webStartPromise: Promise<void> | null = null;
  private closed = false;

  public constructor(options: McpServerOptions) {
    this.repoDir = options.repoDir;
    this.roadmapDir = options.roadmapDir ?? join(options.repoDir, '.agent-roadmap');
    this.pollIntervalMs = Math.max(
      MIN_POLL_INTERVAL_MS,
      options.approvalPollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
    );
    this.ensureWebServerStarted = options.ensureWebServerStarted;
  }

  public isStorageOpen(): boolean {
    return this.storage !== null;
  }

  public close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.shutdownController.abort();
    if (this.storage !== null) {
      this.storage.close();
      this.storage = null;
    }
  }

  private async ensureReady(): Promise<StorageInstance> {
    if (this.closed) {
      throw new StorageIntegrityError('MCP runtime has been closed');
    }

    if (this.storage === null) {
      this.storage = openStorage(this.roadmapDir, {
        getCurrentGitBranch: () => getCurrentGitBranch(this.repoDir),
      });
    }

    if (this.ensureWebServerStarted) {
      if (this.webStartPromise === null) {
        this.webStartPromise = Promise.resolve()
          .then(() => this.ensureWebServerStarted?.(this.roadmapDir))
          .catch(() => {
            // Non-fatal: MCP server must continue operating offline even if Web Server fails to spawn
          });
      }
      await this.webStartPromise;
    }

    if (this.closed || this.storage === null) {
      throw new StorageIntegrityError('MCP runtime closed during initialization');
    }

    return this.storage;
  }

  private async fireNotify(
    type: NotifyEventType,
    extra: { taskId?: string; approvalId?: string } = {},
  ): Promise<void> {
    await notifyWebServer(this.roadmapDir, {
      type,
      ...extra,
      timestamp: new Date().toISOString(),
    });
  }

  private finalizeText(storage: StorageInstance, baseText: string): McpToolTextResult {
    const userEvents = storage.repo.consumePendingUserEvents();
    return {
      content: [{ type: 'text', text: appendUserUpdates(baseText, userEvents) }],
    };
  }

  public async handleRoadmapGet(rawInput: unknown): Promise<McpToolTextResult> {
    try {
      const input = parseOrThrow(roadmapGetToolSchema, rawInput ?? {}, 'roadmap_get');
      const storage = await this.ensureReady();

      if (input.taskId !== undefined) {
        const detail = storage.repo.getTaskDetail(input.taskId);
        return this.finalizeText(storage, formatTaskDetail(detail));
      }

      const compact = storage.repo.getCompactRoadmap();
      const health = await getDashboardStatus(this.roadmapDir);
      return this.finalizeText(storage, formatCompactRoadmap(compact, health.url));
    } catch (error) {
      return toErrorResult(error);
    }
  }

  public async handleRoadmapUpsert(rawInput: unknown): Promise<McpToolTextResult> {
    try {
      const input = parseOrThrow(roadmapUpsertToolSchema, rawInput, 'roadmap_upsert');
      const storage = await this.ensureReady();
      const result = storage.repo.upsertRoadmap(input);

      await this.fireNotify('roadmap_updated');
      return this.finalizeText(storage, formatUpsertResult(result));
    } catch (error) {
      return toErrorResult(error);
    }
  }

  public async handleTaskUpdate(rawInput: unknown): Promise<McpToolTextResult> {
    try {
      const input = parseOrThrow(taskUpdateToolSchema, rawInput, 'task_update');
      const storage = await this.ensureReady();

      const existingDetail = storage.repo.getTaskDetail(input.taskId);
      let gitBaseline: string | null | undefined;
      let gitSummary: string | null | undefined;

      if (input.status === 'in_progress' && existingDetail.task.gitBaseline === null) {
        gitBaseline = serializeGitBaseline(captureGitBaseline(this.repoDir));
      }

      if (input.status === 'done') {
        gitSummary = computeGitDiffSummary(
          this.repoDir,
          existingDetail.task.gitBaseline,
          this.roadmapDir,
        );
      }

      const updated = storage.repo.updateTask({
        ...input,
        ...(gitBaseline !== undefined ? { gitBaseline } : {}),
        ...(gitSummary !== undefined ? { gitSummary } : {}),
      });

      const settings = storage.repo.getSettings();
      await this.fireNotify('task_updated', { taskId: updated.id });
      return this.finalizeText(
        storage,
        formatTaskUpdateResult(updated, settings.maxRetryWarning),
      );
    } catch (error) {
      return toErrorResult(error);
    }
  }

  public async handleRequestMilestoneApproval(
    rawInput: unknown,
  ): Promise<McpToolTextResult> {
    try {
      const input = parseOrThrow(
        requestMilestoneApprovalToolSchema,
        rawInput,
        'request_milestone_approval',
      );
      const storage = await this.ensureReady();

      // Validate task existence BEFORE mutating architecture_versions to prevent orphaned records
      storage.repo.getTaskDetail(input.taskId);

      let architectureVersionId: number | null = null;
      let archWarnings: string[] = [];

      if (input.mermaidCode !== undefined) {
        const archResult = storage.repo.saveArchitecture({
          title: input.archTitle ?? `Milestone Review: ${input.summary}`,
          mermaidCode: input.mermaidCode,
          changeSummary: input.summary,
          agentId: input.agentId,
          agentName: input.agentName,
          agentRole: input.agentRole,
        });
        architectureVersionId = archResult.version.id;
        archWarnings = archResult.warnings;
      }

      const created = storage.repo.createApproval({
        taskId: input.taskId,
        summary: input.summary,
        detailOrDiff: input.detailOrDiff ?? null,
        architectureVersionId,
        agentId: input.agentId,
        agentName: input.agentName,
        agentRole: input.agentRole,
      });

      await this.fireNotify('approval_requested', {
        taskId: created.taskId,
        approvalId: created.id,
      });

      const health = await getDashboardStatus(this.roadmapDir);
      let finalApproval = created;

      // Smart Hybrid Wait: ONLY poll if user actively has a Dashboard tab open
      if (health.running && health.activeSseClients > 0 && !this.closed) {
        const settings = storage.repo.getSettings();
        const deadline = Date.now() + settings.approvalWaitSec * 1000;

        while (!this.shutdownController.signal.aborted) {
          const latest = storage.repo.getApproval(created.id);
          if (latest && latest.status !== 'pending') {
            finalApproval = latest;
            break;
          }
          const remaining = deadline - Date.now();
          if (remaining <= 0) {
            break;
          }
          await sleepAbortable(
            Math.min(this.pollIntervalMs, remaining),
            this.shutdownController.signal,
          );
        }

        // One final check after waking from the last sleep so decisions in the final window are never missed
        if (!this.shutdownController.signal.aborted && finalApproval.status === 'pending') {
          const lastCheck = storage.repo.getApproval(created.id);
          if (lastCheck && lastCheck.status !== 'pending') {
            finalApproval = lastCheck;
          }
        }
      }

      if (this.closed || this.storage === null) {
        return {
          content: [
            {
              type: 'text',
              text: formatApprovalDecision(finalApproval, health.url, archWarnings),
            },
          ],
        };
      }

      return this.finalizeText(
        storage,
        formatApprovalDecision(finalApproval, health.url, archWarnings),
      );
    } catch (error) {
      return toErrorResult(error);
    }
  }

  public async handleArchitectureUpdate(rawInput: unknown): Promise<McpToolTextResult> {
    try {
      const input = parseOrThrow(
        architectureUpdateToolSchema,
        rawInput,
        'architecture_update',
      );
      const storage = await this.ensureReady();
      const result = storage.repo.saveArchitecture(input);

      await this.fireNotify('architecture_updated');
      return this.finalizeText(storage, formatArchitectureResult(result));
    } catch (error) {
      return toErrorResult(error);
    }
  }
}
