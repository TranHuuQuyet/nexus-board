import { execFileSync } from 'node:child_process';
import { relative } from 'node:path';
import type { TaskModel } from '../db/index.js';
import { getGitTopLevel } from '../mcp/git.js';

const GIT_TIMEOUT_MS = 3000;

export interface CodeDriftReport {
  driftedTasks: Record<string, string[]>;
  driftedArchNodeIds: string[];
}

export function parseGitSummaryPaths(gitSummary: string | null): string[] {
  if (!gitSummary || gitSummary.trim().length === 0) {
    return [];
  }

  const paths: string[] = [];
  for (const part of gitSummary.split(',')) {
    const trimmed = part.trim();
    if (!trimmed || /^\+\d+\s+more$/i.test(trimmed)) {
      continue;
    }
    // Strip trailing "(+12/-3)" or "(binary)" stat suffix
    const cleaned = trimmed.replace(/\s+\((?:\+\d+\/-\d+|binary)\)$/, '').trim();
    if (cleaned.length > 0) {
      paths.push(cleaned);
    }
  }

  return paths;
}

function normalizeExcludePrefix(gitRoot: string, roadmapDir?: string): string {
  if (!roadmapDir) {
    return '.agent-roadmap/';
  }
  const rel = relative(gitRoot, roadmapDir).replace(/\\/g, '/');
  if (!rel || rel.startsWith('..') || rel.startsWith('/')) {
    return '.agent-roadmap/';
  }
  return rel.endsWith('/') ? rel : `${rel}/`;
}

function getWorkingDirtyPaths(repoDir: string, roadmapDir?: string): Set<string> {
  const gitRoot = getGitTopLevel(repoDir);
  if (!gitRoot) {
    return new Set();
  }

  const excludePrefix = normalizeExcludePrefix(gitRoot, roadmapDir);
  const isExcluded = (filePath: string): boolean =>
    filePath.startsWith('.agent-roadmap/') || filePath.startsWith(excludePrefix);

  let raw: string;
  try {
    raw = execFileSync('git', ['status', '--porcelain=v1', '-z', '-uall'], {
      cwd: gitRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
    });
  } catch {
    return new Set();
  }

  const dirty = new Set<string>();
  const tokens = raw.split('\0');
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token || token.length < 4) {
      continue;
    }
    const xy = token.slice(0, 2);
    const filePath = token.slice(3);
    if (!isExcluded(filePath)) {
      dirty.add(filePath);
    }
    if (xy.includes('R') || xy.includes('C')) {
      const origPath = tokens[i + 1];
      if (origPath && !isExcluded(origPath)) {
        dirty.add(origPath);
      }
      i += 1;
    }
  }

  return dirty;
}

export function detectCodeDrift(
  repoDir: string,
  tasks: readonly TaskModel[],
  roadmapDir?: string,
): CodeDriftReport {
  const doneTasksWithSummary = tasks.filter(
    (task) => task.status === 'done' && task.gitSummary !== null && task.gitSummary.trim().length > 0,
  );
  if (doneTasksWithSummary.length === 0) {
    return { driftedTasks: {}, driftedArchNodeIds: [] };
  }

  const dirtyPaths = getWorkingDirtyPaths(repoDir, roadmapDir);
  if (dirtyPaths.size === 0) {
    return { driftedTasks: {}, driftedArchNodeIds: [] };
  }

  const inProgressFiles = new Set<string>();
  const inProgressArchNodes = new Set<string>();
  for (const task of tasks) {
    if (task.status === 'in_progress') {
      if (task.archNodeId) {
        inProgressArchNodes.add(task.archNodeId);
      }
      for (const filePath of parseGitSummaryPaths(task.gitSummary)) {
        inProgressFiles.add(filePath);
      }
    }
  }

  const driftedTasks: Record<string, string[]> = {};
  const driftedNodeSet = new Set<string>();

  for (const task of doneTasksWithSummary) {
    if (task.archNodeId && inProgressArchNodes.has(task.archNodeId)) {
      continue;
    }
    const taskFiles = parseGitSummaryPaths(task.gitSummary);
    const drifted = taskFiles.filter(
      (filePath) => dirtyPaths.has(filePath) && !inProgressFiles.has(filePath),
    );
    if (drifted.length > 0) {
      driftedTasks[task.id] = drifted;
      if (task.archNodeId) {
        driftedNodeSet.add(task.archNodeId);
      }
    }
  }

  return {
    driftedTasks,
    driftedArchNodeIds: Array.from(driftedNodeSet).sort(),
  };
}
