import { describe, expect, it, vi } from 'vitest';
import {
  buildStyledMermaidSource,
  computeNodeStatusMap,
  computeTaskAlerts,
  extractDiagramNodeIds,
  formatDuration,
  matchSvgNodeId,
} from '../../web/src/lib/radar.js';
import { applyThemeToDocument, readInitialTheme } from '../../web/src/lib/theme.js';
import type { AgentModel, ProjectSettings, TaskModel } from '../../web/src/types.js';

const BASE_SETTINGS: ProjectSettings = {
  projectName: 'Nexus Board',
  maxRetryWarning: 3,
  stuckTaskMinutes: 15,
  agentIdleMinutes: 5,
  approvalWaitSec: 45,
};

function makeTask(overrides: Partial<TaskModel>): TaskModel {
  return {
    id: 't-1',
    phaseId: 'p-1',
    title: 'Sample',
    description: null,
    status: 'todo',
    sortOrder: 0,
    archNodeId: null,
    createdBy: 'agent',
    assigneeAgentId: null,
    retryCount: 0,
    gitBaseline: null,
    gitSummary: null,
    startedAt: null,
    completedAt: null,
    updatedAt: '2026-12-30T10:00:00Z',
    ...overrides,
  };
}

describe('SPEC-004 Live Architecture Radar Pure Logic', () => {
  it('AC-3: computeNodeStatusMap applies strict priority (blocked > needs_review > in_progress > done > todo) and tracks drift & active agents', () => {
    const agents: AgentModel[] = [
      {
        id: 'claude-1',
        name: 'Claude Code',
        role: 'backend',
        status: 'working',
        currentTaskId: 't-2',
        lastSeenAt: '2026-12-30T10:00:00Z',
      },
    ];

    const tasks: TaskModel[] = [
      makeTask({ id: 't-1', status: 'done', archNodeId: 'DB' }),
      makeTask({ id: 't-2', status: 'in_progress', archNodeId: 'API', assigneeAgentId: 'claude-1' }),
      makeTask({ id: 't-3', status: 'done', archNodeId: 'API' }),
      makeTask({ id: 't-4', status: 'needs_review', archNodeId: 'Auth' }),
      makeTask({ id: 't-5', status: 'in_progress', archNodeId: 'Auth' }),
      makeTask({ id: 't-6', status: 'blocked', archNodeId: 'Pay' }),
      makeTask({ id: 't-7', status: 'needs_review', archNodeId: 'Pay' }),
    ];

    const map = computeNodeStatusMap(
      tasks,
      { driftedTasks: { 't-1': ['src/db.ts'] }, driftedArchNodeIds: ['DB'] },
      agents,
    );

    expect(map.get('DB')?.status).toBe('done');
    expect(map.get('DB')?.hasDrift).toBe(true);

    expect(map.get('API')?.status).toBe('in_progress');
    expect(map.get('API')?.activeAgents).toEqual(['Claude Code']);

    expect(map.get('Auth')?.status).toBe('needs_review');
    expect(map.get('Pay')?.status).toBe('blocked');
  });

  it('AC-3: buildStyledMermaidSource styles only existing diagram nodes, ignores ghost IDs, and leaves non-flowchart diagrams untouched', () => {
    const code = 'flowchart TD\n  Client["Web & IDE"] --> API[Server]\n  API --> DB[(SQLite)]';
    expect(extractDiagramNodeIds(code)).toEqual(['Client', 'API', 'DB']);

    const tasks: TaskModel[] = [
      makeTask({ id: 't-1', status: 'done', archNodeId: 'DB' }),
      makeTask({ id: 't-2', status: 'in_progress', archNodeId: 'API' }),
      makeTask({ id: 't-3', status: 'blocked', archNodeId: 'GhostNodeNotInDiagram' }),
    ];

    const nodeMap = computeNodeStatusMap(
      tasks,
      { driftedTasks: { 't-1': ['src/db.ts'] }, driftedArchNodeIds: ['DB'] },
      [],
    );

    const styled = buildStyledMermaidSource(code, nodeMap, 'API');
    expect(styled).toContain('class DB nbDrift');
    expect(styled).toContain('class API nbActive');
    expect(styled).toContain('class API nbSelected');
    expect(styled).not.toContain('GhostNodeNotInDiagram');

    // Non-flowchart diagram (e.g. sequenceDiagram) stays untouched
    const seqCode = 'sequenceDiagram\n  Client->>API: GET /state';
    expect(buildStyledMermaidSource(seqCode, nodeMap, 'API')).toBe(seqCode);
  });

  it('AC-2: computeTaskAlerts & formatDuration detect high retry, stuck duration, and completed runtime', () => {
    expect(formatDuration(30_000)).toBe('<1m');
    expect(formatDuration(4 * 60_000)).toBe('4m');
    expect(formatDuration(75 * 60_000)).toBe('1h 15m');

    const nowMs = Date.parse('2026-12-30T10:30:00Z');

    const stuckTask = makeTask({
      status: 'in_progress',
      retryCount: 3,
      startedAt: '2026-12-30T10:10:00Z', // 20m >= 15m stuck threshold
    });
    const stuckAlerts = computeTaskAlerts(stuckTask, BASE_SETTINGS, nowMs);
    expect(stuckAlerts.isHighRetry).toBe(true);
    expect(stuckAlerts.isStuck).toBe(true);
    expect(stuckAlerts.durationLabel).toBe('20m');

    const doneTask = makeTask({
      status: 'done',
      retryCount: 1,
      startedAt: '2026-12-30T10:00:00Z',
      completedAt: '2026-12-30T10:08:00Z',
    });
    const doneAlerts = computeTaskAlerts(doneTask, BASE_SETTINGS, nowMs);
    expect(doneAlerts.isHighRetry).toBe(false);
    expect(doneAlerts.isStuck).toBe(false);
    expect(doneAlerts.durationLabel).toBe('8m');
  });

  it('Security & Click Mapping: rejects unsafe archNodeId injections and resolves hyphenated SVG node IDs without prefix collision', () => {
    const code = 'flowchart TD\n  API[Core API] --> Auth-API[Auth Service]';
    const maliciousTasks: TaskModel[] = [
      makeTask({
        id: 't-evil',
        status: 'blocked',
        archNodeId: 'API\nclick API "javascript:alert(1)"',
      }),
    ];
    const map = computeNodeStatusMap(maliciousTasks, { driftedTasks: {}, driftedArchNodeIds: [] }, []);
    const styled = buildStyledMermaidSource(code, map, 'API;click API');
    expect(styled).not.toContain('javascript:');
    expect(styled).toBe(code);

    const known = ['API', 'Auth', 'Auth-API'];
    expect(matchSvgNodeId('flowchart-Auth-API-12', known)).toBe('Auth-API');
    expect(matchSvgNodeId('flowchart-API-3', known)).toBe('API');
    expect(matchSvgNodeId('Auth-API', known)).toBe('Auth-API');
    // Fallback longest-match branch (non-flowchart-<id>-<n> formats)
    expect(matchSvgNodeId('node-Auth-API-box', known)).toBe('Auth-API');
    expect(matchSvgNodeId('node-API', known)).toBe('API');
    expect(matchSvgNodeId('unknown-element', known)).toBeNull();
  });

  it('SPEC-006 Dual-Theme Radar: generates distinct high-contrast classDef palettes for dark and light themes', () => {
    const code = 'flowchart TD\n  UI[Web UI] --> API[Server]\n  API --> DB[(SQLite)]';
    const tasks: TaskModel[] = [
      makeTask({ id: 't-1', status: 'done', archNodeId: 'DB' }),
      makeTask({ id: 't-2', status: 'in_progress', archNodeId: 'API' }),
      makeTask({ id: 't-3', status: 'blocked', archNodeId: 'UI' }),
    ];
    const map = computeNodeStatusMap(tasks, { driftedTasks: {}, driftedArchNodeIds: [] }, []);

    const darkStyled = buildStyledMermaidSource(code, map, null, 'dark');
    const lightStyled = buildStyledMermaidSource(code, map, null, 'light');

    expect(darkStyled).toContain('fill:#1D1938,stroke:#B7A4FF');
    expect(darkStyled).toContain('fill:#0D2A22,stroke:#7EE8C0');
    expect(lightStyled).toContain('fill:#EEECFF,stroke:#6A57F2');
    expect(lightStyled).toContain('fill:#E6F7F1,stroke:#119C72');
    expect(darkStyled).not.toBe(lightStyled);
  });

  it('SPEC-006 Theme Storage Resilience: readInitialTheme & applyThemeToDocument handle restricted webview storage errors safely', () => {
    const throwingStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('SecurityError');
      },
    };
    const fakeDoc = { documentElement: { dataset: {} as Record<string, string> } };
    vi.stubGlobal('window', {
      localStorage: throwingStorage,
      matchMedia: () => ({ matches: true }),
    });
    vi.stubGlobal('document', fakeDoc);

    try {
      expect(readInitialTheme()).toBe('light');
      expect(() => applyThemeToDocument('dark')).not.toThrow();
      expect(fakeDoc.documentElement.dataset['theme']).toBe('dark');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
