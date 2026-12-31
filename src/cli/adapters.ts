import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  rmdirSync,
  unlinkSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { atomicWriteFile, openStorage } from '../db/index.js';
import { getCurrentGitBranch } from '../mcp/git.js';
import { stopWebDaemon } from './daemon.js';

export const ALL_IDE_ADAPTERS = ['claude', 'cursor', 'antigravity'] as const;
export const ideAdapterIdSchema = z.enum(ALL_IDE_ADAPTERS);
export type IdeAdapterId = z.infer<typeof ideAdapterIdSchema>;

export const INIT_MANIFEST_FILENAME = 'init-manifest.json';
const BACKUPS_DIRNAME = 'backups';
const GITIGNORE_START_MARKER = '# >>> nexus-board';
const GITIGNORE_END_MARKER = '# <<< nexus-board';
const MCP_SERVER_KEY = 'nexus-board';
const DEFAULT_MCP_COMMAND = 'npx';
const DEFAULT_MCP_ARGS: readonly string[] = ['--yes', 'nexus-board', 'mcp', '--dir', '.'];
const DEFAULT_HOOK_STOP_COMMAND = 'npx --yes nexus-board hook-stop --dir .';

export class CliConfigError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'CliConfigError';
  }
}

export interface PlannedAction {
  action: 'create' | 'merge_json' | 'append_gitignore' | 'init_storage';
  targetPath: string;
  detail: string;
}

const modifiedJsonRecordSchema = z.object({
  path: z.string().min(1),
  kind: z.enum(['mcp_json', 'claude_settings']),
  backupPath: z.string().min(1).nullable(),
});

export const initManifestSchema = z.object({
  version: z.literal(1),
  createdAt: z.string().min(1),
  agents: z.array(ideAdapterIdSchema),
  createdFiles: z.array(z.string().min(1)),
  createdDirs: z.array(z.string().min(1)),
  modifiedJsonFiles: z.array(modifiedJsonRecordSchema),
  gitignoreModified: z.boolean(),
  gitignoreCreated: z.boolean(),
});

export type InitManifest = z.infer<typeof initManifestSchema>;

export interface InitOptions {
  repoDir: string;
  agents: readonly IdeAdapterId[];
  dryRun?: boolean;
  mcpCommand?: string;
  mcpArgs?: readonly string[];
  hookStopCommand?: string;
}

export interface InitResult {
  dryRun: boolean;
  actions: PlannedAction[];
  roadmapDir: string;
}

export interface CleanResult {
  stoppedDaemon: boolean;
  removedPaths: string[];
  restoredPaths: string[];
  alreadyClean: boolean;
}

type JsonObject = Record<string, unknown>;

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resolveSafeRepoPath(repoDir: string, relPath: string): string | null {
  if (relPath.includes('\0') || isAbsolute(relPath)) {
    return null;
  }
  const absRepo = resolve(repoDir);
  const absTarget = resolve(absRepo, relPath);
  const rel = relative(absRepo, absTarget);
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return null;
  }

  let realRepoDir: string;
  try {
    realRepoDir = realpathSync(absRepo);
  } catch {
    return null;
  }

  // Walk every existing segment from repoDir -> absTarget and reject any symlink
  // or canonical realpath that resolves outside realRepoDir.
  let cursor = absRepo;
  for (const segment of rel.split(/[\\/]+/)) {
    if (!segment || segment === '.') {
      continue;
    }
    cursor = join(cursor, segment);
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(cursor);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        break;
      }
      return null;
    }
    if (stat.isSymbolicLink()) {
      return null;
    }
    try {
      const realCursor = realpathSync(cursor);
      const realRel = relative(realRepoDir, realCursor);
      if (
        realRel === '' ||
        realRel === '..' ||
        realRel.startsWith(`..${sep}`) ||
        isAbsolute(realRel)
      ) {
        return null;
      }
    } catch {
      return null;
    }
  }

  return absTarget;
}

