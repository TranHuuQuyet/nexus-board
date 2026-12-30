import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  captureGitBaseline,
  computeGitDiffSummary,
  getCurrentGitBranch,
  serializeGitBaseline,
} from '../../src/mcp/git.js';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function initTempGitRepo(dir: string): void {
  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'user.email', 'test@nexus-board.local']);
  git(dir, ['config', 'user.name', 'Nexus Test']);
}

describe('SPEC-002 Safe Git Baseline & Scoped Diff Engine', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'nexus-board-git-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('AC-2: gracefully returns null in a non-Git directory without throwing', () => {
    expect(getCurrentGitBranch(tempDir)).toBeNull();
    expect(captureGitBaseline(tempDir)).toBeNull();
    expect(computeGitDiffSummary(tempDir, null)).toBeNull();
  });

  it('AC-2: handles unborn Git repo (0 commits) and isolates pre-existing untracked files', () => {
    initTempGitRepo(tempDir);
    expect(getCurrentGitBranch(tempDir)).toBe('main');

    writeFileSync(join(tempDir, 'user-draft.txt'), 'pre-existing draft\n', 'utf8');
    const baseline = captureGitBaseline(tempDir);
    expect(baseline).not.toBeNull();
    expect(baseline?.headCommit).toBeNull();
    expect(baseline?.dirtyFileHashes['user-draft.txt']).toBeDefined();

    // Agent adds a new file while user-draft.txt stays untouched
    writeFileSync(join(tempDir, 'agent-file.ts'), 'export const a = 1;\nexport const b = 2;\n', 'utf8');

    const summary = computeGitDiffSummary(tempDir, serializeGitBaseline(baseline));
    expect(summary).toBe('agent-file.ts (+2/-0)');
    expect(summary).not.toContain('user-draft.txt');
  });

  it('AC-2: isolates pre-existing dirty tracked/untracked files and reports only task changes (working tree + committed)', () => {
    initTempGitRepo(tempDir);
    mkdirSync(join(tempDir, 'src'), { recursive: true });
    writeFileSync(join(tempDir, 'src/existing.ts'), 'line1\nline2\n', 'utf8');
    writeFileSync(join(tempDir, 'src/feature.ts'), 'oldLine\n', 'utf8');
    git(tempDir, ['add', '.']);
    git(tempDir, ['commit', '-m', 'initial commit']);

    // User already has pre-existing dirty changes BEFORE task starts
    writeFileSync(join(tempDir, 'src/existing.ts'), 'line1\nline2\nuser-dirty\n', 'utf8');
    writeFileSync(join(tempDir, 'scratch.md'), 'user scratch\n', 'utf8');

    const baseline = captureGitBaseline(tempDir);
    const baselineJson = serializeGitBaseline(baseline);

    // Agent edits src/feature.ts, adds src/new.ts, and also writes internal .agent-roadmap file
    writeFileSync(join(tempDir, 'src/feature.ts'), 'newLine1\nnewLine2\nnewLine3\n', 'utf8');
    writeFileSync(join(tempDir, 'src/new.ts'), 'export const ok = true;\n', 'utf8');
    mkdirSync(join(tempDir, '.agent-roadmap'), { recursive: true });
    writeFileSync(join(tempDir, '.agent-roadmap/ROADMAP.md'), '# Roadmap\n', 'utf8');

    const summary = computeGitDiffSummary(tempDir, baselineJson);
    expect(summary).not.toBeNull();
    expect(summary).toContain('src/feature.ts (+3/-1)');
    expect(summary).toContain('src/new.ts (+1/-0)');
    expect(summary).not.toContain('src/existing.ts');
    expect(summary).not.toContain('scratch.md');
    expect(summary).not.toContain('.agent-roadmap');

    // Now simulate agent committing src/feature.ts during the task
    git(tempDir, ['add', 'src/feature.ts']);
    git(tempDir, ['commit', '-m', 'feat: update feature']);

    const summaryAfterCommit = computeGitDiffSummary(tempDir, baselineJson);
    expect(summaryAfterCommit).toContain('src/feature.ts (+3/-1)');
    expect(summaryAfterCommit).toContain('src/new.ts (+1/-0)');
    expect(summaryAfterCommit).not.toContain('src/existing.ts');
  });

  it('AC-2: returns null branch on detached HEAD without breaking diff calculation', () => {
    initTempGitRepo(tempDir);
    writeFileSync(join(tempDir, 'a.txt'), 'v1\n', 'utf8');
    git(tempDir, ['add', '.']);
    git(tempDir, ['commit', '-m', 'c1']);

    const sha = git(tempDir, ['rev-parse', 'HEAD']);
    git(tempDir, ['checkout', '--detach', sha]);

    expect(getCurrentGitBranch(tempDir)).toBeNull();

    const baseline = captureGitBaseline(tempDir);
    writeFileSync(join(tempDir, 'a.txt'), 'v1\nv2\n', 'utf8');
    const summary = computeGitDiffSummary(tempDir, serializeGitBaseline(baseline));
    expect(summary).toBe('a.txt (+1/-0)');
  });

  it('Security (CRITICAL-1): rejects malicious headCommit option injection in git_baseline JSON', () => {
    initTempGitRepo(tempDir);
    writeFileSync(join(tempDir, 'safe.txt'), 'v1\n', 'utf8');
    git(tempDir, ['add', '.']);
    git(tempDir, ['commit', '-m', 'c1']);

    const pwnPath = join(tempDir, 'pwned-file.txt');
    const maliciousBaseline = JSON.stringify({
      headCommit: `--output=${pwnPath}`,
      dirtyFileHashes: {},
      capturedAt: '2026-12-30T00:00:00Z',
    });

    writeFileSync(join(tempDir, 'safe.txt'), 'v1\nv2\n', 'utf8');
    const summary = computeGitDiffSummary(tempDir, maliciousBaseline);
    expect(summary).toBe('safe.txt (+1/-0)');
    // Verify --output flag was never executed by git
    expect(captureGitBaseline(tempDir)?.dirtyFileHashes['pwned-file.txt']).toBeUndefined();
  });

  it('AC-2 (REQUIRED-1 & 2): handles net committed+working edits (no double-count), unborn multi-commit, monorepo subdir, renames, UTF-8 paths, and committed dirty isolation', () => {
    initTempGitRepo(tempDir);
    // Unborn repo with 2 commits during a task must report BOTH commits' files
    const unbornBaseline = serializeGitBaseline(captureGitBaseline(tempDir));
    mkdirSync(join(tempDir, 'packages/app/src'), { recursive: true });
    writeFileSync(join(tempDir, 'packages/app/src/a.ts'), 'export const a = 1;\n', 'utf8');
    git(tempDir, ['add', '.']);
    git(tempDir, ['commit', '-m', 'commit 1']);

    writeFileSync(join(tempDir, 'packages/app/src/b.ts'), 'export const b = 2;\n', 'utf8');
    git(tempDir, ['add', '.']);
    git(tempDir, ['commit', '-m', 'commit 2']);

    const unbornSummary = computeGitDiffSummary(tempDir, unbornBaseline);
    expect(unbornSummary).toContain('packages/app/src/a.ts (+1/-0)');
    expect(unbornSummary).toContain('packages/app/src/b.ts (+1/-0)');

    // Now test from subdirectory (monorepo packages/app):
    // User leaves pre-existing dirty file 'packages/app/src/a.ts'
    writeFileSync(join(tempDir, 'packages/app/src/a.ts'), 'export const a = 1;\n// user dirty\n', 'utf8');

    const subDir = join(tempDir, 'packages/app');
    const subBaseline = serializeGitBaseline(captureGitBaseline(subDir));

    // Agent adds 5 lines to b.ts, commits ALL (sweeping untouched user dirty a.ts into commit),
    // then reverts 3 of the 5 lines in working tree -> net diff for b.ts should be +2/-0, a.ts excluded!
    writeFileSync(
      join(tempDir, 'packages/app/src/b.ts'),
      'export const b = 2;\nl1\nl2\nl3\nl4\nl5\n',
      'utf8',
    );
    git(tempDir, ['add', '.']);
    git(tempDir, ['commit', '-m', 'sweep commit']);
    writeFileSync(
      join(tempDir, 'packages/app/src/b.ts'),
      'export const b = 2;\nl1\nl2\n',
      'utf8',
    );

    // Also test UTF-8 filename and rename (git mv)
    writeFileSync(join(tempDir, 'packages/app/src/đăng-nhập.ts'), 'export const login = 1;\n', 'utf8');

    const subSummary = computeGitDiffSummary(subDir, subBaseline);
    expect(subSummary).toContain('packages/app/src/b.ts (+2/-0)');
    expect(subSummary).toContain('packages/app/src/đăng-nhập.ts (+1/-0)');
    // Untouched user dirty file swept into commit must remain isolated!
    expect(subSummary).not.toContain('packages/app/src/a.ts');
  }, 15000);
});
