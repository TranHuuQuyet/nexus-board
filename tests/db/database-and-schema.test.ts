import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  EntityNotFoundError,
  StorageValidationError,
  openStorage,
  type StorageInstance,
} from '../../src/db/index.js';

describe('SPEC-001 Database Initialization & Schema Validation', () => {
  let tempDir: string;
  let storage: StorageInstance;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'nexus-board-db-'));
    storage = openStorage(join(tempDir, '.agent-roadmap'));
  });

  afterEach(() => {
    storage.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('AC-2: configures SQLite WAL mode, foreign keys, busy_timeout, and creates all 8 tables', () => {
    const journalRow = storage.db.prepare('PRAGMA journal_mode;').get() as {
      journal_mode: string;
    };
    const fkRow = storage.db.prepare('PRAGMA foreign_keys;').get() as {
      foreign_keys: number;
    };
    const busyRow = storage.db.prepare('PRAGMA busy_timeout;').get() as {
      timeout: number;
    };

    expect(journalRow.journal_mode.toLowerCase()).toBe('wal');
    expect(fkRow.foreign_keys).toBe(1);
    expect(busyRow.timeout).toBe(5000);

    const tables = storage.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>;
    const tableNames = tables.map((t) => t.name).sort();

    expect(tableNames).toEqual([
      'agents',
      'approvals',
      'architecture_versions',
      'phases',
      'project_meta',
      'task_logs',
      'tasks',
      'user_events',
    ]);
  });

  it('AC-1: rejects empty or whitespace-only inputs with StorageValidationError', () => {
    expect(() =>
      storage.repo.upsertRoadmap({
        projectName: '   ',
        phases: [{ id: 'p-1', title: 'Phase 1', tasks: [] }],
      }),
    ).toThrow(StorageValidationError);

    expect(() =>
      storage.repo.upsertRoadmap({
        phases: [],
      }),
    ).toThrow(StorageValidationError);

    expect(() =>
      storage.repo.upsertRoadmap({
        phases: [
          {
            id: 'p-1',
            title: 'Phase 1',
            tasks: [{ id: 't-1', title: '   ' }],
          },
        ],
      }),
    ).toThrow(StorageValidationError);

    expect(() =>
      storage.repo.saveArchitecture({
        title: 'Arch',
        mermaidCode: '   ',
      }),
    ).toThrow(StorageValidationError);

    expect(() =>
      storage.repo.recordUserEvent({
        eventType: 'task_created',
        summary: '',
      }),
    ).toThrow(StorageValidationError);
  });

  it('AC-1: throws EntityNotFoundError when mutating missing entities', () => {
    expect(() =>
      storage.repo.updateTask({
        taskId: 'does-not-exist',
        status: 'in_progress',
      }),
    ).toThrow(EntityNotFoundError);

    expect(() =>
      storage.repo.createApproval({
        taskId: 'missing-task',
        summary: 'Approve design',
      }),
    ).toThrow(EntityNotFoundError);

    expect(() =>
      storage.repo.resolveApproval({
        approvalId: 'missing-approval',
        status: 'approved',
        annotations: [],
      }),
    ).toThrow(EntityNotFoundError);

    expect(() => storage.repo.getTaskDetail('missing-task')).toThrow(EntityNotFoundError);

    storage.repo.upsertRoadmap({
      phases: [{ id: 'p-1', title: 'P1', tasks: [{ id: 't-1', title: 'T1' }] }],
    });

    expect(() =>
      storage.repo.createApproval({
        taskId: 't-1',
        summary: 'Approve arch',
        architectureVersionId: 9999,
      }),
    ).toThrow(EntityNotFoundError);
  });

  it('AC-1: rejects duplicate phase/task IDs in upsertRoadmap and supports updateSettings & getApproval', () => {
    expect(() =>
      storage.repo.upsertRoadmap({
        phases: [
          { id: 'p-dup', title: 'Phase A', tasks: [] },
          { id: 'p-dup', title: 'Phase B', tasks: [] },
        ],
      }),
    ).toThrow(StorageValidationError);

    expect(() =>
      storage.repo.upsertRoadmap({
        phases: [
          {
            id: 'p-1',
            title: 'Phase 1',
            tasks: [
              { id: 't-dup', title: 'First' },
              { id: 't-dup', title: 'Second' },
            ],
          },
        ],
      }),
    ).toThrow(StorageValidationError);

    const updated = storage.repo.updateSettings({
      projectName: 'Renamed Board',
      maxRetryWarning: 5,
      approvalWaitSec: 30,
    });
    expect(updated.projectName).toBe('Renamed Board');
    expect(updated.maxRetryWarning).toBe(5);
    expect(updated.approvalWaitSec).toBe(30);
    expect(storage.repo.getSettings().projectName).toBe('Renamed Board');

    expect(storage.repo.getApproval('non-existent')).toBeNull();
  });
});