function assertSafeRepoPath(repoDir: string, relPath: string): string {
  const safePath = resolveSafeRepoPath(repoDir, relPath);
  if (!safePath) {
    throw new CliConfigError(
      `Refusing to access symlinked or unsafe path "${relPath}" outside repository root.`,
    );
  }
  return safePath;
}

export function parseAgentsFlag(raw?: string): IdeAdapterId[] {
  if (raw === undefined || raw.trim() === '') {
    return [...ALL_IDE_ADAPTERS];
  }
  const parts = raw
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0);

  if (parts.length === 0) {
    throw new CliConfigError(
      `Invalid --agents value. Expected comma-separated list from: ${ALL_IDE_ADAPTERS.join(', ')}`,
    );
  }

  const unique: IdeAdapterId[] = [];
  for (const part of parts) {
    const parsed = ideAdapterIdSchema.safeParse(part);
    if (!parsed.success) {
      throw new CliConfigError(
        `Unsupported agent adapter "${part}". Allowed values: ${ALL_IDE_ADAPTERS.join(', ')}`,
      );
    }
    if (!unique.includes(parsed.data)) {
      unique.push(parsed.data);
    }
  }
  return unique;
}

// Keep all generated skill/rule templates strictly < 35 lines with the "Invisible for trivial tasks" protocol
export function buildClaudeSkillContent(): string {
  return [
    '---',
    'name: nexus-board',
    'description: Use Nexus Board Living Architecture & Roadmap MCP ONLY for multi-step features (3+ steps), architecture changes, or multi-agent work.',
    '---',
    '# Nexus Board Protocol (Invisible for Trivial Tasks)',
    '',
    '## When NOT to Call (Zero-Overhead Mode)',
    '- Do NOT call Nexus Board MCP tools for Q&A, explanations, or small 1-2 file fixes/refactors.',
    '',
    '## When to Call',
    '- Multi-step features (>= 3 steps), architecture changes, multi-agent coordination, or explicit user request.',
    '',
    '## Compact Workflow',
    '1. Call `roadmap_get` to inspect active tasks, pending user updates, and Dashboard URL.',
    '2. Call `architecture_update` with a concise Mermaid flowchart (<= 12 high-level nodes, clean IDs).',
    '3. Call `roadmap_upsert` linking each task to its `archNodeId`.',
    '4. Call `task_update` (`in_progress` before coding, `done` after verification) to record Git diff summaries.',
    '5. Call `request_milestone_approval` ONLY for major plans, architecture changes, or phase sign-off.',
    '',
    '## CLI Fallback (If MCP Not Connected)',
    '- If MCP tools are unavailable in this session, run `npx nexus-board call <tool> \'<json>\'` (or `--stdin` for multiline Mermaid).',
    '',
  ].join('\n');
}

export function buildCursorRuleContent(): string {
  return [
    '---',
    'description: Nexus Board Living Architecture & Roadmap MCP — use ONLY for multi-step features (3+ steps), architecture changes, or multi-agent work.',
    'alwaysApply: false',
    '---',
    '# Nexus Board Protocol (Invisible for Trivial Tasks)',
    '',
    '## When NOT to Call (Zero-Overhead Mode)',
    '- Do NOT call Nexus Board MCP tools for Q&A, explanations, or small 1-2 file fixes/refactors.',
    '',
    '## When to Call',
    '- Multi-step features (>= 3 steps), architecture changes, multi-agent coordination, or explicit user request.',
    '',
    '## Compact Workflow',
    '1. Call `roadmap_get` to inspect active tasks, user updates, and Dashboard URL.',
    '2. Call `architecture_update` with a concise Mermaid flowchart (<= 12 high-level nodes).',
    '3. Call `roadmap_upsert` linking tasks to diagram `archNodeId`s.',
    '4. Call `task_update` (`in_progress` / `done`) so Dashboard tracks Git diffs and live node status.',
    '5. Call `request_milestone_approval` ONLY for major plans, architecture reviews, or phase sign-off.',
    '',
    '## CLI Fallback (If MCP Not Connected)',
    '- If MCP tools are unavailable in this session, run `npx nexus-board call <tool> \'<json>\'` (or `--stdin` for multiline Mermaid).',
    '',
  ].join('\n');
}

