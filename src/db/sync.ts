import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { runInTransaction } from './database.js';
import type { RoadmapRepository } from './repository.js';
import {
  StorageValidationError,
  parseOrThrow,
  snapshotDocumentSchema,
  type FullDashboardState,
  type SnapshotDocument,
  type TaskStatus,
} from './schema.js';

export const SNAPSHOT_FILENAME = 'snapshot.json';
export const ROADMAP_MD_FILENAME = 'ROADMAP.md';
export const ARCHITECTURE_MD_FILENAME = 'ARCHITECTURE.md';

export interface ExportArtifactsOptions {
  gitBranch?: string | null;
}

export interface ExportArtifactsResult {
  snapshotHash: string;
  snapshotPath: string;
  roadmapMdPath: string;
  architectureMdPath: string;
}

export interface HydrateResult {
  hydrated: boolean;
  reason: 'no_snapshot' | 'unchanged' | 'external_change';
  snapshotHash: string | null;
}

export function computeSha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

export function atomicWriteFile(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmpPath, content, 'utf8');
    renameSync(tmpPath, filePath);
  } catch (error) {
    try {
      if (existsSync(tmpPath)) {
        unlinkSync(tmpPath);
      }
    } catch {
      // Ignore cleanup error on failed temp file removal.
    }
    throw error;
  }
}

const STATUS_BADGE: Record<TaskStatus, string> = {
  todo: '[ ]',
  in_progress: '[~]',
  needs_review: '[?]',
  blocked: '[!]',
  done: '[x]',
};

export function renderRoadmapMarkdown(state: FullDashboardState): string {
  const lines: string[] = [
    '<!-- AUTO-GENERATED READ-ONLY REPORT BY NEXUS-BOARD. DO NOT EDIT MANUALLY. -->',
    `# ${state.settings.projectName} — Roadmap`,
    '',
  ];

  const totalTasks = state.tasks.length;
  const doneTasks = state.tasks.filter((task) => task.status === 'done').length;
  const pct = totalTasks === 0 ? 0 : Math.round((doneTasks / totalTasks) * 100);

  lines.push(`**Progress:** ${doneTasks}/${totalTasks} tasks completed (${pct}%)`);
  lines.push('');

  if (state.phases.length === 0) {
    lines.push('_No phases defined yet._');
    lines.push('');
    return lines.join('\n');
  }

  for (const phase of state.phases) {
    const phaseTasks = state.tasks
      .filter((task) => task.phaseId === phase.id)
      .sort((a, b) => a.sortOrder - b.sortOrder);
    const phaseDone = phaseTasks.filter((task) => task.status === 'done').length;
    const phasePct =
      phaseTasks.length === 0 ? 0 : Math.round((phaseDone / phaseTasks.length) * 100);

    lines.push(`## ${phase.title} (${phaseDone}/${phaseTasks.length} — ${phasePct}%)`);
    lines.push('');

    if (phaseTasks.length === 0) {
      lines.push('- _No tasks in this phase._');
    } else {
      for (const task of phaseTasks) {
        const badge = STATUS_BADGE[task.status];
        const archTag = task.archNodeId ? ` \`#${task.archNodeId}\`` : '';
        const retryTag =
          task.retryCount >= state.settings.maxRetryWarning
            ? ` ⚠️ (retries: ${task.retryCount})`
            : '';
        const gitTag = task.gitSummary ? ` — _${task.gitSummary}_` : '';
        lines.push(`- ${badge} **${task.id}**: ${task.title}${archTag}${retryTag}${gitTag}`);
      }
    }

    lines.push('');
  }

  return lines.join('\n');
}

