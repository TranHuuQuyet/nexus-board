import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { runInTransaction, runReadTransaction } from './database.js';
import {
  DEFAULT_PROJECT_SETTINGS,
  EntityNotFoundError,
  StorageIntegrityError,
  StorageValidationError,
  agentStatusSchema,
  approvalStatusSchema,
  actorSourceSchema,
  createApprovalInputSchema,
  createTaskInputSchema,
  nonEmptyStringSchema,
  parseOrThrow,
  projectSettingsSchema,
  recordUserEventInputSchema,
  resolveApprovalInputSchema,
  reviewAnnotationSchema,
  saveArchitectureInputSchema,
  taskStatusSchema,
  updateSettingsInputSchema,
  updateTaskInputSchema,
  upsertRoadmapInputSchema,
  userEventTypeSchema,
  type AgentModel,
  type ApprovalModel,
  type ArchitectureVersionModel,
  type CompactApprovalSummary,
  type CompactPhaseSummary,
  type CompactRoadmapView,
  type CompactTaskSummary,
  type CreateApprovalInput,
  type CreateTaskInput,
  type FullDashboardState,
  type PhaseModel,
  type ProjectSettings,
  type RecordUserEventInput,
  type ResolveApprovalInput,
  type ReviewAnnotation,
  type SaveArchitectureInput,
  type SaveArchitectureResult,
  type TaskDetailView,
  type TaskLogModel,
  type TaskModel,
  type TaskStatus,
  type UpdateSettingsInput,
  type UpdateTaskInput,
  type UpsertRoadmapInput,
  type UpsertRoadmapResult,
  type UserEventModel,
} from './schema.js';
import { z } from 'zod';

type SqlRow = Record<string, SQLOutputValue>;

export interface RepositoryHooks {
  beforeOperation?: () => void;
  afterMutation?: () => void;
}

export interface AtomicUserEventSpec {
  eventType: z.infer<typeof userEventTypeSchema>;
  summary: string;
}

export type AtomicUserEventInput =
  | AtomicUserEventSpec
  | ((task: TaskModel) => AtomicUserEventSpec);

export interface CreateApprovalWithArchitectureInput extends CreateApprovalInput {
  mermaidCode?: string;
  archTitle?: string;
}

export interface CreateApprovalWithArchitectureResult {
  approval: ApprovalModel;
  architectureVersion: ArchitectureVersionModel | null;
  architectureWarnings: string[];
}

const MERMAID_KEYWORDS = new Set([
  'graph',
  'flowchart',
  'subgraph',
  'end',
  'classDef',
  'class',
  'style',
  'linkStyle',
  'click',
  'direction',
  'TD',
  'TB',
  'BT',
  'RL',
  'LR',
  'accTitle',
  'accDescr',
]);

const MAX_RECOMMENDED_ARCH_NODES = 12;