export function buildAntigravitySkillContent(): string {
  return [
    '---',
    'name: nexus-board',
    'description: Use Nexus Board Living Architecture & Roadmap MCP ONLY for multi-step features (3+ steps), architecture changes, or multi-agent work.',
    '---',
    '# Nexus Board Protocol (Invisible for Trivial Tasks)',
    '',
    '## When NOT to Call (Zero-Overhead Mode)',
    '- Do NOT call Nexus Board MCP tools for Q&A, explanations, or small 1-2 file fixes/refactors.',
    '',
    '## When to Call',
    '- Multi-step features (>= 3 steps), architecture changes, multi-agent coordination, or explicit user request.',
    '',
    '## Compact Workflow',
    '1. Call `roadmap_get` to read compact status, user updates, and Dashboard URL.',
    '2. Call `architecture_update` with a concise Mermaid flowchart (<= 12 high-level nodes).',
    '3. Call `roadmap_upsert` linking tasks via `archNodeId`.',
    '4. Call `task_update` (`in_progress` / `done`) to record scoped Git diffs and heartbeat.',
    '5. Call `request_milestone_approval` ONLY for major plans, architecture reviews, or phase sign-off.',
    '',
    '## CLI Fallback (If MCP Not Connected)',
    '- If MCP tools are unavailable in this session, run `npx nexus-board call <tool> \'<json>\'` (or `--stdin` for multiline Mermaid).',
    '',
  ].join('\n');
}

function buildGitignoreBlock(): string {
  return [
    GITIGNORE_START_MARKER,
    '.agent-roadmap/state.db*',
    '.agent-roadmap/server.json',
    '.agent-roadmap/server.lock',
    GITIGNORE_END_MARKER,
  ].join('\n');
}

function readExistingJsonObject(absPath: string, relPath: string): JsonObject {
  const raw = readFileSync(absPath, 'utf8').trim();
  if (raw.length === 0) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new CliConfigError(
      `Existing JSON file "${relPath}" is malformed (${detail}). Please fix it before running nexus-board init.`,
    );
  }
  if (!isPlainObject(parsed)) {
    throw new CliConfigError(
      `Existing JSON file "${relPath}" must contain a top-level JSON object.`,
    );
  }
  return parsed;
}

function validateMcpJsonContainer(obj: JsonObject, relPath: string): void {
  if ('mcpServers' in obj && obj['mcpServers'] !== undefined && !isPlainObject(obj['mcpServers'])) {
    throw new CliConfigError(`"${relPath}" has a non-object "mcpServers" field.`);
  }
}

function validateClaudeSettingsContainer(obj: JsonObject, relPath: string): void {
  if ('hooks' in obj && obj['hooks'] !== undefined) {
    if (!isPlainObject(obj['hooks'])) {
      throw new CliConfigError(`"${relPath}" has a non-object "hooks" field.`);
    }
    const stopHooks = obj['hooks']['Stop'];
    if (stopHooks !== undefined && !Array.isArray(stopHooks)) {
      throw new CliConfigError(`"${relPath}" has a non-array "hooks.Stop" field.`);
    }
  }
}

function isNexusStopHookEntry(item: unknown): boolean {
  if (!isPlainObject(item)) {
    return false;
  }
  if (typeof item['command'] === 'string') {
    return item['command'].includes('nexus-board') && item['command'].includes('hook-stop');
  }
  return false;
}

function hasNexusStopHook(stopList: readonly unknown[]): boolean {
  for (const wrapper of stopList) {
    if (isNexusStopHookEntry(wrapper)) {
      return true;
    }
    if (isPlainObject(wrapper) && Array.isArray(wrapper['hooks'])) {
      if (wrapper['hooks'].some(isNexusStopHookEntry)) {
        return true;
      }
    }
  }
  return false;
}

