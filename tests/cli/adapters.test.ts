import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CliConfigError,
  INIT_MANIFEST_FILENAME,
  parseAgentsFlag,
  runClean,
  runInit,
} from '../../src/cli/adapters.js';
import { runHookStop } from '../../src/cli/commands.js';
import { isAllowedLocalDashboardUrl } from '../../src/cli/daemon.js';
import { openStorage } from '../../src/db/index.js';

const tempDirs: string[] = [];

function createTempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'nexus-board-cli-adapters-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('SPEC-005 IDE Capability Adapters, Manifest, Clean & Hook-Stop', () => {
  it('AC-2: parseAgentsFlag validates, normalizes, deduplicates, and rejects invalid adapters', () => {
    expect(parseAgentsFlag()).toEqual(['claude', 'cursor', 'antigravity']);
    expect(parseAgentsFlag('Claude, cursor, claude')).toEqual(['claude', 'cursor']);
    expect(() => parseAgentsFlag('claude,unknown-ide')).toThrow(CliConfigError);
    expect(() => parseAgentsFlag(' , ')).toThrow(CliConfigError);
  });

  it('AC-2: init --dry-run plans all 3 adapters without writing a single file to disk', () => {
    const repo = createTempRepo();
    const result = runInit({
      repoDir: repo,
      agents: ['claude', 'cursor', 'antigravity'],
      dryRun: true,
    });

    expect(result.dryRun).toBe(true);
    expect(result.actions.length).toBeGreaterThanOrEqual(7);
    expect(existsSync(join(repo, '.agent-roadmap'))).toBe(false);
    expect(existsSync(join(repo, '.mcp.json'))).toBe(false);
    expect(existsSync(join(repo, '.gitignore'))).toBe(false);
    expect(existsSync(join(repo, '.cursor'))).toBe(false);
    expect(existsSync(join(repo, '.claude'))).toBe(false);
    expect(existsSync(join(repo, '.agents'))).toBe(false);
  });

  it('AC-2 & AC-3: generates <35-line skills/rules, preserves backups on idempotent re-init, and performs surgical clean preserving post-init user edits', async () => {
    const repo = createTempRepo();

    // Seed pre-existing user files before init
    writeFileSync(join(repo, '.gitignore'), 'node_modules/\n', 'utf8');
    const originalMcp = JSON.stringify(
      { mcpServers: { github: { command: 'gh-mcp', args: [] } } },
      null,
      2,
    );
    writeFileSync(join(repo, '.mcp.json'), `${originalMcp}\n`, 'utf8');
    mkdirSync(join(repo, '.claude'), { recursive: true });
    writeFileSync(
      join(repo, '.claude', 'settings.json'),
      JSON.stringify(
        {
          hooks: {
            Stop: [{ hooks: [{ type: 'command', command: 'echo user-stop' }] }],
          },
        },
        null,
        2,
      ),
      'utf8',
    );

    // First init
    const first = runInit({
      repoDir: repo,
      agents: ['claude', 'cursor', 'antigravity'],
    });
    expect(first.dryRun).toBe(false);

    // Verify .agent-roadmap artifacts & manifest
    expect(existsSync(join(repo, '.agent-roadmap', 'state.db'))).toBe(true);
    expect(existsSync(join(repo, '.agent-roadmap', 'snapshot.json'))).toBe(true);
    expect(existsSync(join(repo, '.agent-roadmap', 'ROADMAP.md'))).toBe(true);
    expect(existsSync(join(repo, '.agent-roadmap', 'ARCHITECTURE.md'))).toBe(true);
    expect(existsSync(join(repo, '.agent-roadmap', INIT_MANIFEST_FILENAME))).toBe(true);

    // Verify all 3 skill/rule files exist, are strictly < 35 lines, and contain Invisible-Mode protocol
    const skillPaths = [
      join(repo, '.claude', 'skills', 'nexus-board', 'SKILL.md'),
      join(repo, '.cursor', 'rules', 'nexus-board.mdc'),
      join(repo, '.agents', 'skills', 'nexus-board', 'SKILL.md'),
    ];
    for (const filePath of skillPaths) {
      expect(existsSync(filePath)).toBe(true);
      const content = readFileSync(filePath, 'utf8');
      const lineCount = content.split(/\r?\n/).length;
      expect(lineCount).toBeLessThan(35);
      expect(content).toContain('Invisible for Trivial Tasks');
      expect(content).toContain('1-2 file');
    }

    // Second init (must be idempotent and MUST NOT overwrite original backup!)
    runInit({
      repoDir: repo,
      agents: ['claude', 'cursor', 'antigravity'],
    });

    const backupMcp = readFileSync(
      join(repo, '.agent-roadmap', 'backups', '.mcp.json.bak'),
      'utf8',
    );
    expect(backupMcp).toBe(`${originalMcp}\n`);

    const gitignoreAfterDoubleInit = readFileSync(join(repo, '.gitignore'), 'utf8');
    expect(gitignoreAfterDoubleInit.match(/# >>> nexus-board/g)?.length).toBe(1);

    const claudeSettingsAfterDoubleInit = JSON.parse(
      readFileSync(join(repo, '.claude', 'settings.json'), 'utf8'),
    ) as { hooks: { Stop: Array<{ hooks: Array<{ command: string }> }> } };
    const nexusStopEntries = claudeSettingsAfterDoubleInit.hooks.Stop.filter((entry) =>
      entry.hooks.some((h) => h.command.includes('nexus-board') && h.command.includes('hook-stop')),
    );
    expect(nexusStopEntries).toHaveLength(1);
    expect(claudeSettingsAfterDoubleInit.hooks.Stop).toHaveLength(2);

    // Simulate user adding NEW config AFTER init
    const mcpWithUserPostEdit = JSON.parse(readFileSync(join(repo, '.mcp.json'), 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    mcpWithUserPostEdit.mcpServers['postgres'] = { command: 'pg-mcp', args: [] };
    writeFileSync(join(repo, '.mcp.json'), `${JSON.stringify(mcpWithUserPostEdit, null, 2)}\n`, 'utf8');
    writeFileSync(join(repo, '.gitignore'), `${gitignoreAfterDoubleInit}\ndist/\n`, 'utf8');

    // Run clean
    const cleanRes = await runClean(repo);
    expect(cleanRes.alreadyClean).toBe(false);
    expect(existsSync(join(repo, '.agent-roadmap'))).toBe(false);
    expect(existsSync(join(repo, '.cursor', 'mcp.json'))).toBe(false);
    expect(existsSync(join(repo, '.cursor', 'rules', 'nexus-board.mdc'))).toBe(false);
    expect(existsSync(join(repo, '.agents', 'skills', 'nexus-board', 'SKILL.md'))).toBe(false);
    expect(existsSync(join(repo, '.claude', 'skills', 'nexus-board', 'SKILL.md'))).toBe(false);

    // Verify surgical preservation of pre-init AND post-init user entries
    const cleanedMcp = JSON.parse(readFileSync(join(repo, '.mcp.json'), 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(Object.keys(cleanedMcp.mcpServers).sort()).toEqual(['github', 'postgres']);

    const cleanedClaudeSettings = JSON.parse(
      readFileSync(join(repo, '.claude', 'settings.json'), 'utf8'),
    ) as { hooks: { Stop: Array<{ hooks: Array<{ command: string }> }> } };
    expect(cleanedClaudeSettings.hooks.Stop).toHaveLength(1);
    expect(cleanedClaudeSettings.hooks.Stop[0]?.hooks[0]?.command).toBe('echo user-stop');

    const cleanedGitignore = readFileSync(join(repo, '.gitignore'), 'utf8');
    expect(cleanedGitignore).toContain('node_modules/');
    expect(cleanedGitignore).toContain('dist/');
    expect(cleanedGitignore).not.toContain('nexus-board');

    // Second clean is idempotent
    const secondClean = await runClean(repo);
    expect(secondClean.alreadyClean).toBe(true);
  });

  it('Edge Case: refuses to overwrite malformed pre-existing JSON and performs zero partial writes', () => {
    const repo = createTempRepo();
    mkdirSync(join(repo, '.claude'), { recursive: true });
    writeFileSync(join(repo, '.claude', 'settings.json'), '{ malformed json', 'utf8');

    expect(() =>
      runInit({
        repoDir: repo,
        agents: ['claude', 'cursor', 'antigravity'],
      }),
    ).toThrow(CliConfigError);

    expect(existsSync(join(repo, '.agent-roadmap'))).toBe(false);
    expect(existsSync(join(repo, '.mcp.json'))).toBe(false);
    expect(readFileSync(join(repo, '.claude', 'settings.json'), 'utf8')).toBe('{ malformed json');
  });

  it('AC-4 & Edge Case: hook-stop is a zero-write no-op on uninitialized repos and marks only Claude idle on multi-agent repos', async () => {
    const uninitRepo = createTempRepo();
    const noop = await runHookStop({ repoDir: uninitRepo });
    expect(noop).toEqual({ updatedCount: 0, notified: false });
    expect(existsSync(join(uninitRepo, '.agent-roadmap'))).toBe(false);

    const activeRepo = createTempRepo();
    const roadmapDir = join(activeRepo, '.agent-roadmap');
    const storage = openStorage(roadmapDir);
    try {
      storage.repo.upsertRoadmap({
        phases: [{ id: 'p-1', title: 'Phase 1', tasks: [{ id: 't-1', title: 'Task 1' }] }],
        agentId: 'claude-code',
        agentName: 'Claude Code',
      });
      storage.repo.updateTask({
        taskId: 't-1',
        status: 'in_progress',
        agentId: 'cursor-1',
        agentName: 'Cursor',
      });
    } finally {
      storage.close();
    }

    const res = await runHookStop({ repoDir: activeRepo });
    expect(res.updatedCount).toBe(1);

    const verifyStorage = openStorage(roadmapDir);
    try {
      const agents = verifyStorage.repo.getFullDashboardState().agents;
      const claude = agents.find((a) => a.id === 'claude-code');
      const cursor = agents.find((a) => a.id === 'cursor-1');
      expect(claude?.status).toBe('idle');
      expect(cursor?.status).toBe('working');
    } finally {
      verifyStorage.close();
    }
  });

  it('Security: isAllowedLocalDashboardUrl permits only strict 127.0.0.1 HTTP URLs with valid ports 1..65535', () => {
    expect(isAllowedLocalDashboardUrl('http://127.0.0.1:4321')).toBe(true);
    expect(isAllowedLocalDashboardUrl('http://127.0.0.1:51234/')).toBe(true);
    expect(isAllowedLocalDashboardUrl('http://127.0.0.1:0')).toBe(false);
    expect(isAllowedLocalDashboardUrl('http://127.0.0.1:999999')).toBe(false);
    expect(isAllowedLocalDashboardUrl('https://127.0.0.1:4321')).toBe(false);
    expect(isAllowedLocalDashboardUrl('http://evil.com:4321')).toBe(false);
    expect(isAllowedLocalDashboardUrl('http://127.0.0.1:4321;rm -rf /')).toBe(false);
    expect(isAllowedLocalDashboardUrl('javascript:alert(1)')).toBe(false);
  });

  it('Edge Case 2: surgical clean strips nexus-board from multi-hook Stop wrappers, preserves unrelated empty wrappers, and preserves user servers added to nexus-created JSON files', async () => {
    const repo = createTempRepo();
    runInit({ repoDir: repo, agents: ['claude', 'cursor'] });

    // User adds another server into .cursor/mcp.json (originally created from scratch by nexus-board)
    const cursorMcp = JSON.parse(readFileSync(join(repo, '.cursor', 'mcp.json'), 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    cursorMcp.mcpServers['linear'] = { command: 'linear-mcp', args: [] };
    writeFileSync(
      join(repo, '.cursor', 'mcp.json'),
      `${JSON.stringify(cursorMcp, null, 2)}\n`,
      'utf8',
    );

    // User combines nexus-board Stop hook with their own hook inside the same wrapper + keeps an unrelated empty wrapper
    writeFileSync(
      join(repo, '.claude', 'settings.json'),
      JSON.stringify(
        {
          hooks: {
            Stop: [
              {
                matcher: '*',
                hooks: [
                  { type: 'command', command: 'npx --yes nexus-board hook-stop --dir .' },
                  { type: 'command', command: 'echo keep-me' },
                ],
              },
              { hooks: [] },
            ],
          },
        },
        null,
        2,
      ),
      'utf8',
    );

    await runClean(repo);

    // .cursor/mcp.json must survive with only "linear"
    expect(existsSync(join(repo, '.cursor', 'mcp.json'))).toBe(true);
    const cleanedCursor = JSON.parse(readFileSync(join(repo, '.cursor', 'mcp.json'), 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(Object.keys(cleanedCursor.mcpServers)).toEqual(['linear']);

    // .claude/settings.json must remove nexus-board hook while preserving "echo keep-me" and unrelated empty wrapper
    expect(existsSync(join(repo, '.claude', 'settings.json'))).toBe(true);
    const cleanedClaude = JSON.parse(
      readFileSync(join(repo, '.claude', 'settings.json'), 'utf8'),
    ) as { hooks: { Stop: Array<{ matcher?: string; hooks: Array<{ command?: string }> }> } };
    expect(cleanedClaude.hooks.Stop).toHaveLength(2);
    expect(cleanedClaude.hooks.Stop[0]?.matcher).toBe('*');
    expect(cleanedClaude.hooks.Stop[0]?.hooks).toEqual([{ type: 'command', command: 'echo keep-me' }]);
    expect(cleanedClaude.hooks.Stop[1]?.hooks).toEqual([]);
  });

  it('Security: runClean refuses path traversal & absolute paths in tampered init-manifest.json', async () => {
    const parent = createTempRepo();
    const repo = join(parent, 'nested-repo');
    mkdirSync(repo, { recursive: true });

    const outsideFile = join(parent, 'outside-secret.txt');
    const outsideDir = join(parent, 'outside-empty-dir');
    writeFileSync(outsideFile, 'do-not-delete', 'utf8');
    mkdirSync(outsideDir, { recursive: true });

    runInit({ repoDir: repo, agents: ['claude'] });

    // Tamper manifest with traversal and absolute paths
    const manifestPath = join(repo, '.agent-roadmap', INIT_MANIFEST_FILENAME);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      createdFiles: string[];
      createdDirs: string[];
      modifiedJsonFiles: Array<{ path: string; kind: string; backupPath: string | null }>;
    };
    manifest.createdFiles.push('../outside-secret.txt', outsideFile);
    manifest.createdDirs.push('../outside-empty-dir', outsideDir);
    manifest.modifiedJsonFiles.push({
      path: '../outside-secret.txt',
      kind: 'mcp_json',
      backupPath: null,
    });
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

    await runClean(repo);

    expect(existsSync(outsideFile)).toBe(true);
    expect(readFileSync(outsideFile, 'utf8')).toBe('do-not-delete');
    expect(existsSync(outsideDir)).toBe(true);
    expect(existsSync(join(repo, '.agent-roadmap'))).toBe(false);
  });

  it('SPEC-007 AC-1: runInit rejects symlinked config files, symlinked parent dirs, and broken symlinks; runClean refuses symlink escape', async () => {
    const parent = createTempRepo();
    const outsideFile = join(parent, 'outside.json');
    const outsideDir = join(parent, 'outside-dir');
    writeFileSync(outsideFile, '{"keep":"external"}\n', 'utf8');
    mkdirSync(outsideDir, { recursive: true });

    // 1. Symlinked .mcp.json pointing outside repo -> runInit must reject without touching external file
    const repoFileLink = join(parent, 'repo-file-link');
    mkdirSync(repoFileLink, { recursive: true });
    symlinkSync(outsideFile, join(repoFileLink, '.mcp.json'), 'file');
    expect(() => runInit({ repoDir: repoFileLink, agents: ['claude'] })).toThrow(CliConfigError);
    expect(readFileSync(outsideFile, 'utf8')).toBe('{"keep":"external"}\n');

    // 2. Symlinked ancestor directory (.claude -> outsideDir) -> runInit must reject
    const repoDirLink = join(parent, 'repo-dir-link');
    mkdirSync(repoDirLink, { recursive: true });
    symlinkSync(outsideDir, join(repoDirLink, '.claude'), 'dir');
    expect(() => runInit({ repoDir: repoDirLink, agents: ['claude'] })).toThrow(CliConfigError);

    // 3. Broken (dangling) symlink at .gitignore -> runInit must reject via lstatSync
    const repoBrokenLink = join(parent, 'repo-broken-link');
    mkdirSync(repoBrokenLink, { recursive: true });
    symlinkSync(join(parent, 'does-not-exist-target'), join(repoBrokenLink, '.gitignore'), 'file');
    expect(() => runInit({ repoDir: repoBrokenLink, agents: ['claude'] })).toThrow(CliConfigError);

    // 4. runClean refuses to modify/delete a symlinked .gitignore pointing outside repo
    const repoCleanLink = join(parent, 'repo-clean-link');
    mkdirSync(repoCleanLink, { recursive: true });
    runInit({ repoDir: repoCleanLink, agents: ['claude'] });
    const outsideGitignore = join(parent, 'outside-gitignore');
    writeFileSync(
      outsideGitignore,
      '# >>> nexus-board (managed) >>>\n.agent-roadmap/state.db*\n# <<< nexus-board (managed) <<<\n',
      'utf8',
    );
    rmSync(join(repoCleanLink, '.gitignore'), { force: true });
    symlinkSync(outsideGitignore, join(repoCleanLink, '.gitignore'), 'file');

    await runClean(repoCleanLink);
    expect(readFileSync(outsideGitignore, 'utf8')).toContain('nexus-board');

    // 5. Symlinked .agent-roadmap/backups or dangling backup file -> runInit must reject before copyFileSync
    const repoBackupLink = join(parent, 'repo-backup-link');
    mkdirSync(join(repoBackupLink, '.agent-roadmap', 'backups'), { recursive: true });
    writeFileSync(join(repoBackupLink, '.mcp.json'), '{"mcpServers":{}}\n', 'utf8');
    const externalBackupTarget = join(parent, 'dangling-backup-target.json');
    symlinkSync(
      externalBackupTarget,
      join(repoBackupLink, '.agent-roadmap', 'backups', '.mcp.json.bak'),
      'file',
    );
    expect(() => runInit({ repoDir: repoBackupLink, agents: ['claude'] })).toThrow(CliConfigError);
    expect(existsSync(externalBackupTarget)).toBe(false);

    // 6. Symlinked .agent-roadmap/init-manifest.json -> runInit must reject
    const repoManifestLink = join(parent, 'repo-manifest-link');
    mkdirSync(join(repoManifestLink, '.agent-roadmap'), { recursive: true });
    symlinkSync(outsideFile, join(repoManifestLink, '.agent-roadmap', INIT_MANIFEST_FILENAME), 'file');
    expect(() => runInit({ repoDir: repoManifestLink, agents: ['claude'] })).toThrow(CliConfigError);

    // 7. Symlinked .agent-roadmap directory -> runClean must refuse to touch or delete external dir
    const repoRoadmapLink = join(parent, 'repo-roadmap-link');
    mkdirSync(repoRoadmapLink, { recursive: true });
    const outsideRoadmapDir = join(parent, 'outside-roadmap-dir');
    mkdirSync(outsideRoadmapDir, { recursive: true });
    writeFileSync(join(outsideRoadmapDir, 'keep.txt'), 'precious', 'utf8');
    symlinkSync(outsideRoadmapDir, join(repoRoadmapLink, '.agent-roadmap'), 'dir');

    await runClean(repoRoadmapLink);
    expect(existsSync(join(outsideRoadmapDir, 'keep.txt'))).toBe(true);
    expect(readFileSync(join(outsideRoadmapDir, 'keep.txt'), 'utf8')).toBe('precious');
  });

  it('SPEC-008 AC-2: all 3 generated IDE skills/rules document CLI fallback and remain strictly < 35 lines', () => {
    const repo = createTempRepo();
    runInit({ repoDir: repo, agents: ['claude', 'cursor', 'antigravity'] });

    const files = [
      join(repo, '.claude', 'skills', 'nexus-board', 'SKILL.md'),
      join(repo, '.cursor', 'rules', 'nexus-board.mdc'),
      join(repo, '.agents', 'skills', 'nexus-board', 'SKILL.md'),
    ];

    for (const filePath of files) {
      const content = readFileSync(filePath, 'utf8');
      expect(content.split('\n').length).toBeLessThan(35);
      expect(content).toContain('npx nexus-board call');
      expect(content).toContain('--stdin');
    }
  });
});
