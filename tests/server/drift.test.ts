import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TaskModel } from '../../src/db/index.js';
import { detectCodeDrift, parseGitSummaryPaths } from '../../src/server/drift.js';

function git(cwd: string, args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

function makeTask(overrides: Partial<TaskModel>): TaskModel {
  return {
    id: 't-1',
    phaseId: 'p-1',
    title: 'Sample Task',
    description: null,
    status: 'done',
    sortOrder: 0,
    archNodeId: null,
    createdBy: 'agent',
    assigneeAgentId: null,
    retryCount: 0,
    gitBaseline: null,
    gitSummary: null,
    startedAt: null,
    completedAt: '2026-12-30T10:00:00Z',
    updatedAt: '2026-12-30T10:00:00Z',
    ...overrides,
  };
}

describe('SPEC-003 Code Drift Detector', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'nexus-board-drift-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('parses file paths from formatted git_summary strings', () => {
    expect(parseGitSummaryPaths(null)).toEqual([]);
    expect(parseGitSummaryPaths('src/auth.ts (+85/-4), logo.png (binary), +3 more')).toEqual([
      'src/auth.ts',
      'logo.png',
    ]);
  });

  it('returns empty drift report in a non-Git directory', () => {
    const report = detectCodeDrift(tempDir, [
      makeTask({ id: 't-1', status: 'done', archNodeId: 'AuthAPI', gitSummary: 'src/auth.ts (+10/-0)' }),
    ]);
    expect(report).toEqual({ driftedTasks: {}, driftedArchNodeIds: [] });
  });

  it('AC-3: detects unmapped working-tree modifications on done tasks and ignores active in_progress nodes', () => {
    git(tempDir, ['init', '-b', 'main']);
    git(tempDir, ['config', 'user.email', 'test@nexus.local']);
    git(tempDir, ['config', 'user.name', 'Tester']);
    mkdirSync(join(tempDir, 'src'), { recursive: true });
    writeFileSync(join(tempDir, 'src/auth.ts'), 'export const auth = 1;\n', 'utf8');
    writeFileSync(join(tempDir, 'src/billing.ts'), 'export const bill = 1;\n', 'utf8');
    git(tempDir, ['add', '.']);
    git(tempDir, ['commit', '-m', 'init']);

    const doneAuth = makeTask({
      id: 't-auth',
      status: 'done',
      archNodeId: 'AuthAPI',
      gitSummary: 'src/auth.ts (+1/-0)',
    });
    const doneBilling = makeTask({
      id: 't-bill-done',
      status: 'done',
      archNodeId: 'BillingAPI',
      gitSummary: 'src/billing.ts (+1/-0)',
    });
    const activeBilling = makeTask({
      id: 't-bill-wip',
      status: 'in_progress',
      archNodeId: 'BillingAPI',
      completedAt: null,
    });

    // Clean working tree -> no drift
    expect(detectCodeDrift(tempDir, [doneAuth, doneBilling, activeBilling])).toEqual({
      driftedTasks: {},
      driftedArchNodeIds: [],
    });

    // User manually edits BOTH src/auth.ts (no active task on AuthAPI) and src/billing.ts (BillingAPI has active task)
    writeFileSync(join(tempDir, 'src/auth.ts'), 'export const auth = 2;\n', 'utf8');
    writeFileSync(join(tempDir, 'src/billing.ts'), 'export const bill = 2;\n', 'utf8');

    const report = detectCodeDrift(tempDir, [doneAuth, doneBilling, activeBilling]);
    expect(report.driftedTasks).toEqual({ 't-auth': ['src/auth.ts'] });
    expect(report.driftedArchNodeIds).toEqual(['AuthAPI']);
  });
});