function removeNexusStopHooks(stopList: readonly unknown[]): {
  remaining: unknown[];
  removed: boolean;
} {
  const remaining: unknown[] = [];
  let removed = false;
  for (const wrapper of stopList) {
    if (isNexusStopHookEntry(wrapper)) {
      removed = true;
      continue;
    }
    if (isPlainObject(wrapper) && Array.isArray(wrapper['hooks'])) {
      const inner = wrapper['hooks'];
      const filteredInner = inner.filter((item) => !isNexusStopHookEntry(item));
      if (filteredInner.length === inner.length) {
        // Unrelated wrapper (including pre-existing empty wrapper): preserve untouched
        remaining.push(wrapper);
      } else {
        removed = true;
        if (filteredInner.length > 0) {
          remaining.push({ ...wrapper, hooks: filteredInner });
        }
      }
      continue;
    }
    remaining.push(wrapper);
  }
  return { remaining, removed };
}

function backupFileNameForRelPath(relPath: string): string {
  return `${relPath.replace(/[\\/]/g, '__')}.bak`;
}

function trackCreatedParentDirs(
  repoDir: string,
  targetRelPath: string,
  createdDirs: Set<string>,
): void {
  const absRepo = resolve(repoDir);
  let curDir = dirname(resolve(absRepo, targetRelPath));
  const missingDirs: string[] = [];

  while (curDir !== absRepo && curDir.startsWith(`${absRepo}${sep}`)) {
    if (!existsSync(curDir)) {
      missingDirs.push(relative(absRepo, curDir));
    }
    curDir = dirname(curDir);
  }

  for (const relDir of missingDirs) {
    createdDirs.add(relDir);
  }
}

function upsertGitignoreContent(existingContent: string): string {
  const block = buildGitignoreBlock();
  const startIdx = existingContent.indexOf(GITIGNORE_START_MARKER);
  const endIdx = existingContent.indexOf(GITIGNORE_END_MARKER);

  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = existingContent.slice(0, startIdx).replace(/\s*$/, '');
    const after = existingContent
      .slice(endIdx + GITIGNORE_END_MARKER.length)
      .replace(/^\r?\n+/, '')
      .replace(/\s*$/, '');
    const parts = [before, block, after].filter((segment) => segment.length > 0);
    return `${parts.join('\n\n')}\n`;
  }

  const trimmed = existingContent.replace(/\s*$/, '');
  if (trimmed.length === 0) {
    return `${block}\n`;
  }
  return `${trimmed}\n\n${block}\n`;
}

function stripGitignoreBlock(existingContent: string): { content: string; changed: boolean } {
  const startIdx = existingContent.indexOf(GITIGNORE_START_MARKER);
  const endIdx = existingContent.indexOf(GITIGNORE_END_MARKER);
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    return { content: existingContent, changed: false };
  }

  const before = existingContent.slice(0, startIdx).replace(/[ \t]*\r?\n?$/, '');
  const after = existingContent
    .slice(endIdx + GITIGNORE_END_MARKER.length)
    .replace(/^\r?\n+/, '');

  if (before.length === 0 && after.length === 0) {
    return { content: '', changed: true };
  }
  if (before.length === 0) {
    return { content: `${after.replace(/\s*$/, '')}\n`, changed: true };
  }
  if (after.length === 0) {
    return { content: `${before.replace(/\s*$/, '')}\n`, changed: true };
  }
  return { content: `${before}\n\n${after.replace(/\s*$/, '')}\n`, changed: true };
}

interface AdapterPlan {
  jsonTargets: Array<{ relPath: string; kind: 'mcp_json' | 'claude_settings' }>;
  skillFiles: Array<{ relPath: string; content: string }>;
}