export function renderArchitectureMarkdown(state: FullDashboardState): string {
  const lines: string[] = [
    '<!-- AUTO-GENERATED READ-ONLY REPORT BY NEXUS-BOARD. DO NOT EDIT MANUALLY. -->',
    `# ${state.settings.projectName} — System Architecture`,
    '',
  ];

  const latest = state.latestArchitecture;
  if (!latest) {
    lines.push('_No architecture diagram recorded yet._');
    lines.push('');
    return lines.join('\n');
  }

  lines.push(`## ${latest.title} (v${latest.id})`);
  if (latest.changeSummary) {
    lines.push(`> ${latest.changeSummary}`);
  }
  lines.push(`_Updated at: ${latest.createdAt}_`);
  lines.push('');
  lines.push('```mermaid');
  lines.push(latest.mermaidCode.trim().replace(/^```(?:mermaid)?\s*/i, '').replace(/\s*```$/, ''));
  lines.push('```');
  lines.push('');

  return lines.join('\n');
}

export class SnapshotSync {
  private readonly db: DatabaseSync;
  private readonly repo: RoadmapRepository;
  private readonly roadmapDir: string;

  public constructor(db: DatabaseSync, repo: RoadmapRepository, roadmapDir: string) {
    this.db = db;
    this.repo = repo;
    this.roadmapDir = roadmapDir;
  }

  public get snapshotPath(): string {
    return join(this.roadmapDir, SNAPSHOT_FILENAME);
  }

  public get roadmapMdPath(): string {
    return join(this.roadmapDir, ROADMAP_MD_FILENAME);
  }

  public get architectureMdPath(): string {
    return join(this.roadmapDir, ARCHITECTURE_MD_FILENAME);
  }

  public exportArtifacts(options: ExportArtifactsOptions = {}): ExportArtifactsResult {
    // Serialize DB read + snapshot write + snapshot_hash update inside one BEGIN IMMEDIATE lock
    // to prevent cross-process Lost Updates and false external-change hydrations.
    return runInTransaction(this.db, () => {
      const state = this.repo.readFullDashboardStateRaw();
      const storedBranch = this.repo.getMeta('last_git_branch');
      const gitBranch =
        options.gitBranch !== undefined ? options.gitBranch : storedBranch;

      const snapshot: SnapshotDocument = {
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        gitBranch,
        settings: state.settings,
        phases: state.phases,
        tasks: state.tasks,
        architecture: state.latestArchitecture,
        approvals: state.approvals,
      };

      const serializedSnapshot = `${JSON.stringify(snapshot, null, 2)}\n`;
      const snapshotHash = computeSha256(serializedSnapshot);

      atomicWriteFile(this.snapshotPath, serializedSnapshot);
      atomicWriteFile(this.roadmapMdPath, renderRoadmapMarkdown(state));
      atomicWriteFile(this.architectureMdPath, renderArchitectureMarkdown(state));

      this.repo.setMeta('snapshot_hash', snapshotHash);
      if (gitBranch !== null) {
        this.repo.setMeta('last_git_branch', gitBranch);
      } else {
        this.db.prepare("DELETE FROM project_meta WHERE key = 'last_git_branch'").run();
      }

      return {
        snapshotHash,
        snapshotPath: this.snapshotPath,
        roadmapMdPath: this.roadmapMdPath,
        architectureMdPath: this.architectureMdPath,
      };
    });
  }