export function extractMermaidNodeIds(mermaidCode: string): string[] {
  const nodeIds = new Set<string>();
  const lines = mermaidCode.split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim().replace(/;+\s*$/, '');
    if (
      trimmed.length === 0 ||
      trimmed.startsWith('%%') ||
      /^(graph|flowchart|subgraph|end|classDef|class|style|linkStyle|click|direction)\b/i.test(trimmed)
    ) {
      continue;
    }

    // Mask quoted label contents first so characters like '&', '-->', or ';' inside quotes never split nodes
    const maskedQuotes = trimmed.replace(/"(?:\\.|[^"\\])*"/g, '""');

    // Normalize inline edge labels (including hyphenated text and dotted/thick labeled arrows)
    const cleaned = maskedQuotes
      .replace(/\|[^|]*\|/g, ' ')
      .replace(/-\.\s+.*?\s+\.->/g, ' --> ')
      .replace(/--\s+.*?\s+--+>/g, ' --> ')
      .replace(/==\s+.*?\s+==+>/g, ' ==> ');

    // Split by Mermaid link operators (longest operators first: ---+>, ===+>, -.->, etc.)
    const segments = cleaned.split(
      /\s*(?:<--+>|<==+>|<-\.->|<->|--+>|==+>|-\.+->|--+o|--+x|o--+o|x--+x|---+|===+|-\.-|~~~|&)\s*/,
    );
    for (const segment of segments) {
      const candidate = segment.trim().replace(/;+\s*$/, '');
      if (candidate.length === 0) {
        continue;
      }
      const match =
        /^([A-Za-z_][A-Za-z0-9_-]*)(?:\s*(?:\[\[|\[\(|\[\/|\[\\|\(\(|\(\[|\{\{|\{\[|\[|\(|\{|>|:::)|$)/.exec(
          candidate,
        );
      if (match?.[1] && !MERMAID_KEYWORDS.has(match[1])) {
        nodeIds.add(match[1]);
      }
    }
  }

  return Array.from(nodeIds);
}

function asString(value: SQLOutputValue | undefined, field: string): string {
  if (typeof value !== 'string') {
    throw new StorageIntegrityError(`Expected string for column "${field}", got ${typeof value}`);
  }
  return value;
}

function asNullableString(value: SQLOutputValue | undefined, field: string): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new StorageIntegrityError(`Expected nullable string for column "${field}", got ${typeof value}`);
  }
  return value;
}

function asNumber(value: SQLOutputValue | undefined, field: string): number {
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'bigint') {
    return Number(value);
  }
  throw new StorageIntegrityError(`Expected number for column "${field}", got ${typeof value}`);
}

function asNullableNumber(value: SQLOutputValue | undefined, field: string): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  return asNumber(value, field);
}

function parseAnnotationsJson(raw: string | null): ReviewAnnotation[] {
  if (!raw) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new StorageIntegrityError(
      `Corrupt annotations JSON in approvals table: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }
  return parseOrThrow(z.array(reviewAnnotationSchema), parsed, 'approvals.annotations');
}

function mapPhaseRow(row: SqlRow): PhaseModel {
  return {
    id: asString(row.id, 'phases.id'),
    title: asString(row.title, 'phases.title'),
    sortOrder: asNumber(row.sort_order, 'phases.sort_order'),
    createdAt: asString(row.created_at, 'phases.created_at'),
  };
}

function mapTaskRow(row: SqlRow): TaskModel {
  return {
    id: asString(row.id, 'tasks.id'),
    phaseId: asString(row.phase_id, 'tasks.phase_id'),
    title: asString(row.title, 'tasks.title'),
    description: asNullableString(row.description, 'tasks.description'),
    status: parseOrThrow(taskStatusSchema, row.status, 'tasks.status'),
    sortOrder: asNumber(row.sort_order, 'tasks.sort_order'),
    archNodeId: asNullableString(row.arch_node_id, 'tasks.arch_node_id'),
    createdBy: parseOrThrow(actorSourceSchema, row.created_by, 'tasks.created_by'),
    assigneeAgentId: asNullableString(row.assignee_agent_id, 'tasks.assignee_agent_id'),
    retryCount: asNumber(row.retry_count, 'tasks.retry_count'),
    gitBaseline: asNullableString(row.git_baseline, 'tasks.git_baseline'),
    gitSummary: asNullableString(row.git_summary, 'tasks.git_summary'),
    startedAt: asNullableString(row.started_at, 'tasks.started_at'),
    completedAt: asNullableString(row.completed_at, 'tasks.completed_at'),
    updatedAt: asString(row.updated_at, 'tasks.updated_at'),
  };
}

function mapTaskLogRow(row: SqlRow): TaskLogModel {
  return {
    id: asNumber(row.id, 'task_logs.id'),
    taskId: asString(row.task_id, 'task_logs.task_id'),
    actor: asString(row.actor, 'task_logs.actor'),
    status: parseOrThrow(taskStatusSchema, row.status, 'task_logs.status'),
    note: asNullableString(row.note, 'task_logs.note'),
    createdAt: asString(row.created_at, 'task_logs.created_at'),
  };
}

function mapAgentRow(row: SqlRow): AgentModel {
  return {
    id: asString(row.id, 'agents.id'),
    name: asString(row.name, 'agents.name'),
    role: asNullableString(row.role, 'agents.role'),
    status: parseOrThrow(agentStatusSchema, row.status, 'agents.status'),
    currentTaskId: asNullableString(row.current_task_id, 'agents.current_task_id'),
    lastSeenAt: asString(row.last_seen_at, 'agents.last_seen_at'),
  };
}

function mapApprovalRow(row: SqlRow): ApprovalModel {
  return {
    id: asString(row.id, 'approvals.id'),
    taskId: asString(row.task_id, 'approvals.task_id'),
    summary: asString(row.summary, 'approvals.summary'),
    detailOrDiff: asNullableString(row.detail_or_diff, 'approvals.detail_or_diff'),
    architectureVersionId: asNullableNumber(
      row.architecture_version_id,
      'approvals.architecture_version_id',
    ),
    status: parseOrThrow(approvalStatusSchema, row.status, 'approvals.status'),
    feedback: asNullableString(row.feedback, 'approvals.feedback'),
    annotations: parseAnnotationsJson(asNullableString(row.annotations, 'approvals.annotations')),
    createdAt: asString(row.created_at, 'approvals.created_at'),
    resolvedAt: asNullableString(row.resolved_at, 'approvals.resolved_at'),
  };
}

function mapArchitectureRow(row: SqlRow): ArchitectureVersionModel {
  return {
    id: asNumber(row.id, 'architecture_versions.id'),
    title: asString(row.title, 'architecture_versions.title'),
    mermaidCode: asString(row.mermaid_code, 'architecture_versions.mermaid_code'),
    changeSummary: asNullableString(row.change_summary, 'architecture_versions.change_summary'),
    createdAt: asString(row.created_at, 'architecture_versions.created_at'),
  };
}

function mapUserEventRow(row: SqlRow): UserEventModel {
  return {
    id: asNumber(row.id, 'user_events.id'),
    eventType: parseOrThrow(userEventTypeSchema, row.event_type, 'user_events.event_type'),
    taskId: asNullableString(row.task_id, 'user_events.task_id'),
    summary: asString(row.summary, 'user_events.summary'),
    acknowledged: asNumber(row.acknowledged, 'user_events.acknowledged') === 1,
    createdAt: asString(row.created_at, 'user_events.created_at'),
  };
}

export class RoadmapRepository {
  private readonly db: DatabaseSync;
  private readonly hooks: RepositoryHooks;

  public constructor(db: DatabaseSync, hooks: RepositoryHooks = {}) {
    this.db = db;
    this.hooks = hooks;
  }

  public getMeta(key: string): string | null {
    const row = this.db
      .prepare('SELECT value FROM project_meta WHERE key = ?')
      .get(key) as SqlRow | undefined;
    if (!row) {
      return null;
    }
    return asString(row.value, 'project_meta.value');
  }

  public setMeta(key: string, value: string): void {
    this.db
      .prepare(
        'INSERT INTO project_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(key, value);
  }

  public getSettings(): ProjectSettings {
    this.hooks.beforeOperation?.();
    return this.readSettingsRaw();
  }

  public readSettingsRaw(): ProjectSettings {
    const rows = this.db.prepare('SELECT key, value FROM project_meta').all() as SqlRow[];
    const meta = new Map<string, string>();
    for (const row of rows) {
      meta.set(asString(row.key, 'project_meta.key'), asString(row.value, 'project_meta.value'));
    }

    const parseIntOrDefault = (key: string, fallback: number): number => {
      const raw = meta.get(key);
      if (raw === undefined) {
        return fallback;
      }
      const num = Number.parseInt(raw, 10);
      return Number.isNaN(num) ? fallback : num;
    };

    return parseOrThrow(
      projectSettingsSchema,
      {
        projectName: meta.get('projectName') ?? DEFAULT_PROJECT_SETTINGS.projectName,
        maxRetryWarning: parseIntOrDefault('maxRetryWarning', DEFAULT_PROJECT_SETTINGS.maxRetryWarning),
        stuckTaskMinutes: parseIntOrDefault('stuckTaskMinutes', DEFAULT_PROJECT_SETTINGS.stuckTaskMinutes),
        agentIdleMinutes: parseIntOrDefault('agentIdleMinutes', DEFAULT_PROJECT_SETTINGS.agentIdleMinutes),
        approvalWaitSec: parseIntOrDefault('approvalWaitSec', DEFAULT_PROJECT_SETTINGS.approvalWaitSec),
      },
      'project_meta.settings',
    );
  }

  public updateSettings(input: UpdateSettingsInput): ProjectSettings {
    this.hooks.beforeOperation?.();
    const parsed = parseOrThrow(updateSettingsInputSchema, input, 'updateSettings');

    const updated = runInTransaction(this.db, () => {
      if (parsed.projectName !== undefined) {
        this.setMeta('projectName', parsed.projectName);
      }
      if (parsed.maxRetryWarning !== undefined) {
        this.setMeta('maxRetryWarning', String(parsed.maxRetryWarning));
      }
      if (parsed.stuckTaskMinutes !== undefined) {
        this.setMeta('stuckTaskMinutes', String(parsed.stuckTaskMinutes));
      }
      if (parsed.agentIdleMinutes !== undefined) {
        this.setMeta('agentIdleMinutes', String(parsed.agentIdleMinutes));
      }
      if (parsed.approvalWaitSec !== undefined) {
        this.setMeta('approvalWaitSec', String(parsed.approvalWaitSec));
      }
      return this.readSettingsRaw();
    });

    this.hooks.afterMutation?.();
    return updated;
  }

  public upsertRoadmap(input: UpsertRoadmapInput): UpsertRoadmapResult {
    this.hooks.beforeOperation?.();
    const parsed = parseOrThrow(upsertRoadmapInputSchema, input, 'upsertRoadmap');
    const now = new Date().toISOString();

    const result = runInTransaction(this.db, () => {
      if (parsed.projectName !== undefined) {
        this.setMeta('projectName', parsed.projectName);
      }

      const incomingTaskIds = new Set<string>();
      let tasksUpserted = 0;

      const upsertPhaseStmt = this.db.prepare(`
        INSERT INTO phases (id, title, sort_order, created_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          sort_order = excluded.sort_order
      `);

      const getTaskStmt = this.db.prepare('SELECT * FROM tasks WHERE id = ?');

      const insertTaskStmt = this.db.prepare(`
        INSERT INTO tasks (
          id, phase_id, title, description, status, sort_order, arch_node_id,
          created_by, assignee_agent_id, retry_count, git_baseline, git_summary,
          started_at, completed_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?, ?)
      `);

      const updateExistingTaskStmt = this.db.prepare(`
        UPDATE tasks
        SET phase_id = ?,
            title = ?,
            description = ?,
            status = ?,
            sort_order = ?,
            arch_node_id = ?,
            started_at = ?,
            completed_at = ?,
            updated_at = ?
        WHERE id = ?
      `);

      parsed.phases.forEach((phase, phaseIndex) => {
        const phaseSortOrder = phase.sortOrder ?? phaseIndex;
        upsertPhaseStmt.run(phase.id, phase.title, phaseSortOrder, now);

        phase.tasks.forEach((task, taskIndex) => {
          incomingTaskIds.add(task.id);
          const existingRow = getTaskStmt.get(task.id) as SqlRow | undefined;

          if (!existingRow) {
            const initialStatus: TaskStatus = task.status ?? 'todo';
            const createdBy = task.createdBy ?? 'agent';
            const startedAt = initialStatus === 'in_progress' ? now : null;
            const completedAt = initialStatus === 'done' ? now : null;
            const initialAssignee =
              initialStatus !== 'todo' && createdBy === 'agent' ? parsed.agentId ?? null : null;

            insertTaskStmt.run(
              task.id,
              phase.id,
              task.title,
              task.description ?? null,
              initialStatus,
              task.sortOrder ?? taskIndex,
              task.archNodeId ?? null,
              createdBy,
              initialAssignee,
              startedAt,
              completedAt,
              now,
            );
          } else {
            const existing = mapTaskRow(existingRow);
            const nextStatus = task.status ?? existing.status;
            const nextDescription =
              task.description !== undefined ? task.description : existing.description;
            const nextSortOrder = task.sortOrder !== undefined ? task.sortOrder : existing.sortOrder;
            const nextArchNodeId =
              task.archNodeId !== undefined ? task.archNodeId : existing.archNodeId;
            const nextStartedAt =
              nextStatus === 'in_progress' && existing.startedAt === null
                ? now
                : existing.startedAt;
            const nextCompletedAt =
              nextStatus === 'done'
                ? existing.completedAt ?? now
                : task.status !== undefined
                  ? null
                  : existing.completedAt;

            updateExistingTaskStmt.run(
              phase.id,
              task.title,
              nextDescription,
              nextStatus,
              nextSortOrder,
              nextArchNodeId,
              nextStartedAt,
              nextCompletedAt,
              now,
              task.id,
            );
          }

          tasksUpserted += 1;
        });
      });

      const userTaskRows = this.db
        .prepare("SELECT id FROM tasks WHERE created_by = 'user'")
        .all() as SqlRow[];
      const preservedUserTaskIds = userTaskRows
        .map((row) => asString(row.id, 'tasks.id'))
        .filter((id) => !incomingTaskIds.has(id));

      if (parsed.agentId) {
        this.upsertAgentHeartbeatInternal(
          parsed.agentId,
          parsed.agentName,
          parsed.agentRole,
          undefined,
          now,
        );
      }

      return {
        phasesUpserted: parsed.phases.length,
        tasksUpserted,
        preservedUserTaskIds,
      };
    });

    this.hooks.afterMutation?.();
    return result;
  }

  public updateTask(input: UpdateTaskInput, userEvent?: AtomicUserEventInput): TaskModel {
    this.hooks.beforeOperation?.();
    const parsed = parseOrThrow(updateTaskInputSchema, input, 'updateTask');
    const now = new Date().toISOString();

    const updatedTask = runInTransaction(this.db, () => {
      const existingRow = this.db
        .prepare('SELECT * FROM tasks WHERE id = ?')
        .get(parsed.taskId) as SqlRow | undefined;

      if (!existingRow) {
        throw new EntityNotFoundError('Task', parsed.taskId);
      }

      const existing = mapTaskRow(existingRow);
      const nextStatus = parsed.status ?? existing.status;

      let nextRetryCount = existing.retryCount;
      if (parsed.status === 'blocked') {
        if (existing.status !== 'blocked' || typeof parsed.note === 'string') {
          nextRetryCount += 1;
        }
      } else if (
        parsed.status === 'in_progress' &&
        (existing.status === 'blocked' ||
          existing.status === 'needs_review' ||
          existing.status === 'done' ||
          (existing.status === 'todo' && existing.startedAt !== null))
      ) {
        nextRetryCount += 1;
      }

      const nextTitle = parsed.title ?? existing.title;
      const nextDescription =
        parsed.description !== undefined ? parsed.description : existing.description;
      const nextSortOrder = parsed.sortOrder !== undefined ? parsed.sortOrder : existing.sortOrder;
      const nextArchNodeId =
        parsed.archNodeId !== undefined ? parsed.archNodeId : existing.archNodeId;
      const nextAssignee = parsed.agentId ?? existing.assigneeAgentId;
      const nextGitBaseline =
        parsed.gitBaseline !== undefined ? parsed.gitBaseline : existing.gitBaseline;
      const nextGitSummary =
        parsed.gitSummary !== undefined ? parsed.gitSummary : existing.gitSummary;

      const nextStartedAt =
        nextStatus === 'in_progress' && existing.startedAt === null ? now : existing.startedAt;
      const nextCompletedAt =
        nextStatus === 'done'
          ? existing.completedAt ?? now
          : parsed.status !== undefined
            ? null
            : existing.completedAt;

      this.db
        .prepare(`
          UPDATE tasks
          SET title = ?,
              description = ?,
              status = ?,
              sort_order = ?,
              arch_node_id = ?,
              assignee_agent_id = ?,
              retry_count = ?,
              git_baseline = ?,
              git_summary = ?,
              started_at = ?,
              completed_at = ?,
              updated_at = ?
          WHERE id = ?
        `)
        .run(
          nextTitle,
          nextDescription,
          nextStatus,
          nextSortOrder,
          nextArchNodeId,
          nextAssignee,
          nextRetryCount,
          nextGitBaseline,
          nextGitSummary,
          nextStartedAt,
          nextCompletedAt,
          now,
          parsed.taskId,
        );

      const actor = parsed.actor ?? parsed.agentId ?? 'system';
      this.db
        .prepare(
          'INSERT INTO task_logs (task_id, actor, status, note, created_at) VALUES (?, ?, ?, ?, ?)',
        )
        .run(parsed.taskId, actor, nextStatus, parsed.note ?? null, now);

      if (parsed.agentId) {
        this.upsertAgentHeartbeatInternal(
          parsed.agentId,
          parsed.agentName,
          parsed.agentRole,
          nextStatus === 'done' ? null : parsed.taskId,
          now,
        );
      }

      const refreshed = this.db
        .prepare('SELECT * FROM tasks WHERE id = ?')
        .get(parsed.taskId) as SqlRow | undefined;

      if (!refreshed) {
        throw new StorageIntegrityError(`Task disappeared after update: ${parsed.taskId}`);
      }
      const mapped = mapTaskRow(refreshed);
      if (userEvent !== undefined) {
        const spec = typeof userEvent === 'function' ? userEvent(mapped) : userEvent;
        this.insertUserEventInternal(spec.eventType, mapped.id, spec.summary, now);
      }
      return mapped;
    });

    this.hooks.afterMutation?.();
    return updatedTask;
  }

  public createTask(input: CreateTaskInput, userEvent?: AtomicUserEventInput): TaskModel {
    this.hooks.beforeOperation?.();
    const parsed = parseOrThrow(createTaskInputSchema, input, 'createTask');
    const now = new Date().toISOString();
    const taskId = parsed.id ?? `t-${randomUUID().slice(0, 8)}`;

    const created = runInTransaction(this.db, () => {
      const phaseRow = this.db
        .prepare('SELECT id FROM phases WHERE id = ?')
        .get(parsed.phaseId) as SqlRow | undefined;
      if (!phaseRow) {
        throw new EntityNotFoundError('Phase', parsed.phaseId);
      }

      const existingTask = this.db
        .prepare('SELECT id FROM tasks WHERE id = ?')
        .get(taskId) as SqlRow | undefined;
      if (existingTask) {
        throw new StorageValidationError(`Task id already exists: ${taskId}`);
      }

      let sortOrder = parsed.sortOrder;
      if (sortOrder === undefined) {
        const maxRow = this.db
          .prepare('SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM tasks WHERE phase_id = ?')
          .get(parsed.phaseId) as SqlRow | undefined;
        sortOrder = asNumber(maxRow?.max_order, 'tasks.max_order') + 1;
      }

      const initialStatus: TaskStatus = parsed.status ?? 'todo';
      const createdBy = parsed.createdBy ?? 'user';
      const startedAt = initialStatus === 'in_progress' ? now : null;
      const completedAt = initialStatus === 'done' ? now : null;

      this.db
        .prepare(`
          INSERT INTO tasks (
            id, phase_id, title, description, status, sort_order, arch_node_id,
            created_by, assignee_agent_id, retry_count, git_baseline, git_summary,
            started_at, completed_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, NULL, NULL, ?, ?, ?)
        `)
        .run(
          taskId,
          parsed.phaseId,
          parsed.title,
          parsed.description ?? null,
          initialStatus,
          sortOrder,
          parsed.archNodeId ?? null,
          createdBy,
          startedAt,
          completedAt,
          now,
        );

      this.db
        .prepare(
          'INSERT INTO task_logs (task_id, actor, status, note, created_at) VALUES (?, ?, ?, ?, ?)',
        )
        .run(taskId, createdBy, initialStatus, 'Task created', now);

      const inserted = this.db
        .prepare('SELECT * FROM tasks WHERE id = ?')
        .get(taskId) as SqlRow | undefined;
      if (!inserted) {
        throw new StorageIntegrityError(`Task not found after insert: ${taskId}`);
      }
      const mapped = mapTaskRow(inserted);
      if (userEvent !== undefined) {
        const spec = typeof userEvent === 'function' ? userEvent(mapped) : userEvent;
        this.insertUserEventInternal(spec.eventType, mapped.id, spec.summary, now);
      }
      return mapped;
    });

    this.hooks.afterMutation?.();
    return created;
  }

  public deleteTask(taskId: string, userEvent?: AtomicUserEventInput): TaskModel {
    this.hooks.beforeOperation?.();
    const validId = parseOrThrow(nonEmptyStringSchema, taskId, 'deleteTask.taskId');
    const now = new Date().toISOString();

    const deleted = runInTransaction(this.db, () => {
      const existingRow = this.db
        .prepare('SELECT * FROM tasks WHERE id = ?')
        .get(validId) as SqlRow | undefined;
      if (!existingRow) {
        throw new EntityNotFoundError('Task', validId);
      }

      const task = mapTaskRow(existingRow);
      this.db
        .prepare('UPDATE agents SET current_task_id = NULL WHERE current_task_id = ?')
        .run(validId);
      this.db.prepare('DELETE FROM tasks WHERE id = ?').run(validId);
      if (userEvent !== undefined) {
        const spec = typeof userEvent === 'function' ? userEvent(task) : userEvent;
        this.insertUserEventInternal(spec.eventType, task.id, spec.summary, now);
      }
      return task;
    });

    this.hooks.afterMutation?.();
    return deleted;
  }

  public hasPendingUserEvents(): boolean {
    this.hooks.beforeOperation?.();
    const row = this.db
      .prepare('SELECT COUNT(1) AS cnt FROM user_events WHERE acknowledged = 0')
      .get() as SqlRow | undefined;
    return asNumber(row?.cnt, 'user_events.cnt') > 0;
  }

  private insertUserEventInternal(
    eventType: z.infer<typeof userEventTypeSchema>,
    taskId: string | null,
    summary: string,
    now: string,
  ): void {
    const validated = parseOrThrow(
      recordUserEventInputSchema,
      { eventType, taskId, summary },
      'insertUserEventInternal',
    );
    this.db
      .prepare(
        'INSERT INTO user_events (event_type, task_id, summary, acknowledged, created_at) VALUES (?, ?, ?, 0, ?)',
      )
      .run(validated.eventType, validated.taskId ?? null, validated.summary, now);
  }

  private saveArchitectureInternal(
    parsed: SaveArchitectureInput,
    now: string,
  ): SaveArchitectureResult {
    const extractedNodeIds = extractMermaidNodeIds(parsed.mermaidCode);
    const extractedNodeSet = new Set(extractedNodeIds);
    const warnings: string[] = [];

    if (extractedNodeIds.length > MAX_RECOMMENDED_ARCH_NODES) {
      warnings.push(
        `Diagram contains ${extractedNodeIds.length} nodes (recommended maximum is ${MAX_RECOMMENDED_ARCH_NODES} high-level nodes to keep the radar readable).`,
      );
    }

    const activeNodeRows = this.db
      .prepare(
        "SELECT DISTINCT arch_node_id FROM tasks WHERE status != 'done' AND arch_node_id IS NOT NULL",
      )
      .all() as SqlRow[];

    const missingNodeIds = activeNodeRows
      .map((row) => asString(row.arch_node_id, 'tasks.arch_node_id'))
      .filter((nodeId) => !extractedNodeSet.has(nodeId));

    if (missingNodeIds.length > 0) {
      warnings.push(
        `Active task arch_node_id references missing from new diagram: ${missingNodeIds.join(', ')}. Keep existing node IDs stable so Live Architecture Radar stays linked.`,
      );
    }

    const insertResult = this.db
      .prepare(
        'INSERT INTO architecture_versions (title, mermaid_code, change_summary, created_at) VALUES (?, ?, ?, ?)',
      )
      .run(parsed.title, parsed.mermaidCode, parsed.changeSummary ?? null, now);

    const newId = Number(insertResult.lastInsertRowid);
    const insertedRow = this.db
      .prepare('SELECT * FROM architecture_versions WHERE id = ?')
      .get(newId) as SqlRow | undefined;

    if (!insertedRow) {
      throw new StorageIntegrityError('Failed to read back inserted architecture version');
    }

    if (parsed.agentId) {
      this.upsertAgentHeartbeatInternal(
        parsed.agentId,
        parsed.agentName,
        parsed.agentRole,
        undefined,
        now,
      );
    }

    return {
      version: mapArchitectureRow(insertedRow),
      extractedNodeIds,
      warnings,
    };
  }

  private createApprovalInternal(
    parsed: CreateApprovalInput,
    approvalId: string,
    architectureVersionId: number | null,
    now: string,
  ): ApprovalModel {
    const taskRow = this.db
      .prepare('SELECT id FROM tasks WHERE id = ?')
      .get(parsed.taskId) as SqlRow | undefined;
    if (!taskRow) {
      throw new EntityNotFoundError('Task', parsed.taskId);
    }

    if (architectureVersionId !== null) {
      const archRow = this.db
        .prepare('SELECT id FROM architecture_versions WHERE id = ?')
        .get(architectureVersionId) as SqlRow | undefined;
      if (!archRow) {
        throw new EntityNotFoundError('ArchitectureVersion', String(architectureVersionId));
      }
    }

    this.db
      .prepare(`
        INSERT INTO approvals (
          id, task_id, summary, detail_or_diff, architecture_version_id,
          status, feedback, annotations, created_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, 'pending', NULL, '[]', ?, NULL)
      `)
      .run(
        approvalId,
        parsed.taskId,
        parsed.summary,
        parsed.detailOrDiff ?? null,
        architectureVersionId,
        now,
      );

    this.db
      .prepare(
        "UPDATE tasks SET status = 'needs_review', completed_at = NULL, updated_at = ? WHERE id = ?",
      )
      .run(now, parsed.taskId);

    const actor = parsed.agentId ?? 'agent';
    this.db
      .prepare(
        "INSERT INTO task_logs (task_id, actor, status, note, created_at) VALUES (?, ?, 'needs_review', ?, ?)",
      )
      .run(parsed.taskId, actor, `Approval requested: ${parsed.summary}`, now);

    if (parsed.agentId) {
      this.upsertAgentHeartbeatInternal(
        parsed.agentId,
        parsed.agentName,
        parsed.agentRole,
        parsed.taskId,
        now,
      );
    }

    const row = this.db
      .prepare('SELECT * FROM approvals WHERE id = ?')
      .get(approvalId) as SqlRow | undefined;
    if (!row) {
      throw new StorageIntegrityError(`Approval not found after insert: ${approvalId}`);
    }
    return mapApprovalRow(row);
  }

  public saveArchitecture(input: SaveArchitectureInput): SaveArchitectureResult {
    this.hooks.beforeOperation?.();
    const parsed = parseOrThrow(saveArchitectureInputSchema, input, 'saveArchitecture');
    const now = new Date().toISOString();

    const result = runInTransaction(this.db, () => this.saveArchitectureInternal(parsed, now));

    this.hooks.afterMutation?.();
    return result;
  }

  public createApproval(input: CreateApprovalInput): ApprovalModel {
    this.hooks.beforeOperation?.();
    const parsed = parseOrThrow(createApprovalInputSchema, input, 'createApproval');
    const now = new Date().toISOString();
    const approvalId = parsed.id ?? randomUUID();

    const created = runInTransaction(this.db, () =>
      this.createApprovalInternal(parsed, approvalId, parsed.architectureVersionId ?? null, now),
    );

    this.hooks.afterMutation?.();
    return created;
  }

  public createApprovalWithArchitecture(
    input: CreateApprovalWithArchitectureInput,
  ): CreateApprovalWithArchitectureResult {
    this.hooks.beforeOperation?.();
    const { mermaidCode, archTitle, ...approvalRaw } = input;
    const parsedApproval = parseOrThrow(
      createApprovalInputSchema,
      approvalRaw,
      'createApprovalWithArchitecture',
    );
    const parsedArch =
      mermaidCode !== undefined
        ? parseOrThrow(
            saveArchitectureInputSchema,
            {
              title: archTitle ?? `Milestone Review: ${parsedApproval.summary}`,
              mermaidCode,
              changeSummary: parsedApproval.summary,
              agentId: parsedApproval.agentId,
              agentName: parsedApproval.agentName,
              agentRole: parsedApproval.agentRole,
            },
            'createApprovalWithArchitecture.architecture',
          )
        : null;

    const now = new Date().toISOString();
    const approvalId = parsedApproval.id ?? randomUUID();

    const result = runInTransaction(this.db, () => {
      // Validate task existence inside the same transaction BEFORE inserting architecture_versions
      const taskRow = this.db
        .prepare('SELECT id FROM tasks WHERE id = ?')
        .get(parsedApproval.taskId) as SqlRow | undefined;
      if (!taskRow) {
        throw new EntityNotFoundError('Task', parsedApproval.taskId);
      }

      let archResult: SaveArchitectureResult | null = null;
      if (parsedArch !== null) {
        archResult = this.saveArchitectureInternal(parsedArch, now);
      }

      const approval = this.createApprovalInternal(
        parsedApproval,
        approvalId,
        archResult ? archResult.version.id : (parsedApproval.architectureVersionId ?? null),
        now,
      );

      return {
        approval,
        architectureVersion: archResult ? archResult.version : null,
        architectureWarnings: archResult ? archResult.warnings : [],
      };
    });

    this.hooks.afterMutation?.();
    return result;
  }

  public resolveApproval(input: ResolveApprovalInput): ApprovalModel {
    this.hooks.beforeOperation?.();
    const parsed = parseOrThrow(resolveApprovalInputSchema, input, 'resolveApproval');
    const now = new Date().toISOString();

    const resolved = runInTransaction(this.db, () => {
      const existingRow = this.db
        .prepare('SELECT * FROM approvals WHERE id = ?')
        .get(parsed.approvalId) as SqlRow | undefined;

      if (!existingRow) {
        throw new EntityNotFoundError('Approval', parsed.approvalId);
      }

      const existing = mapApprovalRow(existingRow);
      if (existing.status !== 'pending') {
        throw new StorageValidationError(
          `Approval ${parsed.approvalId} is already finalized with status "${existing.status}"`,
        );
      }

      this.db
        .prepare(`
          UPDATE approvals
          SET status = ?,
              feedback = ?,
              annotations = ?,
              resolved_at = ?
          WHERE id = ?
        `)
        .run(
          parsed.status,
          parsed.feedback ?? null,
          JSON.stringify(parsed.annotations),
          now,
          parsed.approvalId,
        );

      const annotationCount = parsed.annotations.length;
      const eventSummary = `Approval ${parsed.approvalId} ${parsed.status}${
        annotationCount > 0 ? ` (${annotationCount} inline annotation${annotationCount > 1 ? 's' : ''})` : ''
      }${parsed.feedback ? `: ${parsed.feedback}` : ''}`;

      this.db
        .prepare(
          "INSERT INTO user_events (event_type, task_id, summary, acknowledged, created_at) VALUES ('approval_resolved', ?, ?, 0, ?)",
        )
        .run(existing.taskId, eventSummary, now);

      const refreshed = this.db
        .prepare('SELECT * FROM approvals WHERE id = ?')
        .get(parsed.approvalId) as SqlRow | undefined;

      if (!refreshed) {
        throw new StorageIntegrityError(`Approval not found after resolve: ${parsed.approvalId}`);
      }
      return mapApprovalRow(refreshed);
    });

    this.hooks.afterMutation?.();
    return resolved;
  }

  public getApproval(approvalId: string): ApprovalModel | null {
    this.hooks.beforeOperation?.();
    const validId = parseOrThrow(nonEmptyStringSchema, approvalId, 'getApproval.approvalId');
    const row = this.db
      .prepare('SELECT * FROM approvals WHERE id = ?')
      .get(validId) as SqlRow | undefined;
    return row ? mapApprovalRow(row) : null;
  }

  public recordUserEvent(input: RecordUserEventInput): UserEventModel {
    this.hooks.beforeOperation?.();
    const parsed = parseOrThrow(recordUserEventInputSchema, input, 'recordUserEvent');
    const now = new Date().toISOString();

    const created = runInTransaction(this.db, () => {
      const insertRes = this.db
        .prepare(
          'INSERT INTO user_events (event_type, task_id, summary, acknowledged, created_at) VALUES (?, ?, ?, 0, ?)',
        )
        .run(parsed.eventType, parsed.taskId ?? null, parsed.summary, now);

      const id = Number(insertRes.lastInsertRowid);
      const row = this.db
        .prepare('SELECT * FROM user_events WHERE id = ?')
        .get(id) as SqlRow | undefined;
      if (!row) {
        throw new StorageIntegrityError('Failed to read back inserted user event');
      }
      return mapUserEventRow(row);
    });

    return created;
  }

  public consumePendingUserEvents(): UserEventModel[] {
    this.hooks.beforeOperation?.();
    return runInTransaction(this.db, () => {
      const rows = this.db
        .prepare('SELECT * FROM user_events WHERE acknowledged = 0 ORDER BY id ASC')
        .all() as SqlRow[];

      if (rows.length === 0) {
        return [];
      }

      const events = rows.map(mapUserEventRow);
      const markStmt = this.db.prepare('UPDATE user_events SET acknowledged = 1 WHERE id = ?');
      for (const event of events) {
        markStmt.run(event.id);
      }

      return events.map((event) => ({ ...event, acknowledged: true }));
    });
  }

  public getCompactRoadmap(): CompactRoadmapView {
    this.hooks.beforeOperation?.();
    return runReadTransaction(this.db, () => {
      const settings = this.readSettingsRaw();

      const phases = (
        this.db.prepare('SELECT * FROM phases ORDER BY sort_order ASC, created_at ASC').all() as SqlRow[]
      ).map(mapPhaseRow);

      const tasks = (
        this.db
          .prepare(`
            SELECT t.*
            FROM tasks t
            INNER JOIN phases p ON p.id = t.phase_id
            ORDER BY p.sort_order ASC, t.sort_order ASC, t.updated_at ASC
          `)
          .all() as SqlRow[]
      ).map(mapTaskRow);

      const phaseSummaries: CompactPhaseSummary[] = phases.map((phase) => {
        const phaseTasks = tasks.filter((task) => task.phaseId === phase.id);
        const doneCount = phaseTasks.filter((task) => task.status === 'done').length;
        return {
          id: phase.id,
          title: phase.title,
          doneCount,
          totalCount: phaseTasks.length,
        };
      });

      const toCompactTask = (task: TaskModel): CompactTaskSummary => ({
        id: task.id,
        phaseId: task.phaseId,
        title: task.title,
        status: task.status,
        archNodeId: task.archNodeId,
        assigneeAgentId: task.assigneeAgentId,
        retryCount: task.retryCount,
      });

      const toCompactApproval = (approval: ApprovalModel): CompactApprovalSummary => ({
        id: approval.id,
        taskId: approval.taskId,
        status: approval.status,
        summary: approval.summary,
        feedback: approval.feedback,
        annotations: approval.annotations,
      });

      const activeTasks = tasks
        .filter(
          (task) =>
            task.status === 'in_progress' ||
            task.status === 'needs_review' ||
            task.status === 'blocked',
        )
        .map(toCompactTask);

      const nextTodoTasks = tasks
        .filter((task) => task.status === 'todo')
        .slice(0, 3)
        .map(toCompactTask);

      const pendingApprovals = (
        this.db
          .prepare(
            "SELECT * FROM approvals WHERE status = 'pending' ORDER BY created_at DESC LIMIT 10",
          )
          .all() as SqlRow[]
      )
        .map(mapApprovalRow)
        .map(toCompactApproval);

      const latestResolvedApprovals = (
        this.db
          .prepare(
            "SELECT * FROM approvals WHERE status IN ('approved', 'rejected') ORDER BY resolved_at DESC LIMIT 3",
          )
          .all() as SqlRow[]
      )
        .map(mapApprovalRow)
        .map(toCompactApproval);

      return {
        projectName: settings.projectName,
        phases: phaseSummaries,
        activeTasks,
        nextTodoTasks,
        pendingApprovals,
        latestResolvedApprovals,
      };
    });
  }

  public getTaskDetail(taskId: string): TaskDetailView {
    this.hooks.beforeOperation?.();
    const validId = parseOrThrow(nonEmptyStringSchema, taskId, 'getTaskDetail.taskId');

    return runReadTransaction(this.db, () => {
      const taskRow = this.db
        .prepare('SELECT * FROM tasks WHERE id = ?')
        .get(validId) as SqlRow | undefined;
      if (!taskRow) {
        throw new EntityNotFoundError('Task', validId);
      }

      const logs = (
        this.db
          .prepare('SELECT * FROM task_logs WHERE task_id = ? ORDER BY id ASC')
          .all(validId) as SqlRow[]
      ).map(mapTaskLogRow);

      const approvals = (
        this.db
          .prepare('SELECT * FROM approvals WHERE task_id = ? ORDER BY created_at DESC')
          .all(validId) as SqlRow[]
      ).map(mapApprovalRow);

      return {
        task: mapTaskRow(taskRow),
        logs,
        approvals,
      };
    });
  }

  public getFullDashboardState(): FullDashboardState {
    this.hooks.beforeOperation?.();
    return runReadTransaction(this.db, () => this.readFullDashboardStateRaw());
  }

  public readFullDashboardStateRaw(): FullDashboardState {
    const settings = this.readSettingsRaw();

    const phases = (
      this.db.prepare('SELECT * FROM phases ORDER BY sort_order ASC, created_at ASC').all() as SqlRow[]
    ).map(mapPhaseRow);

    const tasks = (
      this.db
        .prepare(`
          SELECT t.*
          FROM tasks t
          INNER JOIN phases p ON p.id = t.phase_id
          ORDER BY p.sort_order ASC, t.sort_order ASC, t.updated_at ASC
        `)
        .all() as SqlRow[]
    ).map(mapTaskRow);

    const agents = (
      this.db.prepare('SELECT * FROM agents ORDER BY last_seen_at DESC').all() as SqlRow[]
    ).map(mapAgentRow);

    const approvals = (
      this.db.prepare('SELECT * FROM approvals ORDER BY created_at DESC').all() as SqlRow[]
    ).map(mapApprovalRow);

    const architectureVersions = (
      this.db.prepare('SELECT * FROM architecture_versions ORDER BY id DESC').all() as SqlRow[]
    ).map(mapArchitectureRow);

    return {
      settings,
      phases,
      tasks,
      agents,
      approvals,
      architectureVersions,
      latestArchitecture: architectureVersions[0] ?? null,
    };
  }

  private upsertAgentHeartbeatInternal(
    agentId: string,
    agentName: string | undefined,
    agentRole: string | null | undefined,
    currentTaskId: string | null | undefined,
    now: string,
  ): void {
    const existingRow = this.db
      .prepare('SELECT * FROM agents WHERE id = ?')
      .get(agentId) as SqlRow | undefined;

    if (!existingRow) {
      this.db
        .prepare(`
          INSERT INTO agents (id, name, role, status, current_task_id, last_seen_at)
          VALUES (?, ?, ?, 'working', ?, ?)
        `)
        .run(agentId, agentName ?? agentId, agentRole ?? null, currentTaskId ?? null, now);
      return;
    }

    const existing = mapAgentRow(existingRow);
    const nextName = agentName !== undefined ? agentName : existing.name;
    const nextRole = agentRole !== undefined ? agentRole : existing.role;
    const nextCurrentTaskId =
      currentTaskId !== undefined ? currentTaskId : existing.currentTaskId;

    this.db
      .prepare(`
        UPDATE agents
        SET name = ?,
            role = ?,
            status = 'working',
            current_task_id = ?,
            last_seen_at = ?
        WHERE id = ?
      `)
      .run(nextName, nextRole, nextCurrentTaskId, now, agentId);
  }
}

export { StorageValidationError };