function buildAdapterPlan(agents: readonly IdeAdapterId[]): AdapterPlan {
  const jsonTargetsMap = new Map<string, 'mcp_json' | 'claude_settings'>();
  const skillFiles: Array<{ relPath: string; content: string }> = [];

  for (const adapter of agents) {
    if (adapter === 'claude') {
      jsonTargetsMap.set('.mcp.json', 'mcp_json');
      jsonTargetsMap.set('.claude/settings.json', 'claude_settings');
      skillFiles.push({
        relPath: '.claude/skills/nexus-board/SKILL.md',
        content: buildClaudeSkillContent(),
      });
    } else if (adapter === 'cursor') {
      jsonTargetsMap.set('.cursor/mcp.json', 'mcp_json');
      skillFiles.push({
        relPath: '.cursor/rules/nexus-board.mdc',
        content: buildCursorRuleContent(),
      });
    } else if (adapter === 'antigravity') {
      jsonTargetsMap.set('.mcp.json', 'mcp_json');
      skillFiles.push({
        relPath: '.agents/skills/nexus-board/SKILL.md',
        content: buildAntigravitySkillContent(),
      });
    }
  }

  return {
    jsonTargets: Array.from(jsonTargetsMap.entries()).map(([relPath, kind]) => ({
      relPath,
      kind,
    })),
    skillFiles,
  };
}

