import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  StorageValidationError,
  openStorage,
  type SnapshotDocument,
  type StorageInstance,
} from '../../src/db/index.js';

describe('SPEC-001 SnapshotSync & Git Branch Safety', () => {
  let tempDir: string;
  let roadmapDir: string;
  let storage: StorageInstance;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'nexus-board-sync-'));
    roadmapDir = join(tempDir, '.agent-roadmap');
    storage = openStorage(roadmapDir, { currentGitBranch: 'feat/core' });
  });

  afterEach(() => {
    storage.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('AC-4: exports snapshot.json, ROADMAP.md, and ARCHITECTURE.md atomically on mutations', () => {
    storage.repo.upsertRoadmap({
      projectName: 'Nexus Board',
      phases: [
        {
          id: 'p-1',
          title: 'Phase 1: Core',
          tasks: [
            { id: 't-1', title: 'SQLite Engine', status: 'done', archNodeId: 'SQLite' },
            { id: 't-2', title: 'MCP Server', status: 'in_progress', archNodeId: 'MCP' },
          ],
        },
      ],
    });
    storage.repo.saveArchitecture({
      title: 'Core System',
      mermaidCode: 'flowchart TD\n  MCP[MCP Server] --> SQLite[(state.db)]',
      changeSummary: 'Added core data flow',
    });

    expect(existsSync(storage.sync.snapshotPath)).toBe(true);
    expect(existsSync(storage.sync.roadmapMdPath)).toBe(true);
    expect(existsSync(storage.sync.architectureMdPath)).toBe(true);

    const snapshot = JSON.parse(readFileSync(storage.sync.snapshotPath, 'utf8')) as SnapshotDocument;
    expect(snapshot.schemaVersion).toBe(1);
    expect(snapshot.gitBranch).toBe('feat/core');
    expect(snapshot.tasks).toHaveLength(2);
    expect(snapshot.architecture?.title).toBe('Core System');

    const roadmapMd = readFileSync(storage.sync.roadmapMdPath, 'utf8');
    expect(roadmapMd).toContain('AUTO-GENERATED READ-ONLY REPORT');
    expect(roadmapMd).toContain('- [x] **t-1**: SQLite Engine `#SQLite`');
    expect(roadmapMd).toContain('- [~] **t-2**: MCP Server `#MCP`');

    const archMd = readFileSync(storage.sync.architectureMdPath, 'utf8');
    expect(archMd).toContain('```mermaid');
    expect(archMd).toContain('MCP[MCP Server] --> SQLite[(state.db)]');
  });

  it('AC-4: hydrates automatically when snapshot.json changes externally (simulating git checkout / git pull)', () => {
    storage.repo.upsertRoadmap({
      projectName: 'Branch A Project',
      phases: [
        {
          id: 'p-a',
          title: 'Branch A Phase',
          tasks: [{ id: 't-a', title: 'Old branch task' }],
        },
      ],
    });

    // Record a Branch A user_event and an active agent pointer before switching branches
    storage.repo.updateTask({ taskId: 't-a', status: 'in_progress', agentId: 'agent-old' });
    storage.repo.recordUserEvent({
      eventType: 'task_edited',
      taskId: 't-a',
      summary: 'Old branch event that must not leak',
    });

    // Simulate switching to Branch B where snapshot.json has completely different roadmap + annotations
    const branchBSnapshot: SnapshotDocument = {
      schemaVersion: 1,
      exportedAt: '2026-12-30T10:00:00.000Z',
      gitBranch: 'feat/branch-b',
      settings: {
        projectName: 'Branch B Project',
        maxRetryWarning: 4,
        stuckTaskMinutes: 20,
        agentIdleMinutes: 10,
        approvalWaitSec: 30,
      },
      phases: [
        {
          id: 'p-b',
          title: 'Branch B Phase',
          sortOrder: 0,
          createdAt: '2026-12-30T09:00:00.000Z',
        },
      ],
      tasks: [
        {
          id: 't-b',
          phaseId: 'p-b',
          title: 'Payment Webhook',
          description: 'Handle Stripe callbacks',
          status: 'needs_review',
          sortOrder: 0,
          archNodeId: 'PaymentNode',
          createdBy: 'agent',
          assigneeAgentId: 'claude-1',
          retryCount: 2,
          gitBaseline: null,
          gitSummary: null,
          startedAt: '2026-12-30T09:10:00.000Z',
          completedAt: null,
          updatedAt: '2026-12-30T09:30:00.000Z',
        },
      ],
      architecture: {
        id: 7,
        title: 'Branch B Arch',
        mermaidCode: 'flowchart TD\n  API --> PaymentNode',
        changeSummary: 'Added payment node',
        createdAt: '2026-12-30T09:20:00.000Z',
      },
      approvals: [
        {
          id: 'app-b',
          taskId: 't-b',
          summary: 'Review payment flow',
          detailOrDiff: 'Line 1: Verify signature',
          architectureVersionId: 7,
          status: 'rejected',
          feedback: 'Add idempotency key',
          annotations: [
            { targetType: 'node', targetId: 'PaymentNode', comment: 'Verify webhook HMAC' },
          ],
          createdAt: '2026-12-30T09:25:00.000Z',
          resolvedAt: '2026-12-30T09:28:00.000Z',
        },
      ],
    };

    writeFileSync(storage.sync.snapshotPath, `${JSON.stringify(branchBSnapshot, null, 2)}\n`, 'utf8');

    // Reading state automatically hydrates Branch B before returning
    const state = storage.repo.getFullDashboardState();
    expect(state.settings.projectName).toBe('Branch B Project');
    expect(state.settings.maxRetryWarning).toBe(4);
    expect(state.phases.map((p) => p.id)).toEqual(['p-b']);
    expect(state.tasks.map((t) => t.id)).toEqual(['t-b']);
    expect(state.tasks[0]?.archNodeId).toBe('PaymentNode');
    expect(state.latestArchitecture?.id).toBe(7);
    expect(state.approvals[0]?.annotations[0]?.targetId).toBe('PaymentNode');

    // Branch A stale user_events and dangling agent task pointers must be cleaned up
    expect(storage.repo.consumePendingUserEvents()).toEqual([]);
    const oldAgent = state.agents.find((a) => a.id === 'agent-old');
    expect(oldAgent?.currentTaskId).toBeNull();

    // Subsequent mutation preserves Branch B data AND Branch B gitBranch (does not revert to feat/core)
    const updated = storage.repo.updateTask({
      taskId: 't-b',
      status: 'in_progress',
      note: 'Implementing HMAC check',
    });
    expect(updated.retryCount).toBe(3);

    const exportedAfterMutation = JSON.parse(
      readFileSync(storage.sync.snapshotPath, 'utf8'),
    ) as SnapshotDocument;
    expect(exportedAfterMutation.gitBranch).toBe('feat/branch-b');

    // Hydrating detached HEAD (gitBranch: null) clears stale last_git_branch
    const detachedSnapshot: SnapshotDocument = {
      ...exportedAfterMutation,
      gitBranch: null,
      exportedAt: '2026-12-30T11:00:00.000Z',
    };
    writeFileSync(
      storage.sync.snapshotPath,
      `${JSON.stringify(detachedSnapshot, null, 2)}\n`,
      'utf8',
    );
    storage.sync.hydrateFromSnapshotIfChanged();
    expect(storage.repo.getMeta('last_git_branch')).toBeNull();
  });

  it('AC-4: hydrates cleanly on fresh clone when state.db does not exist yet', () => {
    storage.repo.upsertRoadmap({
      projectName: 'Cloned Repo',
      phases: [
        {
          id: 'p-1',
          title: 'Phase 1',
          tasks: [{ id: 't-1', title: 'Persisted Task', archNodeId: 'Core' }],
        },
      ],
    });
    const snapshotContent = readFileSync(storage.sync.snapshotPath, 'utf8');

    const freshDir = mkdtempSync(join(tmpdir(), 'nexus-board-fresh-'));
    const freshRoadmapDir = join(freshDir, '.agent-roadmap');
    try {
      const initial = openStorage(freshRoadmapDir);
      initial.close();
      rmSync(join(freshRoadmapDir, 'state.db'), { force: true });
      rmSync(join(freshRoadmapDir, 'state.db-wal'), { force: true });
      rmSync(join(freshRoadmapDir, 'state.db-shm'), { force: true });

      writeFileSync(join(freshRoadmapDir, 'snapshot.json'), snapshotContent, 'utf8');

      const clonedStorage = openStorage(freshRoadmapDir);
      try {
        const state = clonedStorage.repo.getFullDashboardState();
        expect(state.settings.projectName).toBe('Cloned Repo');
        expect(state.tasks).toHaveLength(1);
        expect(state.tasks[0]?.archNodeId).toBe('Core');
      } finally {
        clonedStorage.close();
      }
    } finally {
      rmSync(freshDir, { recursive: true, force: true });
    }
  });

  it('Edge Case: throws StorageValidationError on corrupt snapshot.json without wiping SQLite DB', () => {
    storage.repo.upsertRoadmap({
      projectName: 'Safe DB',
      phases: [
        {
          id: 'p-1',
          title: 'Safe Phase',
          tasks: [{ id: 't-safe', title: 'Must survive' }],
        },
      ],
    });

    writeFileSync(storage.sync.snapshotPath, '{corrupt json!!!', 'utf8');
    expect(() => storage.sync.hydrateFromSnapshotIfChanged()).toThrow(StorageValidationError);

    // Valid JSON that fails Zod schema validation must also throw without wiping DB
    writeFileSync(
      storage.sync.snapshotPath,
      JSON.stringify({ schemaVersion: 999, phases: 'not-an-array' }),
      'utf8',
    );
    expect(() => storage.sync.hydrateFromSnapshotIfChanged()).toThrow(StorageValidationError);

    // Existing DB rows are completely untouched
    const rawState = storage.repo.readFullDashboardStateRaw();
    expect(rawState.tasks.map((t) => t.id)).toEqual(['t-safe']);
  });
});
