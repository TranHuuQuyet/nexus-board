import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { join, relative } from 'node:path';
import { z } from 'zod';

const GIT_TIMEOUT_MS = 3000;
const MAX_SUMMARY_FILES = 10;
export const MAX_GIT_HASH_BYTES = 5 * 1024 * 1024; // 5 MiB cap for readFileSync
const GIT_EMPTY_TREE_SHA1 = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const COMMIT_SHA_REGEX = /^[0-9a-f]{40,64}$/i;

export const gitBaselineSnapshotSchema = z.object({
  headCommit: z.string().regex(COMMIT_SHA_REGEX).nullable(),
  dirtyFileHashes: z.record(z.string(), z.string()),
  capturedAt: z.string().trim().min(1),
});

export type GitBaselineSnapshot = z.infer<typeof gitBaselineSnapshotSchema>;

interface FileDiffStat {
  path: string;
  added: number;
  deleted: number;
  binary: boolean;
}

function runGit(repoDir: string, args: readonly string[], input?: string): string | null {
  try {
    return execFileSync('git', [...args], {
      cwd: repoDir,
      encoding: 'utf8',
      stdio: [input !== undefined ? 'pipe' : 'ignore', 'pipe', 'ignore'],
      input,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}

export function getGitTopLevel(repoDir: string): string | null {
  const out = runGit(repoDir, ['rev-parse', '--show-toplevel']);
  if (out === null) {
    return null;
  }
  const trimmed = out.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function isInsideGitWorkTree(repoDir: string): boolean {
  const out = runGit(repoDir, ['rev-parse', '--is-inside-work-tree']);
  return out !== null && out.trim() === 'true';
}

export function getCurrentGitBranch(repoDir: string): string | null {
  if (!isInsideGitWorkTree(repoDir)) {
    return null;
  }
  // symbolic-ref works even on unborn branches (before the very first commit)
  // and cleanly fails on detached HEAD so we return null.
  const branch = runGit(repoDir, ['symbolic-ref', '--short', 'HEAD']);
  if (branch === null) {
    return null;
  }
  const trimmed = branch.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function getHeadCommit(repoDir: string): string | null {
  const out = runGit(repoDir, ['rev-parse', '--verify', 'HEAD']);
  if (out === null) {
    return null;
  }
  const trimmed = out.trim();
  return COMMIT_SHA_REGEX.test(trimmed) ? trimmed : null;
}

function isCommitReachable(gitRoot: string, sha: string): boolean {
  if (!COMMIT_SHA_REGEX.test(sha)) {
    return false;
  }
  return runGit(gitRoot, ['cat-file', '-e', `${sha}^{commit}`]) !== null;
}

function getEmptyTreeHash(gitRoot: string): string {
  const dynamicHash = runGit(gitRoot, ['mktree'], '');
  if (dynamicHash !== null) {
    const trimmed = dynamicHash.trim();
    if (COMMIT_SHA_REGEX.test(trimmed)) {
      return trimmed;
    }
  }
  return GIT_EMPTY_TREE_SHA1;
}

interface PorcelainEntry {
  xy: string;
  path: string;
}

function parsePorcelainZ(raw: string): PorcelainEntry[] {
  const entries: PorcelainEntry[] = [];
  const tokens = raw.split('\0');

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token || token.length < 4) {
      continue;
    }
    const xy = token.slice(0, 2);
    const filePath = token.slice(3);
    entries.push({ xy, path: filePath });

    // For rename/copy entries (R or C in X or Y), the next NUL token is the original path
    if (xy.includes('R') || xy.includes('C')) {
      i += 1;
    }
  }

  return entries;
}

function hashWorkingFile(gitRoot: string, relativePath: string): string {
  const fullPath = join(gitRoot, relativePath);
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(fullPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'ENOENT' ? 'DELETED' : 'UNREADABLE';
  }
  try {
    if (stat.isSymbolicLink()) {
      return `SYMLINK:${readlinkSync(fullPath, 'utf8')}`;
    }
    if (!stat.isFile()) {
      return `NONFILE:${stat.mode}`;
    }
    if (stat.size > MAX_GIT_HASH_BYTES) {
      return `LARGE:${stat.size}:${Math.trunc(stat.mtimeMs)}`;
    }
    const buf = readFileSync(fullPath);
    return createHash('sha256').update(buf).digest('hex');
  } catch {
    return 'UNREADABLE';
  }
}

function countFileLines(gitRoot: string, relativePath: string): { lines: number; binary: boolean } {
  const fullPath = join(gitRoot, relativePath);
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(fullPath);
  } catch {
    return { lines: 0, binary: false };
  }
  try {
    if (stat.isSymbolicLink()) {
      return { lines: 1, binary: false };
    }
    if (!stat.isFile()) {
      return { lines: 0, binary: false };
    }
    if (stat.size > MAX_GIT_HASH_BYTES) {
      return { lines: 0, binary: true };
    }
    const buf = readFileSync(fullPath);
    const probeLen = Math.min(buf.length, 8192);
    for (let i = 0; i < probeLen; i += 1) {
      if (buf[i] === 0) {
        return { lines: 0, binary: true };
      }
    }
    if (buf.length === 0) {
      return { lines: 0, binary: false };
    }
    const text = buf.toString('utf8');
    const split = text.split(/\r?\n/);
    const lines = text.endsWith('\n') ? split.length - 1 : split.length;
    return { lines, binary: false };
  } catch {
    return { lines: 0, binary: false };
  }
}

function parseNumstatZOutput(raw: string | null): Map<string, FileDiffStat> {
  const stats = new Map<string, FileDiffStat>();
  if (!raw) {
    return stats;
  }

  // With --numstat --no-renames -z, each record is: "<added>\t<deleted>\t<rawUtf8Path>\0"
  for (const record of raw.split('\0')) {
    if (!record) {
      continue;
    }
    const firstTab = record.indexOf('\t');
    if (firstTab === -1) {
      continue;
    }
    const secondTab = record.indexOf('\t', firstTab + 1);
    if (secondTab === -1) {
      continue;
    }
    const addedStr = record.slice(0, firstTab);
    const deletedStr = record.slice(firstTab + 1, secondTab);
    const filePath = record.slice(secondTab + 1);
    if (!filePath) {
      continue;
    }
    if (addedStr === '-' || deletedStr === '-') {
      stats.set(filePath, { path: filePath, added: 0, deleted: 0, binary: true });
      continue;
    }
    const added = Number.parseInt(addedStr, 10);
    const deleted = Number.parseInt(deletedStr, 10);
    stats.set(filePath, {
      path: filePath,
      added: Number.isNaN(added) ? 0 : added,
      deleted: Number.isNaN(deleted) ? 0 : deleted,
      binary: false,
    });
  }

  return stats;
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

export function captureGitBaseline(repoDir: string): GitBaselineSnapshot | null {
  const gitRoot = getGitTopLevel(repoDir);
  if (!gitRoot || !isInsideGitWorkTree(gitRoot)) {
    return null;
  }

  const headCommit = getHeadCommit(gitRoot);
  const statusOut = runGit(gitRoot, ['status', '--porcelain=v1', '-z', '-uall']);
  const dirtyFileHashes: Record<string, string> = {};

  if (statusOut !== null) {
    const entries = parsePorcelainZ(statusOut);
    for (const entry of entries) {
      dirtyFileHashes[entry.path] = hashWorkingFile(gitRoot, entry.path);
    }
  }

  return {
    headCommit,
    dirtyFileHashes,
    capturedAt: new Date().toISOString(),
  };
}

export function serializeGitBaseline(snapshot: GitBaselineSnapshot | null): string | null {
  return snapshot === null ? null : JSON.stringify(snapshot);
}

export function parseGitBaseline(baselineJson: string | null): GitBaselineSnapshot | null {
  if (!baselineJson) {
    return null;
  }
  try {
    const raw: unknown = JSON.parse(baselineJson);
    const result = gitBaselineSnapshotSchema.safeParse(raw);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export function computeGitDiffSummary(
  repoDir: string,
  baselineJson: string | null,
  roadmapDir?: string,
): string | null {
  const gitRoot = getGitTopLevel(repoDir);
  if (!gitRoot || !isInsideGitWorkTree(gitRoot)) {
    return null;
  }

  const excludePrefix = normalizeExcludePrefix(gitRoot, roadmapDir);
  const isExcluded = (filePath: string): boolean =>
    filePath.startsWith('.agent-roadmap/') || filePath.startsWith(excludePrefix);

  const baseline = parseGitBaseline(baselineJson);
  const baselineHashes = baseline?.dirtyFileHashes ?? {};
  const currentHead = getHeadCommit(gitRoot);

  const mergedStats = new Map<string, FileDiffStat>();

  // 1. Compute a single net tracked diff from baseline tree directly to current working tree
  //    (eliminates double-counting committed + working edits and preserves unborn multi-commit history).
  let baseTreeRef: string | null = null;
  if (baseline?.headCommit && isCommitReachable(gitRoot, baseline.headCommit)) {
    baseTreeRef = baseline.headCommit;
  } else if (baseline && baseline.headCommit === null && currentHead !== null) {
    baseTreeRef = getEmptyTreeHash(gitRoot);
  } else if (currentHead !== null) {
    baseTreeRef = currentHead;
  }

  const trackedNetDiff =
    baseTreeRef !== null
      ? parseNumstatZOutput(
          runGit(gitRoot, ['diff', '--numstat', '--no-renames', '-z', baseTreeRef, '--']),
        )
      : parseNumstatZOutput(
          runGit(gitRoot, ['diff', '--numstat', '--no-renames', '-z', '--cached', '--']),
        );

  for (const [filePath, stat] of trackedNetDiff.entries()) {
    if (isExcluded(filePath)) {
      continue;
    }
    const currentHash = hashWorkingFile(gitRoot, filePath);
    const baselineHash = baselineHashes[filePath];
    // Isolate pre-existing dirty files even if they were swept into a commit unchanged
    if (baselineHash !== undefined && baselineHash === currentHash) {
      continue;
    }
    mergedStats.set(filePath, stat);
  }

  // 2. Include newly created untracked files not present (or modified since) baseline
  const statusOut = runGit(gitRoot, ['status', '--porcelain=v1', '-z', '-uall']);
  const workingEntries = statusOut !== null ? parsePorcelainZ(statusOut) : [];

  for (const entry of workingEntries) {
    if (isExcluded(entry.path) || mergedStats.has(entry.path)) {
      continue;
    }

    const currentHash = hashWorkingFile(gitRoot, entry.path);
    const baselineHash = baselineHashes[entry.path];
    if (baselineHash !== undefined && baselineHash === currentHash) {
      continue;
    }

    if (entry.xy === '??' && currentHash !== 'DELETED') {
      const counted = countFileLines(gitRoot, entry.path);
      mergedStats.set(entry.path, {
        path: entry.path,
        added: counted.lines,
        deleted: 0,
        binary: counted.binary,
      });
    }
  }

  const sorted = Array.from(mergedStats.values()).sort((a, b) => a.path.localeCompare(b.path));
  if (sorted.length === 0) {
    return null;
  }

  const shown = sorted.slice(0, MAX_SUMMARY_FILES).map((stat) =>
    stat.binary ? `${stat.path} (binary)` : `${stat.path} (+${stat.added}/-${stat.deleted})`,
  );

  if (sorted.length > MAX_SUMMARY_FILES) {
    shown.push(`+${sorted.length - MAX_SUMMARY_FILES} more`);
  }

  return shown.join(', ');
}
