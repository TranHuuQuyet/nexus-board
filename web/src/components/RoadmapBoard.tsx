// Lucian UX/UI Prompt #255 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#255
import { useState, type DragEvent, type FormEvent } from 'react';
import { computeTaskAlerts } from '../lib/radar.js';
import '../styles/lucian-elements.css';
import type {
  AgentModel,
  ApprovalModel,
  BoardMode,
  CodeDriftReport,
  PhaseModel,
  ProjectSettings,
  TaskModel,
  TaskStatus,
} from '../types.js';
import { LucianInlineAlert } from './lucian/LucianInlineAlert.js';
import { LucianSlidingTabs, type LucianSlidingTabOption } from './lucian/LucianSlidingTabs.js';

interface RoadmapBoardProps {
  phases: readonly PhaseModel[];
  tasks: readonly TaskModel[];
  agents: readonly AgentModel[];
  approvals: readonly ApprovalModel[];
  settings: ProjectSettings;
  drift: CodeDriftReport;
  nodeFilter: string | null;
  onClearNodeFilter: () => void;
  onJumpToNode: (nodeId: string) => void;
  onSelectTask: (taskId: string) => void;
  onCreateTask: (payload: {
    phaseId: string;
    title: string;
    archNodeId?: string | null;
  }) => Promise<void>;
  onUpdateTask: (
    taskId: string,
    payload: { status?: TaskStatus; sortOrder?: number },
  ) => Promise<void>;
  onReorderTasks: (updates: ReadonlyArray<{ taskId: string; sortOrder: number }>) => Promise<void>;
}

const BOARD_MODE_TABS: ReadonlyArray<LucianSlidingTabOption<BoardMode>> = [
  { value: 'phases', label: 'Phase List' },
  { value: 'kanban', label: 'Kanban (4 Col)' },
];

const STATUS_META: Record<TaskStatus, { label: string; colorVar: string }> = {
  todo: { label: 'Todo', colorVar: 'var(--ux-ink-3)' },
  in_progress: { label: 'In Progress', colorVar: 'var(--ux-accent)' },
  needs_review: { label: 'Needs Review', colorVar: 'var(--ux-warn)' },
  blocked: { label: 'Blocked', colorVar: 'var(--ux-danger)' },
  done: { label: 'Done', colorVar: 'var(--ux-mint)' },
};

interface KanbanColumnDef {
  id: 'todo' | 'in_progress' | 'review_blocked' | 'done';
  title: string;
  dotColor: string;
  targetDropStatus: TaskStatus;
  matches: (status: TaskStatus) => boolean;
}

const KANBAN_COLUMNS: readonly KanbanColumnDef[] = [
  {
    id: 'todo',
    title: 'Todo',
    dotColor: 'var(--ux-ink-3)',
    targetDropStatus: 'todo',
    matches: (s) => s === 'todo',
  },
  {
    id: 'in_progress',
    title: 'In Progress',
    dotColor: 'var(--ux-accent)',
    targetDropStatus: 'in_progress',
    matches: (s) => s === 'in_progress',
  },
  {
    id: 'review_blocked',
    title: 'Review / Blocked',
    dotColor: 'var(--ux-warn)',
    targetDropStatus: 'needs_review',
    matches: (s) => s === 'needs_review' || s === 'blocked',
  },
  {
    id: 'done',
    title: 'Done',
    dotColor: 'var(--ux-mint)',
    targetDropStatus: 'done',
    matches: (s) => s === 'done',
  },
];

