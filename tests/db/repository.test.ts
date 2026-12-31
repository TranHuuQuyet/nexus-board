import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  StorageValidationError,
  extractMermaidNodeIds,
  openStorage,
  type StorageInstance,
} from '../../src/db/index.js';

describe('SPEC-001 RoadmapRepository Core Logic & Edge Cases', () => {
  let tempDir: string;
  let roadmapDir: string;
  let storage: StorageInstance;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'nexus-board-repo-'));
    roadmapDir = join(tempDir, '.agent-roadmap');
    storage = openStorage(roadmapDir, { currentGitBranch: 'main' });
  });

  afterEach(() => {
    storage.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('AC-3: upsertRoadmap is idempotent, preserves user-created tasks, and does not reset progress', () => {
    storage.repo.upsertRoadmap({
      projectName: 'Nexus Board',
      agentId: 'claude-1',
      agentName: 'Claude Code',
      agentRole: 'architect',
      phases: [
        {
          id: 'p-1',
          title: 'Phase 1: Storage',
          sortOrder: 0,
          tasks: [
            { id: 't-1', title: 'Setup SQLite', archNodeId: 'DBLayer', sortOrder: 0 },
            { id: 't-2', title: 'User Custom Task', createdBy: 'user', sortOrder: 1 },
          ],
        },
      ],
    });

    // Advance t-1 to blocked -> in_progress so retryCount increments and startedAt is set
    storage.repo.updateTask({
      taskId: 't-1',
      status: 'in_progress',
      agentId: 'claude-1',
      note: 'Working on WAL',
    });
    storage.repo.updateTask({
      taskId: 't-1',
      status: 'blocked',
      agentId: 'claude-1',
      note: 'Schema constraint failed',
    });
    const beforeReUpsert = storage.repo.getTaskDetail('t-1');
    expect(beforeReUpsert.task.retryCount).toBe(1);
    expect(beforeReUpsert.task.startedAt).not.toBeNull();

    // Agent calls upsertRoadmap again omitting t-2 (user task) and omitting t-1 status
    const reUpsertResult = storage.repo.upsertRoadmap({
      phases: [
        {
          id: 'p-1',
          title: 'Phase 1: Storage Updated',
          tasks: [
            { id: 't-1', title: 'Setup SQLite WAL' },
            { id: 't-3', title: 'Add Snapshot Sync' },
          ],
        },
      ],
    });

    expect(reUpsertResult.preservedUserTaskIds).toEqual(['t-2']);

    const afterReUpsert = storage.repo.getTaskDetail('t-1');
    expect(afterReUpsert.task.title).toBe('Setup SQLite WAL');
    expect(afterReUpsert.task.status).toBe('blocked');
    expect(afterReUpsert.task.retryCount).toBe(1);
    expect(afterReUpsert.task.startedAt).toBe(beforeReUpsert.task.startedAt);
    expect(afterReUpsert.logs.length).toBe(2);

    // User task t-2 is intact and not assigned to agent
    const userTask = storage.repo.getTaskDetail('t-2');
    expect(userTask.task.createdBy).toBe('user');
    expect(userTask.task.assigneeAgentId).toBeNull();

    // New todo task t-3 is not pre-assigned to agent
    const todoTask = storage.repo.getTaskDetail('t-3');
    expect(todoTask.task.assigneeAgentId).toBeNull();

    // Calling upsertRoadmap while claude-1 is working on t-1 does NOT wipe agents.current_task_id
    storage.repo.updateTask({ taskId: 't-1', status: 'in_progress', agentId: 'claude-1' });
    storage.repo.upsertRoadmap({
      agentId: 'claude-1',
      phases: [{ id: 'p-1', title: 'Phase 1', tasks: [{ id: 't-4', title: 'Extra task' }] }],
    });
    const claudeAgent = storage.repo
      .getFullDashboardState()
      .agents.find((a) => a.id === 'claude-1');
    expect(claudeAgent?.currentTaskId).toBe('t-1');
  });

  it('AC-3: updateTask tracks implicit heartbeat, retryCount transitions, git baseline/summary, and task logs', () => {
    storage.repo.upsertRoadmap({
      phases: [
        {
          id: 'p-1',
          title: 'Phase 1',
          tasks: [{ id: 't-10', title: 'Implement auth', archNodeId: 'AuthAPI' }],
        },
      ],
    });

    const inProgress = storage.repo.updateTask({
      taskId: 't-10',
      status: 'in_progress',
      agentId: 'cursor-1',
      agentName: 'Cursor Agent',
      agentRole: 'backend',
      gitBaseline: 'M src/existing.ts',
      note: 'Starting implementation',
    });
    expect(inProgress.status).toBe('in_progress');
    expect(inProgress.retryCount).toBe(0);
    expect(inProgress.startedAt).not.toBeNull();
    expect(inProgress.gitBaseline).toBe('M src/existing.ts');

    const blocked = storage.repo.updateTask({
      taskId: 't-10',
      status: 'blocked',
      agentId: 'cursor-1',
      note: 'Test failed',
    });
    expect(blocked.retryCount).toBe(1);

    // Editing title or clearing note on an already-blocked task without passing status must NOT increment retryCount
    const titleEditedWhileBlocked = storage.repo.updateTask({
      taskId: 't-10',
      title: 'Implement auth (clarified)',
      note: null,
    });
    expect(titleEditedWhileBlocked.retryCount).toBe(1);

    const retried = storage.repo.updateTask({
      taskId: 't-10',
      status: 'in_progress',
      agentId: 'cursor-1',
      note: 'Retrying after fix',
    });
    expect(retried.retryCount).toBe(2);

    // Moving in_progress -> todo -> in_progress after already having started increments retryCount
    storage.repo.updateTask({ taskId: 't-10', status: 'todo' });
    const restartedFromTodo = storage.repo.updateTask({
      taskId: 't-10',
      status: 'in_progress',
      agentId: 'cursor-1',
    });
    expect(restartedFromTodo.retryCount).toBe(3);

    const completed = storage.repo.updateTask({
      taskId: 't-10',
      status: 'done',
      agentId: 'cursor-1',
      gitSummary: 'src/auth.ts (+85/-4)',
      note: 'All tests passing',
    });
    expect(completed.status).toBe('done');
    expect(completed.completedAt).not.toBeNull();
    expect(completed.gitSummary).toBe('src/auth.ts (+85/-4)');

    const detail = storage.repo.getTaskDetail('t-10');
    expect(detail.logs).toHaveLength(7);
    expect(detail.logs[6]?.note).toBe('All tests passing');

    const fullState = storage.repo.getFullDashboardState();
    const agent = fullState.agents.find((a) => a.id === 'cursor-1');
    expect(agent).toBeDefined();
    expect(agent?.name).toBe('Cursor Agent');
    expect(agent?.role).toBe('backend');
    expect(agent?.status).toBe('working');
    expect(agent?.currentTaskId).toBeNull();
  });

  it('AC-3: getCompactRoadmap summarizes done tasks and caps nextTodoTasks at 3', () => {
    storage.repo.upsertRoadmap({
      projectName: 'Token Diet Demo',
      phases: [
        {
          id: 'p-1',
          title: 'Phase 1',
          sortOrder: 0,
          tasks: [
            { id: 't-1', title: 'Done 1', status: 'done', sortOrder: 0 },
            { id: 't-2', title: 'Done 2', status: 'done', sortOrder: 1 },
            { id: 't-3', title: 'Active 1', status: 'in_progress', sortOrder: 2 },
            { id: 't-4', title: 'Todo 1', status: 'todo', sortOrder: 3 },
            { id: 't-5', title: 'Todo 2', status: 'todo', sortOrder: 4 },
            { id: 't-6', title: 'Todo 3', status: 'todo', sortOrder: 5 },
            { id: 't-7', title: 'Todo 4 (should be truncated)', status: 'todo', sortOrder: 6 },
          ],
        },
      ],
    });

    const compact = storage.repo.getCompactRoadmap();
    expect(compact.projectName).toBe('Token Diet Demo');
    expect(compact.phases).toEqual([
      { id: 'p-1', title: 'Phase 1', doneCount: 2, totalCount: 7 },
    ]);
    expect(compact.activeTasks.map((t) => t.id)).toEqual(['t-3']);
    expect(compact.nextTodoTasks.map((t) => t.id)).toEqual(['t-4', 't-5', 't-6']);
  });

  it('AC-3 & Edge Case: saveArchitecture warns on >12 nodes or dropped active arch_node_id references', () => {
    storage.repo.upsertRoadmap({
      phases: [
        {
          id: 'p-1',
          title: 'Phase 1',
          tasks: [
            { id: 't-1', title: 'Build Auth', status: 'in_progress', archNodeId: 'AuthAPI' },
            { id: 't-2', title: 'Done DB', status: 'done', archNodeId: 'LegacyDB' },
          ],
        },
      ],
    });

    const cleanRes = storage.repo.saveArchitecture({
      title: 'Initial Architecture',
      mermaidCode: 'flowchart TD\n  Client[Web UI] --> AuthAPI[Auth Service]\n  AuthAPI --> DB[(SQLite)]',
      changeSummary: 'Initial setup',
    });
    expect(cleanRes.warnings).toEqual([]);
    expect(cleanRes.extractedNodeIds).toEqual(['Client', 'AuthAPI', 'DB']);

    // Build diagram with 13 nodes AND missing AuthAPI (should trigger both warnings, but not LegacyDB since t-2 is done)
    const bigDiagram = [
      'flowchart TD',
      '  N1 --> N2',
      '  N2 --> N3',
      '  N3 --> N4',
      '  N4 --> N5',
      '  N5 --> N6',
      '  N6 --> N7',
      '  N7 --> N8',
      '  N8 --> N9',
      '  N9 --> N10',
      '  N10 --> N11',
      '  N11 --> N12',
      '  N12 --> N13',
    ].join('\n');

    const warnRes = storage.repo.saveArchitecture({
      title: 'Overgrown Architecture',
      mermaidCode: bigDiagram,
    });
    expect(warnRes.warnings).toHaveLength(2);
    expect(warnRes.warnings[0]).toContain('13 nodes');
    expect(warnRes.warnings[1]).toContain('AuthAPI');
    expect(warnRes.warnings[1]).not.toContain('LegacyDB');
  });

  it('AC-3: approvals support Point-and-Comment annotations and atomic user_events consumption', () => {
    storage.repo.upsertRoadmap({
      phases: [
        {
          id: 'p-1',
          title: 'Phase 1',
          tasks: [{ id: 't-1', title: 'Design Architecture', archNodeId: 'Cache' }],
        },
      ],
    });

    const arch = storage.repo.saveArchitecture({
      title: 'v1',
      mermaidCode: 'flowchart TD\n  API --> Cache[Redis]',
    });

    const approval = storage.repo.createApproval({
      id: 'app-1',
      taskId: 't-1',
      summary: 'Approve Phase 1 Architecture',
      detailOrDiff: 'HUGE DIFF PAYLOAD '.repeat(200),
      architectureVersionId: arch.version.id,
      agentId: 'claude-1',
    });
    expect(approval.status).toBe('pending');
    expect(storage.repo.getApproval('app-1')?.id).toBe('app-1');
    expect(storage.repo.getTaskDetail('t-1').task.status).toBe('needs_review');

    // Token-Diet: getCompactRoadmap must omit bulky detailOrDiff from approvals
    const compactBeforeResolve = storage.repo.getCompactRoadmap();
    expect(compactBeforeResolve.pendingApprovals).toHaveLength(1);
    expect('detailOrDiff' in (compactBeforeResolve.pendingApprovals[0] ?? {})).toBe(false);

    const resolved = storage.repo.resolveApproval({
      approvalId: 'app-1',
      status: 'rejected',
      feedback: 'Simplify stack',
      annotations: [
        { targetType: 'node', targetId: 'Cache', comment: 'Drop Redis, use SQLite' },
        { targetType: 'line', targetId: 'L14', comment: 'Remove extra retry loop' },
      ],
    });
    expect(resolved.status).toBe('rejected');
    expect(resolved.annotations).toHaveLength(2);
    expect(resolved.resolvedAt).not.toBeNull();

    // Guard against re-resolving an already finalized approval
    expect(() =>
      storage.repo.resolveApproval({
        approvalId: 'app-1',
        status: 'approved',
      }),
    ).toThrow(StorageValidationError);

    storage.repo.recordUserEvent({
      eventType: 'task_created',
      taskId: 't-99',
      summary: 'User added dark mode task',
    });

    const firstConsume = storage.repo.consumePendingUserEvents();
    expect(firstConsume).toHaveLength(2);
    expect(firstConsume.every((e) => e.acknowledged)).toBe(true);
    expect(firstConsume[0]?.eventType).toBe('approval_resolved');
    expect(firstConsume[1]?.eventType).toBe('task_created');

    // Second consume returns empty array (atomic acknowledgement)
    expect(storage.repo.consumePendingUserEvents()).toEqual([]);
  });

  it('Edge Case: supports concurrent writes across two independent storage connections (WAL)', () => {
    storage.repo.upsertRoadmap({
      phases: [
        {
          id: 'p-1',
          title: 'Concurrent Phase',
          tasks: [
            { id: 't-a', title: 'Task A' },
            { id: 't-b', title: 'Task B' },
          ],
        },
      ],
    });

    const secondStorage = openStorage(roadmapDir, { currentGitBranch: 'main' });
    try {
      storage.repo.updateTask({ taskId: 't-a', status: 'in_progress', agentId: 'agent-a' });
      secondStorage.repo.updateTask({ taskId: 't-b', status: 'in_progress', agentId: 'agent-b' });
      storage.repo.updateTask({ taskId: 't-a', status: 'done', agentId: 'agent-a' });
      secondStorage.repo.updateTask({ taskId: 't-b', status: 'done', agentId: 'agent-b' });

      const finalState = storage.repo.getFullDashboardState();
      expect(finalState.tasks.every((t) => t.status === 'done')).toBe(true);
      expect(finalState.agents.map((a) => a.id).sort()).toEqual(['agent-a', 'agent-b']);
    } finally {
      secondStorage.close();
    }
  });

  it('Edge Case: extractMermaidNodeIds handles semicolons, long/dotted/hyphenated arrows, and quoted ampersands', () => {
    const diagram = [
      'flowchart TD',
      '  Client["Web & Mobile (v2)"] --> AuthAPI["Auth & Token"];',
      '  AuthAPI ---> SessionStore[(SQLite)];',
      '  Client -. HTTP/2 .-> Gateway',
      '  Gateway -- utf-8 payload --> Worker',
      '  Worker ==> Queue',
    ].join('\n');

    const ids = extractMermaidNodeIds(diagram);
    expect(ids).toEqual(['Client', 'AuthAPI', 'SessionStore', 'Gateway', 'Worker', 'Queue']);
  });

  it('SPEC-007 AC-3: rolls back task mutation if atomic userEvent fails and rolls back architecture_versions if approval creation fails', () => {
    storage.repo.upsertRoadmap({
      phases: [{ id: 'p-1', title: 'Phase 1', tasks: [{ id: 't-1', title: 'Existing Task' }] }],
    });

    // 1. Task creation with invalid empty userEvent summary must roll back the task insert completely
    expect(() =>
      storage.repo.createTask(
        { id: 't-rollback', phaseId: 'p-1', title: 'Should Rollback' },
        { eventType: 'task_created', summary: '   ' },
      ),
    ).toThrow();
    expect(storage.repo.getFullDashboardState().tasks.some((t) => t.id === 't-rollback')).toBe(
      false,
    );
    expect(storage.repo.consumePendingUserEvents()).toHaveLength(0);

    // 2. Valid atomic task update records both task change and user_event in one commit
    const updated = storage.repo.updateTask(
      { taskId: 't-1', title: 'Renamed Atomically', actor: 'user' },
      (t) => ({ eventType: 'task_edited', summary: `Renamed ${t.title}` }),
    );
    expect(updated.title).toBe('Renamed Atomically');
    const events = storage.repo.consumePendingUserEvents();
    expect(events).toHaveLength(1);
    expect(events[0]?.summary).toBe('Renamed Renamed Atomically');

    // 3. createApprovalWithArchitecture with non-existent taskId leaves ZERO orphaned architecture_versions
    expect(() =>
      storage.repo.createApprovalWithArchitecture({
        taskId: 'missing-task-id',
        summary: 'Orphan Check',
        mermaidCode: 'flowchart LR\n  A --> B',
      }),
    ).toThrow();
    expect(storage.repo.getFullDashboardState().architectureVersions).toHaveLength(0);

    // 4. createApprovalWithArchitecture with valid taskId commits both atomically
    const atomicApproval = storage.repo.createApprovalWithArchitecture({
      taskId: 't-1',
      summary: 'Approve v2 Design',
      mermaidCode: 'flowchart LR\n  WebUI --> API',
    });
    expect(atomicApproval.architectureVersion?.id).toBeGreaterThan(0);
    expect(atomicApproval.approval.architectureVersionId).toBe(
      atomicApproval.architectureVersion?.id,
    );
  });
});
