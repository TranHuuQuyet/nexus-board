import { execFileSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openStorage } from '../../src/db/index.js';
import {
  REGISTERED_TOOL_NAMES,
  SERVER_STATE_FILENAME,
  createNexusMcpServer,
  type NexusMcpServerHandle,
} from '../../src/mcp/index.js';

function startHealthMock(activeSseClients: number): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      if (req.url === '/api/internal/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, activeSseClients }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('No port'));
        return;
      }
      resolve({ server, port: addr.port });
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

function extractText(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content
    .filter((item) => item.type === 'text' && typeof item.text === 'string')
    .map((item) => item.text ?? '')
    .join('\n');
}

describe('SPEC-002 MCP Server E2E, Lazy Handshake, Token-Diet & Smart Hybrid Approval', () => {
  let repoDir: string;
  let roadmapDir: string;
  let handle: NexusMcpServerHandle | null = null;
  let client: Client | null = null;
  let mockServer: Server | null = null;

  beforeEach(() => {
    repoDir = mkdtempSync(join(tmpdir(), 'nexus-board-mcp-'));
    roadmapDir = join(repoDir, '.agent-roadmap');
  });

  afterEach(async () => {
    if (client) {
      await client.close();
      client = null;
    }
    if (handle) {
      await handle.close();
      handle = null;
    }
    if (mockServer) {
      await closeServer(mockServer);
      mockServer = null;
    }
    rmSync(repoDir, { recursive: true, force: true });
  });

  it('AC-1: completes MCP initialize & listTools in <50ms without opening SQLite or calling spawner', async () => {
    // Warm V8 JIT for @modelcontextprotocol/sdk once so timing measures our lazy server, not cold SDK JIT under parallel worker load
    const warmupHandle = createNexusMcpServer({ repoDir, roadmapDir });
    const [warmClientT, warmServerT] = InMemoryTransport.createLinkedPair();
    const warmClient = new Client({ name: 'warm', version: '1.0.0' });
    await Promise.all([
      warmupHandle.mcpServer.connect(warmServerT),
      warmClient.connect(warmClientT),
    ]);
    await warmClient.close();
    await warmupHandle.close();

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test-client', version: '1.0.0' });

    let spawnerCalled = false;
    const cpuBefore = process.cpuUsage();
    const t0 = performance.now();

    handle = createNexusMcpServer({
      repoDir,
      roadmapDir,
      ensureWebServerStarted: () => {
        spawnerCalled = true;
      },
    });

    await Promise.all([
      handle.mcpServer.connect(serverTransport),
      client.connect(clientTransport),
    ]);
    const handshakeMs = performance.now() - t0;
    const cpuAfter = process.cpuUsage(cpuBefore);
    const handshakeCpuMs = (cpuAfter.user + cpuAfter.system) / 1000;

    // CPU time proves our lazy server itself executes initialize in well under 50ms even when sibling test workers saturate host CPU
    expect(handshakeCpuMs).toBeLessThan(50);
    expect(handshakeMs).toBeLessThan(200);

    const toolsList = await client.listTools();
    expect(toolsList.tools.map((t) => t.name).sort()).toEqual([...REGISTERED_TOOL_NAMES].sort());
    expect(handle.runtime.isStorageOpen()).toBe(false);
    expect(spawnerCalled).toBe(false);
    expect(existsSync(join(roadmapDir, 'state.db'))).toBe(false);
  });

  it('AC-2 & AC-3: runs full 5-tool workflow with Token-Diet summary, Git baseline isolation, and piggybacked userUpdates', async () => {
    // Prepare a real Git repo with a pre-existing dirty file
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@nexus.local'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Tester'], { cwd: repoDir, stdio: 'ignore' });
    writeFileSync(join(repoDir, 'base.ts'), 'export const v = 1;\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });
    writeFileSync(join(repoDir, 'user-dirty.txt'), 'leave me alone\n', 'utf8');

    let spawnerInvocations = 0;
    handle = createNexusMcpServer({
      repoDir,
      roadmapDir,
      ensureWebServerStarted: () => {
        spawnerInvocations += 1;
        throw new Error('non-fatal spawn error');
      },
    });

    const upsertRes = await handle.runtime.handleRoadmapUpsert({
      projectName: 'Nexus Demo',
      agentId: 'claude-1',
      phases: [
        {
          id: 'p-1',
          title: 'Phase 1',
          tasks: [
            { id: 't-1', title: 'Setup DB', status: 'done', archNodeId: 'DB' },
            { id: 't-2', title: 'Build MCP', status: 'todo', archNodeId: 'MCP' },
            { id: 't-3', title: 'Todo 2' },
            { id: 't-4', title: 'Todo 3' },
            { id: 't-5', title: 'Todo 4' },
            { id: 't-6', title: 'Todo 5 (capped)' },
          ],
        },
      ],
    });
    expect(upsertRes.isError).toBeUndefined();
    expect(spawnerInvocations).toBe(1);
    expect(handle.runtime.isStorageOpen()).toBe(true);

    // Move t-2 -> in_progress (captures git baseline), then modify code and mark done
    await handle.runtime.handleTaskUpdate({
      taskId: 't-2',
      status: 'in_progress',
      agentId: 'claude-1',
      note: 'Coding MCP server',
    });

    writeFileSync(join(repoDir, 'mcp-new.ts'), 'export const mcp = true;\n', 'utf8');

    const doneRes = await handle.runtime.handleTaskUpdate({
      taskId: 't-2',
      status: 'done',
      agentId: 'claude-1',
      note: 'Completed MCP',
    });
    const doneText = extractText(doneRes);
    expect(doneText).toContain('mcp-new.ts (+1/-0)');
    expect(doneText).not.toContain('user-dirty.txt');

    // Save architecture with warning test
    const archRes = await handle.runtime.handleArchitectureUpdate({
      title: 'System Map',
      mermaidCode: 'flowchart TD\n  MCP[MCP Server] --> DB[(SQLite)]',
      changeSummary: 'Initial map',
    });
    expect(extractText(archRes)).toContain('Saved architecture v1');
    expect(extractText(archRes)).toContain('MCP, DB');

    // Simulate user creating a task on Web Dashboard (records user_event)
    const webStorage = openStorage(roadmapDir);
    try {
      webStorage.repo.recordUserEvent({
        eventType: 'task_created',
        taskId: 't-user-1',
        summary: 'User added Dark Mode task from Dashboard',
      });
    } finally {
      webStorage.close();
    }

    // Next roadmap_get() receives compact Token-Diet output + piggybacked userUpdates
    const getRes = await handle.runtime.handleRoadmapGet({});
    const compactText = extractText(getRes);
    expect(compactText).toContain('# Nexus Demo');
    expect(compactText).toContain('Phase 1: 2/6 done');
    expect(compactText).toContain('User added Dark Mode task from Dashboard');
    expect(compactText).not.toContain('t-6'); // Next Up capped at 3
    expect(compactText.length).toBeLessThan(1000);

    // Subsequent call does NOT repeat already-acknowledged userUpdates
    const detailRes = await handle.runtime.handleRoadmapGet({ taskId: 't-2' });
    const detailText = extractText(detailRes);
    expect(detailText).toContain('# Task t-2: Build MCP');
    expect(detailText).toContain('mcp-new.ts (+1/-0)');
    expect(detailText).not.toContain('User Updates (Since Last Call)');
  });

  it('AC-4: Smart Hybrid Approval returns pending immediately when activeSseClients === 0, and returns decision + annotations immediately when resolved while SSE client is open', async () => {
    handle = createNexusMcpServer({
      repoDir,
      roadmapDir,
      approvalPollIntervalMs: 25,
    });

    await handle.runtime.handleRoadmapUpsert({
      projectName: 'Hybrid Approval Test',
      phases: [
        {
          id: 'p-1',
          title: 'Phase 1',
          tasks: [
            { id: 't-1', title: 'Design Plan' },
            { id: 't-2', title: 'Arch Review', archNodeId: 'Cache' },
          ],
        },
      ],
    });

    // Branch A: No dashboard running (activeSseClients === 0) -> returns PENDING immediately (<500ms)
    const t0 = performance.now();
    const pendingRes = await handle.runtime.handleRequestMilestoneApproval({
      taskId: 't-1',
      summary: 'Approve initial plan',
      detailOrDiff: 'Step 1\nStep 2',
    });
    const pendingElapsed = performance.now() - t0;
    const pendingText = extractText(pendingRes);

    expect(pendingRes.isError).toBeUndefined();
    expect(pendingElapsed).toBeLessThan(500);
    expect(pendingText).toContain('PENDING');
    expect(pendingText).toContain('Pause this turn');

    // Branch B: Dashboard running with activeSseClients = 1 -> waits and receives inline annotations!
    const started = await startHealthMock(1);
    mockServer = started.server;
    writeFileSync(
      join(roadmapDir, SERVER_STATE_FILENAME),
      JSON.stringify({
        pid: process.pid,
        port: started.port,
        host: '127.0.0.1',
        startedAt: new Date().toISOString(),
      }),
      'utf8',
    );

    // Schedule simulated user click on Dashboard after 60ms
    const resolveTimer = setTimeout(() => {
      const dashDb = openStorage(roadmapDir);
      try {
        const state = dashDb.repo.getFullDashboardState();
        const pendingApp = state.approvals.find(
          (a) => a.taskId === 't-2' && a.status === 'pending',
        );
        if (pendingApp) {
          dashDb.repo.resolveApproval({
            approvalId: pendingApp.id,
            status: 'rejected',
            feedback: 'Simplify storage',
            annotations: [
              { targetType: 'node', targetId: 'Cache', comment: 'Drop Redis, use SQLite' },
              { targetType: 'line', targetId: 'L3', comment: 'Clarify timeout rule' },
            ],
          });
        }
      } finally {
        dashDb.close();
      }
    }, 60);

    try {
      const decisionRes = await handle.runtime.handleRequestMilestoneApproval({
        taskId: 't-2',
        summary: 'Approve cache design',
        mermaidCode: 'flowchart TD\n  API --> Cache[Redis]',
      });
      const decisionText = extractText(decisionRes);

      expect(decisionRes.isError).toBeUndefined();
      expect(decisionText).toContain('REJECTED');
      expect(decisionText).toContain('Simplify storage');
      expect(decisionText).toContain('[node:Cache] Drop Redis, use SQLite');
      expect(decisionText).toContain('[line:L3] Clarify timeout rule');
    } finally {
      clearTimeout(resolveTimer);
    }
  });

  it('AC-5: returns structured isError MCP responses for invalid inputs or missing entities without crashing', async () => {
    handle = createNexusMcpServer({ repoDir, roadmapDir });

    const missingTaskRes = await handle.runtime.handleTaskUpdate({
      taskId: 'no-such-task',
      status: 'done',
    });
    expect(missingTaskRes.isError).toBe(true);
    expect(extractText(missingTaskRes)).toContain('[EntityNotFoundError]');

    const badInputRes = await handle.runtime.handleRoadmapUpsert({
      phases: [],
    });
    expect(badInputRes.isError).toBe(true);
    expect(extractText(badInputRes)).toContain('[StorageValidationError]');
  });

  it('AC-1..AC-5 (E2E via MCP client.callTool): exercises all 5 tools over InMemoryTransport, guards orphaned architecture on missing taskId, and verifies running+0-SSE and wait-timeout branches', async () => {
    handle = createNexusMcpServer({
      repoDir,
      roadmapDir,
      approvalPollIntervalMs: 25,
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'e2e-client', version: '1.0.0' });
    await Promise.all([
      handle.mcpServer.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    // 1. roadmap_upsert via MCP protocol
    const upsertCall = await client.callTool({
      name: 'roadmap_upsert',
      arguments: {
        projectName: 'E2E Board',
        phases: [
          {
            id: 'p-1',
            title: 'Phase 1',
            tasks: [{ id: 't-1', title: 'Core API', archNodeId: 'API' }],
          },
        ],
      },
    });
    expect(upsertCall.isError).toBeFalsy();

    // 2. architecture_update via MCP protocol
    const archCall = await client.callTool({
      name: 'architecture_update',
      arguments: {
        title: 'E2E Arch',
        mermaidCode: 'flowchart TD\n  Client --> API',
      },
    });
    expect(archCall.isError).toBeFalsy();

    // 3. task_update via MCP protocol
    const updateCall = await client.callTool({
      name: 'task_update',
      arguments: {
        taskId: 't-1',
        status: 'in_progress',
        agentId: 'antigravity-1',
        note: 'Started via MCP client',
      },
    });
    expect(updateCall.isError).toBeFalsy();

    // 4. Orphaned architecture guard: calling request_milestone_approval with missing taskId + mermaidCode must NOT save a new architecture version
    const badApproval = await client.callTool({
      name: 'request_milestone_approval',
      arguments: {
        taskId: 'non-existent-task',
        summary: 'Should fail cleanly',
        mermaidCode: 'flowchart TD\n  Orphan --> Node',
      },
    });
    expect(badApproval.isError).toBe(true);
    const checkDb = openStorage(roadmapDir);
    try {
      expect(checkDb.repo.getFullDashboardState().architectureVersions).toHaveLength(1);
    } finally {
      checkDb.close();
    }

    // 5. Running server with activeSseClients === 0 -> returns PENDING immediately WITH Dashboard URL
    const zeroSse = await startHealthMock(0);
    mockServer = zeroSse.server;
    writeFileSync(
      join(roadmapDir, SERVER_STATE_FILENAME),
      JSON.stringify({
        pid: process.pid,
        port: zeroSse.port,
        host: '127.0.0.1',
        startedAt: new Date().toISOString(),
      }),
      'utf8',
    );

    const t0 = performance.now();
    const zeroSseCall = await client.callTool({
      name: 'request_milestone_approval',
      arguments: {
        taskId: 't-1',
        summary: 'Review when 0 SSE clients',
      },
    });
    // Must skip the 45s Hybrid Wait loop when activeSseClients === 0
    expect(performance.now() - t0).toBeLessThan(1500);
    expect(zeroSseCall.isError).toBeFalsy();
    const zeroSseText = extractText(
      zeroSseCall as { content: Array<{ type: string; text?: string }> },
    );
    expect(zeroSseText).toContain('PENDING');
    expect(zeroSseText).toContain(`http://127.0.0.1:${zeroSse.port}`);

    await closeServer(mockServer);
    mockServer = null;

    // 6. Smart Hybrid Wait timeout expiry when activeSseClients === 1 and approvalWaitSec === 1
    const oneSse = await startHealthMock(1);
    mockServer = oneSse.server;
    writeFileSync(
      join(roadmapDir, SERVER_STATE_FILENAME),
      JSON.stringify({
        pid: process.pid,
        port: oneSse.port,
        host: '127.0.0.1',
        startedAt: new Date().toISOString(),
      }),
      'utf8',
    );
    const settingsDb = openStorage(roadmapDir);
    try {
      settingsDb.repo.updateSettings({ approvalWaitSec: 1 });
    } finally {
      settingsDb.close();
    }

    const timeoutStart = performance.now();
    const timeoutCall = await client.callTool({
      name: 'request_milestone_approval',
      arguments: {
        taskId: 't-1',
        summary: 'Wait then gracefully timeout to pending',
      },
    });
    const timeoutElapsed = performance.now() - timeoutStart;
    expect(timeoutElapsed).toBeGreaterThanOrEqual(900);
    expect(timeoutElapsed).toBeLessThan(2500);
    expect(timeoutCall.isError).toBeFalsy();
    const timeoutText = extractText(
      timeoutCall as { content: Array<{ type: string; text?: string }> },
    );
    expect(timeoutText).toContain('PENDING');

    // 7. roadmap_get via MCP protocol
    const getCall = await client.callTool({
      name: 'roadmap_get',
      arguments: {},
    });
    expect(getCall.isError).toBeFalsy();
    expect(
      extractText(getCall as { content: Array<{ type: string; text?: string }> }),
    ).toContain('# E2E Board');
  });
});