export function RoadmapBoard({
  phases,
  tasks,
  agents,
  approvals,
  settings,
  drift,
  nodeFilter,
  onClearNodeFilter,
  onJumpToNode,
  onSelectTask,
  onCreateTask,
  onUpdateTask,
  onReorderTasks,
}: RoadmapBoardProps) {
  const [boardMode, setBoardMode] = useState<BoardMode>('phases');
  const [collapsedPhases, setCollapsedPhases] = useState<Record<string, boolean>>({});
  const [addingPhaseId, setAddingPhaseId] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState('');
  const [newArchNodeId, setNewArchNodeId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [boardError, setBoardError] = useState<string | null>(null);
  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<string | null>(null);

  const agentNameById = new Map(agents.map((a) => [a.id, a.name]));
  const pendingApprovalByTask = new Map(
    approvals.filter((a) => a.status === 'pending').map((a) => [a.taskId, a]),
  );

  const filteredTasks = nodeFilter ? tasks.filter((t) => t.archNodeId === nodeFilter) : tasks;
  const totalCount = filteredTasks.length;
  const doneCount = filteredTasks.filter((t) => t.status === 'done').length;
  const overallPct = totalCount === 0 ? 0 : Math.round((doneCount / totalCount) * 100);
  const nowMs = Date.now();

  const togglePhase = (phaseId: string): void => {
    setCollapsedPhases((prev) => ({ ...prev, [phaseId]: !prev[phaseId] }));
  };

  const handleAddSubmit = async (e: FormEvent, phaseId: string): Promise<void> => {
    e.preventDefault();
    const title = newTitle.trim();
    if (!title || submitting) {
      return;
    }
    setSubmitting(true);
    setBoardError(null);
    try {
      await onCreateTask({
        phaseId,
        title,
        archNodeId: newArchNodeId.trim() || null,
      });
      setNewTitle('');
      setNewArchNodeId('');
      setAddingPhaseId(null);
    } catch (err: unknown) {
      setBoardError(err instanceof Error ? err.message : 'Failed to create task');
    } finally {
      setSubmitting(false);
    }
  };

  const handleMovePriority = async (
    phaseTasks: readonly TaskModel[],
    index: number,
    direction: -1 | 1,
  ): Promise<void> => {
    const targetIdx = index + direction;
    const current = phaseTasks[index];
    const target = phaseTasks[targetIdx];
    if (!current || !target || submitting) {
      return;
    }
    setSubmitting(true);
    setBoardError(null);
    try {
      // Swap inside a normalized 0..n-1 order so tied sortOrder values never jump past neighbors
      const reordered = [...phaseTasks];
      reordered[index] = target;
      reordered[targetIdx] = current;

      const updates: Array<{ taskId: string; sortOrder: number }> = [];
      reordered.forEach((task, newOrder) => {
        if (task.sortOrder !== newOrder) {
          updates.push({ taskId: task.id, sortOrder: newOrder });
        }
      });

      if (updates.length > 0) {
        await onReorderTasks(updates);
      }
    } catch (err: unknown) {
      setBoardError(err instanceof Error ? err.message : 'Failed to reorder task');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDropOnColumn = async (
    e: DragEvent<HTMLDivElement>,
    col: KanbanColumnDef,
  ): Promise<void> => {
    e.preventDefault();
    setDragOverCol(null);
    const taskId = draggingTaskId ?? e.dataTransfer.getData('text/plain');
    setDraggingTaskId(null);
    if (!taskId || submitting) {
      return;
    }
    const task = tasks.find((t) => t.id === taskId);
    // Avoid silently rewriting 'blocked' -> 'needs_review' when dropped back into Review / Blocked
    if (!task || col.matches(task.status)) {
      return;
    }
    setSubmitting(true);
    setBoardError(null);
    try {
      await onUpdateTask(taskId, { status: col.targetDropStatus });
    } catch (err: unknown) {
      setBoardError(err instanceof Error ? err.message : 'Failed to update task status');
    } finally {
      setSubmitting(false);
    }
  };

  const renderTaskCard = (
    task: TaskModel,
    phaseTasks?: readonly TaskModel[],
    indexInPhase?: number,
    isKanbanDone?: boolean,
  ) => {
    const meta = STATUS_META[task.status];
    const alerts = computeTaskAlerts(task, settings, nowMs);
    const driftedFiles = drift.driftedTasks[task.id] ?? [];
    const pendingApp = pendingApprovalByTask.get(task.id);
    const agentLabel = task.assigneeAgentId
      ? agentNameById.get(task.assigneeAgentId) ?? task.assigneeAgentId
      : null;
    const isLifted = draggingTaskId === task.id;

    const ringAccent =
      alerts.isHighRetry || alerts.isStuck
        ? '0 0 0 1.5px color-mix(in srgb, var(--ux-danger) 55%, transparent)'
        : pendingApp
          ? '0 0 0 1.5px color-mix(in srgb, var(--ux-warn) 55%, transparent)'
          : undefined;

    return (
      <div
        key={task.id}
        draggable
        onDragStart={(e) => {
          setDraggingTaskId(task.id);
          e.dataTransfer.setData('text/plain', task.id);
        }}
        onDragEnd={() => {
          setDraggingTaskId(null);
          setDragOverCol(null);
        }}
        style={!isLifted && ringAccent ? { boxShadow: ringAccent } : undefined}
        className={`ux u255-cd group p-3${isLifted ? ' is-lift' : ''}`}
      >
        <div className="flex items-start justify-between gap-2">
          <button
            type="button"
            onClick={() => onSelectTask(task.id)}
            className="min-w-0 flex-1 text-left"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="nb-mono nb-tabular text-[11px] font-medium text-[var(--ux-ink-3)]">
                {task.id}
              </span>
              <span
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold"
                style={{
                  background: `color-mix(in srgb, ${meta.colorVar} 14%, transparent)`,
                  color: meta.colorVar,
                }}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ background: meta.colorVar }}
                />
                {meta.label}
              </span>
              {task.createdBy === 'user' && (
                <span className="rounded-full bg-[var(--ux-surface-2)] px-2 py-0.5 text-[10px] font-semibold text-[var(--ux-ink-2)]">
                  User
                </span>
              )}
            </div>
            <p
              className={`mt-1.5 text-[13.5px] font-semibold tracking-tight transition-colors group-hover:text-[var(--ux-accent)] ${
                isKanbanDone
                  ? 'text-[var(--ux-ink-3)] line-through decoration-[1.5px]'
                  : 'text-[var(--ux-ink)]'
              }`}
            >
              {task.title}
            </p>
          </button>

          {/* Priority Up/Down for Phase List */}
          {phaseTasks && indexInPhase !== undefined && (
            <div className="flex shrink-0 items-center gap-0.5 opacity-80 group-hover:opacity-100">
              <button
                type="button"
                disabled={indexInPhase === 0 || submitting}
                onClick={() => {
                  void handleMovePriority(phaseTasks, indexInPhase, -1);
                }}
                aria-label={`Move ${task.title} up`}
                className="rounded-lg p-1 text-[var(--ux-ink-3)] hover:bg-[var(--ux-surface-2)] hover:text-[var(--ux-ink)] disabled:opacity-30"
              >
                <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                  <path d="M18 15l-6-6-6 6" />
                </svg>
              </button>
              <button
                type="button"
                disabled={indexInPhase === phaseTasks.length - 1 || submitting}
                onClick={() => {
                  void handleMovePriority(phaseTasks, indexInPhase, 1);
                }}
                aria-label={`Move ${task.title} down`}
                className="rounded-lg p-1 text-[var(--ux-ink-3)] hover:bg-[var(--ux-surface-2)] hover:text-[var(--ux-ink)] disabled:opacity-30"
              >
                <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </button>
            </div>
          )}

          {/* Lucian #255 Done check indicator on Kanban Done column */}
          {isKanbanDone && (
            <span
              aria-hidden="true"
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
              style={{
                background: 'var(--ux-mint)',
                color: 'var(--ux-accent-ink)',
              }}
            >
              <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
                <path d="M5.5 12.5l4.2 4.2L18.5 8" />
              </svg>
            </span>
          )}
        </div>

        {/* Metadata Chips Row */}
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px]">
          {task.archNodeId && (
            <button
              type="button"
              onClick={() => onJumpToNode(task.archNodeId!)}
              title="Highlight this module on Architecture Radar"
              className="nb-mono rounded-full bg-[var(--ux-accent-soft)] px-2 py-0.5 font-semibold text-[var(--ux-accent)] transition-opacity hover:opacity-80"
            >
              #{task.archNodeId}
            </button>
          )}

          {agentLabel && (
            <span className="rounded-full bg-[var(--ux-surface-2)] px-2 py-0.5 font-medium text-[var(--ux-ink-2)]">
              @{agentLabel}
            </span>
          )}

          {alerts.durationLabel && (
            <span
              className="nb-mono nb-tabular rounded-full px-2 py-0.5 font-semibold"
              style={{
                background: alerts.isStuck
                  ? 'color-mix(in srgb, var(--ux-danger) 15%, transparent)'
                  : 'var(--ux-surface-2)',
                color: alerts.isStuck ? 'var(--ux-danger)' : 'var(--ux-ink-3)',
              }}
            >
              {alerts.isStuck ? `Stuck ${alerts.durationLabel}` : alerts.durationLabel}
            </span>
          )}

          {task.retryCount > 0 && (
            <span
              className="nb-mono nb-tabular rounded-full px-2 py-0.5 font-semibold"
              style={{
                background: alerts.isHighRetry
                  ? 'color-mix(in srgb, var(--ux-danger) 16%, transparent)'
                  : 'color-mix(in srgb, var(--ux-warn) 16%, transparent)',
                color: alerts.isHighRetry ? 'var(--ux-danger)' : 'var(--ux-warn)',
              }}
            >
              retries: {task.retryCount}
            </span>
          )}

          {driftedFiles.length > 0 && (
            <span
              className="rounded-full px-2 py-0.5 font-semibold"
              style={{
                background: 'color-mix(in srgb, var(--ux-warn) 16%, transparent)',
                color: 'var(--ux-warn)',
              }}
              title={`Unmapped Git changes: ${driftedFiles.join(', ')}`}
            >
              Code Drift ({driftedFiles.length})
            </span>
          )}

          {pendingApp && (
            <button
              type="button"
              onClick={() => onSelectTask(task.id)}
              className="ml-auto rounded-full px-2.5 py-0.5 font-bold transition-transform active:scale-95"
              style={{
                background: 'var(--ux-warn)',
                color: 'var(--ux-accent-ink)',
              }}
            >
              Review
            </button>
          )}
        </div>

        {task.gitSummary && (
          <p
            className="nb-mono mt-2 truncate text-[11px] font-medium"
            style={{ color: 'var(--ux-mint)' }}
            title={task.gitSummary}
          >
            git: {task.gitSummary}
          </p>
        )}
      </div>
    );
  };

  return (
    <section className="nb-panel p-3.5 sm:p-5">
      {boardError && (
        <div className="mb-3">
          <LucianInlineAlert
            tone="danger"
            title="Action failed"
            message={boardError}
            onDismiss={() => setBoardError(null)}
          />
        </div>
      )}

      {/* Sub-toolbar */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2.5">
            <div className="h-2 w-28 overflow-hidden rounded-full bg-[var(--ux-surface-3)]">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{ width: `${overallPct}%`, background: 'var(--ux-grad)' }}
              />
            </div>
            <span className="nb-mono nb-tabular text-xs font-bold text-[var(--ux-ink-2)]">
              {doneCount}/{totalCount} ({overallPct}%)
            </span>
          </div>

          {nodeFilter && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--ux-accent-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--ux-accent)]">
              Module: <strong className="nb-mono">#{nodeFilter}</strong>
              <button
                type="button"
                onClick={onClearNodeFilter}
                aria-label="Clear module filter"
                className="ml-0.5 hover:opacity-70"
              >
                &times;
              </button>
            </span>
          )}
        </div>

        <LucianSlidingTabs
          ariaLabel="Board View Mode"
          options={BOARD_MODE_TABS}
          value={boardMode}
          onChange={setBoardMode}
        />
      </div>

      {/* Mode 1: Phase Accordion List */}
      {boardMode === 'phases' ? (
        <div className="space-y-3">
          {phases.map((phase) => {
            const phaseTasks = filteredTasks
              .filter((t) => t.phaseId === phase.id)
              .sort((a, b) => a.sortOrder - b.sortOrder);
            const phaseDone = phaseTasks.filter((t) => t.status === 'done').length;
            const phasePct =
              phaseTasks.length === 0 ? 0 : Math.round((phaseDone / phaseTasks.length) * 100);
            const isCollapsed = collapsedPhases[phase.id] === true;

            return (
              <div key={phase.id} className="nb-card overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <button
                    type="button"
                    onClick={() => togglePhase(phase.id)}
                    aria-expanded={!isCollapsed}
                    className="flex min-w-0 items-center gap-2 text-left"
                  >
                    <span className="text-[11px] text-[var(--ux-ink-3)]">
                      {isCollapsed ? '▶' : '▼'}
                    </span>
                    <span className="truncate text-[14px] font-bold tracking-tight text-[var(--ux-ink)]">
                      {phase.title}
                    </span>
                    <span className="nb-mono nb-tabular shrink-0 rounded-full bg-[var(--ux-surface-2)] px-2 py-0.5 text-[11px] font-semibold text-[var(--ux-ink-2)]">
                      {phaseDone}/{phaseTasks.length} · {phasePct}%
                    </span>
                  </button>

                  <div className="flex items-center gap-2.5">
                    <div className="hidden h-1.5 w-20 overflow-hidden rounded-full bg-[var(--ux-surface-3)] sm:block">
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{ width: `${phasePct}%`, background: 'var(--ux-mint)' }}
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setCollapsedPhases((prev) => ({ ...prev, [phase.id]: false }));
                        setAddingPhaseId(addingPhaseId === phase.id ? null : phase.id);
                      }}
                      className="nb-btn-ghost px-2.5 py-1 text-xs font-semibold text-[var(--ux-ink)]"
                    >
                      + Add Task
                    </button>
                  </div>
                </div>

                {!isCollapsed && (
                  <div className="space-y-2 border-t border-[var(--ux-line)] bg-[var(--ux-surface-2)]/45 p-3">
                    {addingPhaseId === phase.id && (
                      <form
                        onSubmit={(e) => {
                          void handleAddSubmit(e, phase.id);
                        }}
                        className="flex flex-wrap items-center gap-2 rounded-xl bg-[var(--ux-surface)] p-2.5 shadow-[0_0_0_1.5px_var(--ux-accent)]"
                      >
                        <input
                          id={`new-task-title-${phase.id}`}
                          name="newTaskTitle"
                          type="text"
                          required
                          autoFocus
                          value={newTitle}
                          onChange={(e) => setNewTitle(e.target.value)}
                          placeholder="New task title..."
                          className="nb-input min-w-[180px] flex-1 px-2.5 py-1.5 text-xs"
                        />
                        <input
                          id={`new-task-arch-${phase.id}`}
                          name="newTaskArchNodeId"
                          type="text"
                          value={newArchNodeId}
                          onChange={(e) => setNewArchNodeId(e.target.value)}
                          placeholder="#ArchNodeId (optional)"
                          className="nb-input nb-mono w-40 px-2.5 py-1.5 text-xs"
                        />
                        <button
                          type="submit"
                          disabled={submitting || !newTitle.trim()}
                          className="nb-btn-primary px-3 py-1.5 text-xs disabled:opacity-50"
                        >
                          {submitting ? 'Adding…' : 'Add'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setAddingPhaseId(null)}
                          className="px-2 py-1 text-xs font-medium text-[var(--ux-ink-3)] hover:text-[var(--ux-ink)]"
                        >
                          Cancel
                        </button>
                      </form>
                    )}

                    {phaseTasks.length === 0 ? (
                      <p className="py-2 text-xs text-[var(--ux-ink-3)]">No tasks in this phase.</p>
                    ) : (
                      phaseTasks.map((task, idx) => renderTaskCard(task, phaseTasks, idx, false))
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        /* Mode 2: Lucian #255 Responsive 4-Column Kanban */
        <div className="ux grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          {KANBAN_COLUMNS.map((col) => {
            const colTasks = filteredTasks.filter((t) => col.matches(t.status));
            const isOver = dragOverCol === col.id;
            const draggedTask = draggingTaskId
              ? tasks.find((t) => t.id === draggingTaskId) ?? null
              : null;
            const showDropGap = isOver && draggedTask !== null && !col.matches(draggedTask.status);

            return (
              <div
                key={col.id}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOverCol(col.id);
                }}
                onDragLeave={(e) => {
                  if (
                    !(
                      e.relatedTarget instanceof Node &&
                      e.currentTarget.contains(e.relatedTarget)
                    )
                  ) {
                    setDragOverCol(null);
                  }
                }}
                onDrop={(e) => {
                  void handleDropOnColumn(e, col);
                }}
                className={`u255-col flex min-h-[260px] flex-col${isOver ? ' is-over' : ''}`}
              >
                <div className="u255-ch">
                  <i style={{ background: col.dotColor }} aria-hidden="true" />
                  <span>{col.title}</span>
                  <b>{colTasks.length}</b>
                </div>
                <div className="flex-1 space-y-2">
                  {showDropGap && <div className="u255-ph">Drop to move to {col.title}</div>}
                  {colTasks.map((task) =>
                    renderTaskCard(task, undefined, undefined, col.id === 'done'),
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