  public hydrateFromSnapshotIfChanged(): HydrateResult {
    if (!existsSync(this.snapshotPath)) {
      return {
        hydrated: false,
        reason: 'no_snapshot',
        snapshotHash: null,
      };
    }

    // Fast-path check before acquiring write lock
    const fastRaw = readFileSync(this.snapshotPath, 'utf8');
    const fastHash = computeSha256(fastRaw);
    const fastStoredHash = this.repo.getMeta('snapshot_hash');

    if (fastStoredHash !== null && fastStoredHash === fastHash) {
      return {
        hydrated: false,
        reason: 'unchanged',
        snapshotHash: fastHash,
      };
    }

    // Acquire exclusive BEGIN IMMEDIATE lock and re-verify disk snapshot + DB hash
    // so concurrent exporters finish committing snapshot_hash before we decide to hydrate.
    return runInTransaction(this.db, () => {
      if (!existsSync(this.snapshotPath)) {
        return {
          hydrated: false,
          reason: 'no_snapshot' as const,
          snapshotHash: null,
        };
      }

      const rawContent = readFileSync(this.snapshotPath, 'utf8');
      const diskHash = computeSha256(rawContent);
      const storedHash = this.repo.getMeta('snapshot_hash');

      if (storedHash !== null && storedHash === diskHash) {
        return {
          hydrated: false,
          reason: 'unchanged' as const,
          snapshotHash: diskHash,
        };
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawContent);
      } catch (error) {
        throw new StorageValidationError(
          `Invalid JSON in ${this.snapshotPath}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      const snapshot = parseOrThrow(snapshotDocumentSchema, parsedJson, 'snapshot.json');

      this.repo.setMeta('projectName', snapshot.settings.projectName);
      this.repo.setMeta('maxRetryWarning', String(snapshot.settings.maxRetryWarning));
      this.repo.setMeta('stuckTaskMinutes', String(snapshot.settings.stuckTaskMinutes));
      this.repo.setMeta('agentIdleMinutes', String(snapshot.settings.agentIdleMinutes));
      this.repo.setMeta('approvalWaitSec', String(snapshot.settings.approvalWaitSec));
      this.repo.setMeta('snapshot_hash', diskHash);
      if (snapshot.gitBranch !== null) {
        this.repo.setMeta('last_git_branch', snapshot.gitBranch);
      } else {
        this.db.prepare("DELETE FROM project_meta WHERE key = 'last_git_branch'").run();
      }

      // Clear domain tables & stale branch events in FK-safe order before restoring snapshot state
      this.db.exec('DELETE FROM approvals;');
      this.db.exec('DELETE FROM task_logs;');
      this.db.exec('DELETE FROM user_events;');
      this.db.exec('DELETE FROM tasks;');
      this.db.exec('DELETE FROM phases;');
      this.db.exec('DELETE FROM architecture_versions;');

      const insertPhase = this.db.prepare(
        'INSERT INTO phases (id, title, sort_order, created_at) VALUES (?, ?, ?, ?)',
      );
      for (const phase of snapshot.phases) {
        insertPhase.run(phase.id, phase.title, phase.sortOrder, phase.createdAt);
      }

      const insertTask = this.db.prepare(`
        INSERT INTO tasks (
          id, phase_id, title, description, status, sort_order, arch_node_id,
          created_by, assignee_agent_id, retry_count, git_baseline, git_summary,
          started_at, completed_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const task of snapshot.tasks) {
        insertTask.run(
          task.id,
          task.phaseId,
          task.title,
          task.description,
          task.status,
          task.sortOrder,
          task.archNodeId,
          task.createdBy,
          task.assigneeAgentId,
          task.retryCount,
          task.gitBaseline,
          task.gitSummary,
          task.startedAt,
          task.completedAt,
          task.updatedAt,
        );
      }

      if (snapshot.architecture !== null) {
        this.db
          .prepare(
            'INSERT INTO architecture_versions (id, title, mermaid_code, change_summary, created_at) VALUES (?, ?, ?, ?, ?)',
          )
          .run(
            snapshot.architecture.id,
            snapshot.architecture.title,
            snapshot.architecture.mermaidCode,
            snapshot.architecture.changeSummary,
            snapshot.architecture.createdAt,
          );
      }

      const insertApproval = this.db.prepare(`
        INSERT INTO approvals (
          id, task_id, summary, detail_or_diff, architecture_version_id,
          status, feedback, annotations, created_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const approval of snapshot.approvals) {
        const validArchId =
          snapshot.architecture !== null &&
          approval.architectureVersionId === snapshot.architecture.id
            ? approval.architectureVersionId
            : null;
        insertApproval.run(
          approval.id,
          approval.taskId,
          approval.summary,
          approval.detailOrDiff,
          validArchId,
          approval.status,
          approval.feedback,
          JSON.stringify(approval.annotations),
          approval.createdAt,
          approval.resolvedAt,
        );
      }

      // Clear dangling agent task pointers referring to tasks from a previous branch
      this.db.exec(
        'UPDATE agents SET current_task_id = NULL WHERE current_task_id IS NOT NULL AND current_task_id NOT IN (SELECT id FROM tasks);',
      );

      return {
        hydrated: true,
        reason: 'external_change' as const,
        snapshotHash: diskHash,
      };
    });
  }
}
