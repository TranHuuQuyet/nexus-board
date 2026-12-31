import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SERVER_LOCK_FILENAME,
  ensureWebDaemonStarted,
  stopWebDaemon,
} from '../../src/cli/daemon.js';
import { openStorage } from '../../src/db/index.js';
import {
  SERVER_STATE_FILENAME,
  getDashboardStatus,
  readServerState,
} from '../../src/mcp/daemon-bridge.js';
import { MCP_SERVER_VERSION } from '../../src/mcp/server.js';

const BUILT_CLI = resolve(process.cwd(), 'dist', 'cli.js');
const tempDirs: string[] = [];

function createIsolatedRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'nexus-board-cli-e2e-'));
  tempDirs.push(dir);
  return dir;
}

function getLocalHttp(url: string): Promise<{ status: number; body: string }> {
  const parsed = new URL(url);
  return new Promise((resolveReq, rejectReq) => {
    const req = httpRequest(
      {
        host: parsed.hostname,
        port: Number(parsed.port),
        path: parsed.pathname,
        method: 'GET',
        headers: { connection: 'close' },
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolveReq({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', rejectReq);
    req.end();
  });
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      const roadmapDir = join(dir, '.agent-roadmap');
      if (existsSync(roadmapDir)) {
        await stopWebDaemon(roadmapDir).catch(() => undefined);
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('SPEC-005 Built CLI Binary (dist/cli.js) E2E & Detached Daemon', () => {
  it('AC-1: dist/cli.js executes --help cleanly and lists all subcommands', () => {
    expect(existsSync(BUILT_CLI)).toBe(true);
    const help = execFileSync(process.execPath, [BUILT_CLI, '--help'], {
      encoding: 'utf8',
    });
    expect(help).toContain('nexus-board');
    expect(help).toContain('init');
    expect(help).toContain('start');
    expect(help).toContain('clean');
    expect(help).toContain('mcp');
    expect(help).toContain('call');
    expect(help).toContain('serve');
    expect(help).toContain('hook-stop');
  });

  it('AC-4 & Edge Cases 5-6: mcp keeps lazy handshake clean, auto-spawns detached Web Daemon serving dist/public on an isolated repo, start --ide reuses URL, and clean stops daemon & wipes state', async () => {
    const repo = createIsolatedRepo();
    const roadmapDir = join(repo, '.agent-roadmap');

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [BUILT_CLI, 'mcp', '--dir', repo],
      cwd: repo,
      stderr: 'pipe',
    });
    const client = new Client({ name: 'cli-e2e-test', version: '1.0.0' });

    try {
      await client.connect(transport);
      const listRes = await client.listTools();
      expect(listRes.tools.map((t) => t.name).sort()).toEqual([
        'architecture_update',
        'request_milestone_approval',
        'roadmap_get',
        'roadmap_upsert',
        'task_update',
      ]);

      // Lazy handshake check: DB & daemon must NOT exist before the first real tool call
      expect(existsSync(join(roadmapDir, 'state.db'))).toBe(false);
      expect(existsSync(join(roadmapDir, 'server.json'))).toBe(false);

      // First tool call triggers SQLite open + detached Web Daemon auto-spawn
      const callRes = await client.callTool({ name: 'roadmap_get', arguments: {} });
      const textBlock = (callRes.content as Array<{ type: string; text?: string }>)[0]?.text ?? '';
      const urlMatch = /(http:\/\/127\.0\.0\.1:\d+)/.exec(textBlock);
      expect(urlMatch?.[1]).toBeDefined();
      const dashboardUrl = urlMatch![1]!;

      // Cross-repo publicDir resolution: isolated /tmp repo MUST serve real React dist/public/index.html
      const htmlRes = await getLocalHttp(dashboardUrl);
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.body).toContain('<div id="root"></div>');
      expect(htmlRes.body).not.toContain('Build the React Dashboard UI');

      // `start --ide` reuses the already-running daemon URL and prints IDE Split-View guidance
      const startOut = execFileSync(
        process.execPath,
        [BUILT_CLI, 'start', '--ide', '--dir', repo],
        { encoding: 'utf8' },
      );
      expect(startOut).toContain(dashboardUrl);
      expect(startOut).toContain('Simple Browser: Show');
    } finally {
      await client.close();
    }

    // `clean` stops the detached Web Daemon and removes .agent-roadmap completely
    const cleanOut = execFileSync(process.execPath, [BUILT_CLI, 'clean', '--dir', repo], {
      encoding: 'utf8',
    });
    expect(cleanOut).toContain('Stopped running local Web Server daemon');
    expect(existsSync(roadmapDir)).toBe(false);

    const statusAfterClean = await getDashboardStatus(roadmapDir, 200);
    expect(statusAfterClean.running).toBe(false);
  });

  it('Edge Case 4: concurrent ensureWebDaemonStarted calls race-lock cleanly and converge on a single daemon PID & URL', async () => {
    const repo = createIsolatedRepo();
    const roadmapDir = join(repo, '.agent-roadmap');

    const [a, b] = await Promise.all([
      ensureWebDaemonStarted({
        repoDir: repo,
        cliEntryPath: BUILT_CLI,
        waitTimeoutMs: 5000,
      }),
      ensureWebDaemonStarted({
        repoDir: repo,
        cliEntryPath: BUILT_CLI,
        waitTimeoutMs: 5000,
      }),
    ]);

    expect(a.running).toBe(true);
    expect(b.running).toBe(true);
    expect(a.url).not.toBeNull();
    expect(a.url).toBe(b.url);

    const state = readServerState(roadmapDir);
    expect(state).not.toBeNull();

    const stopped = await stopWebDaemon(roadmapDir);
    expect(stopped).toBe(true);
  });

  it('Edge Case 4 & Security: recovers from stale dead-PID server.lock and refuses SIGTERM on PID mismatch', async () => {
    const repo = createIsolatedRepo();
    const roadmapDir = join(repo, '.agent-roadmap');
    mkdirSync(roadmapDir, { recursive: true });

    // 1. Seed a stale server.lock with an expired timestamp and non-existent PID
    writeFileSync(
      join(roadmapDir, SERVER_LOCK_FILENAME),
      JSON.stringify({ pid: 999_999, ownerId: 'dead-holder', createdAt: Date.now() - 60_000 }),
      'utf8',
    );

    const started = await ensureWebDaemonStarted({
      repoDir: repo,
      cliEntryPath: BUILT_CLI,
      waitTimeoutMs: 5000,
    });
    expect(started.running).toBe(true);
    expect(started.url).not.toBeNull();
    expect(await stopWebDaemon(roadmapDir)).toBe(true);

    // 2. PID-reuse safety: mock /api/internal/health returning a DIFFERENT pid than server.json
    const mockServer = createServer((req, res) => {
      if (req.url === '/api/internal/health') {
        const body = JSON.stringify({ ok: true, activeSseClients: 0, pid: process.pid + 12345 });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(body);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolveListen) => mockServer.listen(0, '127.0.0.1', resolveListen));
    const addr = mockServer.address();
    const mockPort = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      // Point server.json to our own live process.pid (would kill test runner if stopWebDaemon didn't verify health pid!)
      writeFileSync(
        join(roadmapDir, SERVER_STATE_FILENAME),
        JSON.stringify({
          pid: process.pid,
          port: mockPort,
          host: '127.0.0.1',
          startedAt: new Date().toISOString(),
        }),
        'utf8',
      );

      const killed = await stopWebDaemon(roadmapDir);
      expect(killed).toBe(false);
    } finally {
      await new Promise<void>((resolveClose) => mockServer.close(() => resolveClose()));
    }
  });

  it('SPEC-007 AC-4: MCP_SERVER_VERSION and dist/cli.js --version dynamically match package.json version', () => {
    const pkg = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8')) as {
      version: string;
    };
    expect(MCP_SERVER_VERSION).toBe(pkg.version);
    const versionOut = execFileSync(process.execPath, [BUILT_CLI, '--version'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    }).trim();
    expect(versionOut).toBe(pkg.version);
  });

  it('SPEC-008 AC-1 & AC-4: dist/cli.js call invokes tools via inline JSON & --stdin, auto-starts daemon, and rejects invalid inputs', async () => {
    const repo = createIsolatedRepo();
    const roadmapDir = join(repo, '.agent-roadmap');

    try {
      // 1. architecture_update via --stdin with multiline Mermaid diagram
      const archPayload = JSON.stringify({
        title: 'CLI Bridge Architecture',
        mermaidCode: 'flowchart LR\n  WebUI["Dashboard"] --> API["Local Server"]\n  API --> DB[("SQLite")]',
      });
      const archOut = execFileSync(
        process.execPath,
        [BUILT_CLI, 'call', 'architecture_update', '--stdin', '--dir', repo],
        { cwd: process.cwd(), input: archPayload, encoding: 'utf8' },
      );
      expect(archOut).toContain('CLI Bridge Architecture');
      expect(archOut).toContain('WebUI, API, DB');

      // 2. roadmap_upsert via inline JSON
      const upsertOut = execFileSync(
        process.execPath,
        [
          BUILT_CLI,
          'call',
          'roadmap_upsert',
          JSON.stringify({
            projectName: 'CLI Bridge Demo',
            phases: [
              {
                id: 'p-1',
                title: 'Phase 1',
                tasks: [{ id: 't-1', title: 'Setup API', archNodeId: 'API' }],
              },
            ],
          }),
          '--dir',
          repo,
        ],
        { cwd: process.cwd(), encoding: 'utf8' },
      );
      expect(upsertOut).toContain('1 phase(s), 1 task(s)');

      // 3. Queue a user event and verify roadmap_get with default {} returns it + Dashboard URL
      const storage = openStorage(roadmapDir);
      try {
        storage.repo.recordUserEvent({
          eventType: 'task_edited',
          taskId: 't-1',
          summary: 'User reprioritized Setup API',
        });
      } finally {
        storage.close();
      }
      const getOut = execFileSync(
        process.execPath,
        [BUILT_CLI, 'call', 'roadmap_get', '--dir', repo],
        { cwd: process.cwd(), encoding: 'utf8' },
      );
      expect(getOut).toContain('# CLI Bridge Demo');
      expect(getOut).toContain('Dashboard: http://127.0.0.1:');
      expect(getOut).toContain('User reprioritized Setup API');

      // 4. Tool-level error (result.isError === true) -> non-zero exit with stderr message
      expect(() =>
        execFileSync(
          process.execPath,
          [
            BUILT_CLI,
            'call',
            'task_update',
            JSON.stringify({ taskId: 'missing-task-id', status: 'done' }),
            '--dir',
            repo,
          ],
          { cwd: process.cwd(), stdio: 'pipe' },
        ),
      ).toThrow();

      // 5. Oversized --stdin (> 256 KB) -> rejects cleanly with non-zero exit without hanging
      const oversizedPayload = JSON.stringify({ pad: 'A'.repeat(260 * 1024) });
      expect(() =>
        execFileSync(
          process.execPath,
          [BUILT_CLI, 'call', 'architecture_update', '--stdin', '--dir', repo],
          { cwd: process.cwd(), input: oversizedPayload, stdio: 'pipe', timeout: 10000 },
        ),
      ).toThrow();

      // 6. Unknown tool -> non-zero exit
      expect(() =>
        execFileSync(process.execPath, [BUILT_CLI, 'call', 'not_a_tool', '--dir', repo], {
          cwd: process.cwd(),
          stdio: 'pipe',
        }),
      ).toThrow();

      // 7. Malformed JSON & non-object JSON -> non-zero exit
      expect(() =>
        execFileSync(process.execPath, [BUILT_CLI, 'call', 'roadmap_get', '{bad', '--dir', repo], {
          cwd: process.cwd(),
          stdio: 'pipe',
        }),
      ).toThrow();
      expect(() =>
        execFileSync(process.execPath, [BUILT_CLI, 'call', 'roadmap_get', '[1,2]', '--dir', repo], {
          cwd: process.cwd(),
          stdio: 'pipe',
        }),
      ).toThrow();
    } finally {
      await stopWebDaemon(roadmapDir);
    }
  });
});