function readExistingManifest(roadmapDir: string): InitManifest | null {
  const manifestPath = join(roadmapDir, INIT_MANIFEST_FILENAME);
  if (!existsSync(manifestPath)) {
    return null;
  }
  try {
    const raw: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const parsed = initManifestSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function runInit(options: InitOptions): InitResult {
  const repoDir = resolve(options.repoDir);
  const roadmapDir = join(repoDir, '.agent-roadmap');
  const dryRun = options.dryRun === true;
  const mcpCommand = options.mcpCommand ?? DEFAULT_MCP_COMMAND;
  const mcpArgs = options.mcpArgs ? [...options.mcpArgs] : [...DEFAULT_MCP_ARGS];
  const hookStopCommand = options.hookStopCommand ?? DEFAULT_HOOK_STOP_COMMAND;

  const plan = buildAdapterPlan(options.agents);
  const actions: PlannedAction[] = [];

  // Preflight 1: verify no target path, .agent-roadmap child, backup path, or ancestor directory is a symlink / escapes repoDir
  assertSafeRepoPath(repoDir, '.agent-roadmap');
  for (const internalRel of [
    join('.agent-roadmap', INIT_MANIFEST_FILENAME),
    join('.agent-roadmap', 'state.db'),
    join('.agent-roadmap', 'state.db-wal'),
    join('.agent-roadmap', 'state.db-shm'),
    join('.agent-roadmap', 'snapshot.json'),
    join('.agent-roadmap', 'ROADMAP.md'),
    join('.agent-roadmap', 'ARCHITECTURE.md'),
    join('.agent-roadmap', BACKUPS_DIRNAME),
  ]) {
    assertSafeRepoPath(repoDir, internalRel);
  }
  const gitignorePath = assertSafeRepoPath(repoDir, '.gitignore');
  for (const target of plan.jsonTargets) {
    assertSafeRepoPath(repoDir, target.relPath);
    assertSafeRepoPath(
      repoDir,
      join('.agent-roadmap', BACKUPS_DIRNAME, backupFileNameForRelPath(target.relPath)),
    );
  }
  for (const skill of plan.skillFiles) {
    assertSafeRepoPath(repoDir, skill.relPath);
  }

  // Preflight 2: validate all existing target JSON files BEFORE touching the filesystem
  const parsedExistingJson = new Map<string, JsonObject>();
  for (const target of plan.jsonTargets) {
    const absPath = join(repoDir, target.relPath);
    if (existsSync(absPath)) {
      const obj = readExistingJsonObject(absPath, target.relPath);
      if (target.kind === 'mcp_json') {
        validateMcpJsonContainer(obj, target.relPath);
      } else {
        validateClaudeSettingsContainer(obj, target.relPath);
      }
      parsedExistingJson.set(target.relPath, obj);
    }
  }

  actions.push({
    action: 'init_storage',
    targetPath: '.agent-roadmap/',
    detail: 'Initialize SQLite WAL database, snapshot.json, ROADMAP.md, and ARCHITECTURE.md',
  });

  actions.push({
    action: 'append_gitignore',
    targetPath: '.gitignore',
    detail: existsSync(gitignorePath)
      ? 'Ensure nexus-board ignore block exists in .gitignore'
      : 'Create .gitignore with nexus-board ignore block',
  });

  for (const target of plan.jsonTargets) {
    const absPath = join(repoDir, target.relPath);
    actions.push({
      action: existsSync(absPath) ? 'merge_json' : 'create',
      targetPath: target.relPath,
      detail:
        target.kind === 'mcp_json'
          ? `Configure mcpServers["${MCP_SERVER_KEY}"]`
          : 'Configure Claude Code Stop hook for instant agent idle sync',
    });
  }

  for (const skill of plan.skillFiles) {
    actions.push({
      action: 'create',
      targetPath: skill.relPath,
      detail: 'Write concise (< 35 lines) Nexus Board Invisible-Mode protocol',
    });
  }

  if (dryRun) {
    return { dryRun: true, actions, roadmapDir };
  }

  // Load previous manifest (if re-running init) so original backups and creation flags are preserved
  const existingManifest = readExistingManifest(roadmapDir);
  const createdFiles = new Set<string>(existingManifest?.createdFiles ?? []);
  const createdDirs = new Set<string>(existingManifest?.createdDirs ?? []);
  const modifiedJsonMap = new Map<
    string,
    { path: string; kind: 'mcp_json' | 'claude_settings'; backupPath: string | null }
  >();
  for (const mod of existingManifest?.modifiedJsonFiles ?? []) {
    modifiedJsonMap.set(mod.path, mod);
  }
  const agentsSet = new Set<IdeAdapterId>(existingManifest?.agents ?? []);
  for (const a of options.agents) {
    agentsSet.add(a);
  }

  // 1. Initialize .agent-roadmap storage and generate initial snapshot + markdown artifacts
  const storage = openStorage(roadmapDir, {
    getCurrentGitBranch: () => getCurrentGitBranch(repoDir),
  });
  try {
    storage.sync.exportArtifacts({ gitBranch: getCurrentGitBranch(repoDir) });
  } finally {
    storage.close();
  }

  // 2. Update .gitignore idempotently
  const gitignoreExistedBefore = existsSync(gitignorePath);
  const gitignoreCreated =
    existingManifest !== null ? existingManifest.gitignoreCreated : !gitignoreExistedBefore;
  const currentGitignore = gitignoreExistedBefore ? readFileSync(gitignorePath, 'utf8') : '';
  const nextGitignore = upsertGitignoreContent(currentGitignore);
  atomicWriteFile(gitignorePath, nextGitignore);

  // 3. Merge JSON config files safely with one-time original backup preservation
  const backupsDir = join(roadmapDir, BACKUPS_DIRNAME);
  for (const target of plan.jsonTargets) {
    const absPath = join(repoDir, target.relPath);
    const existed = existsSync(absPath);

    if (!existed) {
      trackCreatedParentDirs(repoDir, target.relPath, createdDirs);
      createdFiles.add(target.relPath);
    } else if (!createdFiles.has(target.relPath)) {
      // Pre-existing user file: back up ONLY if no backup exists yet from an earlier init
      const existingRecord = modifiedJsonMap.get(target.relPath);
      if (!existingRecord) {
        mkdirSync(backupsDir, { recursive: true });
        const backupRel = join('.agent-roadmap', BACKUPS_DIRNAME, backupFileNameForRelPath(target.relPath));
        const backupAbs = join(repoDir, backupRel);
        if (!existsSync(backupAbs)) {
          copyFileSync(absPath, backupAbs);
        }
        modifiedJsonMap.set(target.relPath, {
          path: target.relPath,
          kind: target.kind,
          backupPath: backupRel,
        });
      }
    }

    const baseObj = parsedExistingJson.get(target.relPath) ?? {};
    const nextObj: JsonObject = { ...baseObj };

    if (target.kind === 'mcp_json') {
      const existingServers = isPlainObject(nextObj['mcpServers']) ? nextObj['mcpServers'] : {};
      nextObj['mcpServers'] = {
        ...existingServers,
        [MCP_SERVER_KEY]: {
          command: mcpCommand,
          args: mcpArgs,
        },
      };
    } else {
      const existingHooks = isPlainObject(nextObj['hooks']) ? { ...nextObj['hooks'] } : {};
      const existingStop = Array.isArray(existingHooks['Stop']) ? [...existingHooks['Stop']] : [];
      if (!hasNexusStopHook(existingStop)) {
        existingStop.push({
          hooks: [
            {
              type: 'command',
              command: hookStopCommand,
            },
          ],
        });
      }
      existingHooks['Stop'] = existingStop;
      nextObj['hooks'] = existingHooks;
    }

    atomicWriteFile(absPath, `${JSON.stringify(nextObj, null, 2)}\n`);
  }

  // 4. Write skill / rule files (< 35 lines each)
  for (const skill of plan.skillFiles) {
    const absPath = join(repoDir, skill.relPath);
    if (!existsSync(absPath)) {
      trackCreatedParentDirs(repoDir, skill.relPath, createdDirs);
      createdFiles.add(skill.relPath);
    }
    atomicWriteFile(absPath, skill.content);
  }

  // 5. Persist init-manifest.json atomically
  const manifest: InitManifest = {
    version: 1,
    createdAt: existingManifest?.createdAt ?? new Date().toISOString(),
    agents: Array.from(agentsSet),
    createdFiles: Array.from(createdFiles),
    createdDirs: Array.from(createdDirs),
    modifiedJsonFiles: Array.from(modifiedJsonMap.values()),
    gitignoreModified: true,
    gitignoreCreated,
  };
  atomicWriteFile(
    join(roadmapDir, INIT_MANIFEST_FILENAME),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );

  return { dryRun: false, actions, roadmapDir };
}

function cleanJsonConfigFile(
  repoDir: string,
  relPath: string,
  kind: 'mcp_json' | 'claude_settings',
  createdByNexus: boolean,
  removedPaths: string[],
  restoredPaths: string[],
): void {
  const absPath = resolveSafeRepoPath(repoDir, relPath);
  if (!absPath || !existsSync(absPath)) {
    return;
  }

  let parsed: JsonObject;
  try {
    parsed = readExistingJsonObject(absPath, relPath);
  } catch {
    // Do not destroy user-corrupted JSON files on clean
    return;
  }

  const nextObj: JsonObject = { ...parsed };
  let modified = false;

  if (kind === 'mcp_json') {
    if (isPlainObject(nextObj['mcpServers']) && MCP_SERVER_KEY in nextObj['mcpServers']) {
      const updatedServers: JsonObject = { ...nextObj['mcpServers'] };
      delete updatedServers[MCP_SERVER_KEY];
      if (Object.keys(updatedServers).length === 0) {
        delete nextObj['mcpServers'];
      } else {
        nextObj['mcpServers'] = updatedServers;
      }
      modified = true;
    }
  } else if (isPlainObject(nextObj['hooks']) && Array.isArray(nextObj['hooks']['Stop'])) {
    const before = nextObj['hooks']['Stop'];
    const { remaining: after, removed } = removeNexusStopHooks(before);
    if (removed) {
      const updatedHooks: JsonObject = { ...nextObj['hooks'] };
      if (after.length === 0) {
        delete updatedHooks['Stop'];
      } else {
        updatedHooks['Stop'] = after;
      }
      if (Object.keys(updatedHooks).length === 0) {
        delete nextObj['hooks'];
      } else {
        nextObj['hooks'] = updatedHooks;
      }
      modified = true;
    }
  }

  if (!modified) {
    return;
  }

  if (Object.keys(nextObj).length === 0 && createdByNexus) {
    unlinkSync(absPath);
    removedPaths.push(relPath);
  } else {
    atomicWriteFile(absPath, `${JSON.stringify(nextObj, null, 2)}\n`);
    restoredPaths.push(relPath);
  }
}

export async function runClean(repoDirInput: string): Promise<CleanResult> {
  const repoDir = resolve(repoDirInput);
  const removedPaths: string[] = [];
  const restoredPaths: string[] = [];

  const safeRoadmapDir = resolveSafeRepoPath(repoDir, '.agent-roadmap');
  const canTouchDaemonFiles =
    safeRoadmapDir !== null &&
    resolveSafeRepoPath(repoDir, join('.agent-roadmap', 'server.json')) !== null &&
    resolveSafeRepoPath(repoDir, join('.agent-roadmap', 'server.lock')) !== null;
  const stoppedDaemon =
    canTouchDaemonFiles && existsSync(safeRoadmapDir)
      ? await stopWebDaemon(safeRoadmapDir)
      : false;
  const safeManifestPath =
    safeRoadmapDir !== null
      ? resolveSafeRepoPath(repoDir, join('.agent-roadmap', INIT_MANIFEST_FILENAME))
      : null;
  const manifest =
    safeRoadmapDir !== null && safeManifestPath !== null
      ? readExistingManifest(safeRoadmapDir)
      : null;

  const createdFilesSet = new Set<string>(manifest?.createdFiles ?? []);
  const handledJsonPaths = new Set<string>();

  if (manifest) {
    // 1. Surgically clean modified pre-existing JSON files
    for (const mod of manifest.modifiedJsonFiles) {
      handledJsonPaths.add(mod.path);
      cleanJsonConfigFile(
        repoDir,
        mod.path,
        mod.kind,
        false,
        removedPaths,
        restoredPaths,
      );
    }

    // 2. Surgically clean JSON files originally created by nexus-board (preserves any servers/hooks user added later!)
    const knownJsonKinds: Record<string, 'mcp_json' | 'claude_settings'> = {
      '.mcp.json': 'mcp_json',
      '.cursor/mcp.json': 'mcp_json',
      '.claude/settings.json': 'claude_settings',
    };

    for (const relPath of manifest.createdFiles) {
      if (handledJsonPaths.has(relPath)) {
        continue;
      }
      const jsonKind = knownJsonKinds[relPath];
      if (jsonKind) {
        handledJsonPaths.add(relPath);
        cleanJsonConfigFile(
          repoDir,
          relPath,
          jsonKind,
          true,
          removedPaths,
          restoredPaths,
        );
        continue;
      }

      const absPath = resolveSafeRepoPath(repoDir, relPath);
      if (absPath && existsSync(absPath)) {
        unlinkSync(absPath);
        removedPaths.push(relPath);
      }
    }

    // 3. Clean .gitignore managed block (skip if .gitignore is a symlink / escapes repo)
    if (manifest.gitignoreModified) {
      const gitignorePath = resolveSafeRepoPath(repoDir, '.gitignore');
      if (gitignorePath && existsSync(gitignorePath)) {
        const current = readFileSync(gitignorePath, 'utf8');
        const stripped = stripGitignoreBlock(current);
        if (stripped.changed) {
          if (manifest.gitignoreCreated && stripped.content.trim().length === 0) {
            unlinkSync(gitignorePath);
            removedPaths.push('.gitignore');
          } else {
            atomicWriteFile(gitignorePath, stripped.content);
            restoredPaths.push('.gitignore');
          }
        }
      }
    }

    // 4. Prune empty directories created solely by nexus-board (deepest first)
    const dirsDeepestFirst = [...manifest.createdDirs].sort(
      (a, b) => b.split(/[\\/]/).length - a.split(/[\\/]/).length || b.length - a.length,
    );
    for (const relDir of dirsDeepestFirst) {
      if (createdFilesSet.has(relDir)) {
        continue;
      }
      const absDir = resolveSafeRepoPath(repoDir, relDir);
      if (absDir && existsSync(absDir)) {
        try {
          if (readdirSync(absDir).length === 0) {
            rmdirSync(absDir);
          }
        } catch {
          // Ignore non-empty or already removed dirs
        }
      }
    }
  }

  // 5. Remove .agent-roadmap directory completely (refuse if symlinked outside repo)
  if (safeRoadmapDir && existsSync(safeRoadmapDir)) {
    rmSync(safeRoadmapDir, { recursive: true, force: true });
    removedPaths.push('.agent-roadmap/');
  }

  const alreadyClean = !stoppedDaemon && removedPaths.length === 0 && restoredPaths.length === 0;
  return {
    stoppedDaemon,
    removedPaths,
    restoredPaths,
    alreadyClean,
  };
}
