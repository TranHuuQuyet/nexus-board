import { useEffect, useRef, useState, type FormEvent } from 'react';
import { fetchTaskDetail } from '../api.js';
import type {
  CodeDriftReport,
  PendingPinDraft,
  ReviewAnnotation,
  TaskDetailView,
  TaskStatus,
} from '../types.js';
import { ApprovalReview } from './ApprovalReview.js';

interface TaskDrawerProps {
  taskId: string | null;
  drift: CodeDriftReport;
  externalNodePins: readonly PendingPinDraft[];
  onRemoveExternalPin: (index: number) => void;
  onClose: () => void;
  onUpdateTask: (
    taskId: string,
    payload: {
      title?: string;
      description?: string | null;
      status?: TaskStatus;
      archNodeId?: string | null;
    },
  ) => Promise<void>;
  onDeleteTask: (taskId: string) => Promise<void>;
  onResolveApproval: (
    approvalId: string,
    payload: {
      status: 'approved' | 'rejected';
      feedback?: string | null;
      annotations: ReviewAnnotation[];
    },
  ) => Promise<void>;
  onJumpToRadarForReview: () => void;
}

const ALL_STATUSES: readonly TaskStatus[] = [
  'todo',
  'in_progress',
  'needs_review',
  'blocked',
  'done',
];

export function TaskDrawer({
  taskId,
  drift,
  externalNodePins,
  onRemoveExternalPin,
  onClose,
  onUpdateTask,
  onDeleteTask,
  onResolveApproval,
  onJumpToRadarForReview,
}: TaskDrawerProps) {
  const [detail, setDetail] = useState<TaskDetailView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [status, setStatus] = useState<TaskStatus>('todo');
  const [archNodeId, setArchNodeId] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const activeTaskIdRef = useRef<string | null>(taskId);
  activeTaskIdRef.current = taskId;
  const mutationSeqRef = useRef(0);

  useEffect(() => {
    mutationSeqRef.current += 1;
    setDetail(null);
    setSaving(false);
    setError(null);
    setConfirmDelete(false);
    if (!taskId) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);

    fetchTaskDetail(taskId)
      .then((res) => {
        if (cancelled) {
          return;
        }
        setDetail(res);
        setTitle(res.task.title);
        setDescription(res.task.description ?? '');
        setStatus(res.task.status);
        setArchNodeId(res.task.archNodeId ?? '');
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load task details');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [taskId]);

  useEffect(() => {
    if (!taskId) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [taskId, onClose]);

  if (!taskId) {
    return null;
  }

  const handleSave = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!title.trim() || saving) {
      return;
    }
    setSaving(true);
    setError(null);
    const targetId = taskId;
    const seq = ++mutationSeqRef.current;
    try {
      await onUpdateTask(targetId, {
        title: title.trim(),
        description: description.trim() || null,
        status,
        archNodeId: archNodeId.trim() || null,
      });
      const refreshed = await fetchTaskDetail(targetId);
      if (activeTaskIdRef.current === targetId && mutationSeqRef.current === seq) {
        setDetail(refreshed);
      }
    } catch (err: unknown) {
      if (activeTaskIdRef.current === targetId && mutationSeqRef.current === seq) {
        setError(err instanceof Error ? err.message : 'Failed to update task');
      }
    } finally {
      if (activeTaskIdRef.current === targetId && mutationSeqRef.current === seq) {
        setSaving(false);
      }
    }
  };

  const handleDelete = async (): Promise<void> => {
    if (saving) {
      return;
    }
    setSaving(true);
    setError(null);
    const targetId = taskId;
    const seq = ++mutationSeqRef.current;
    try {
      await onDeleteTask(targetId);
      if (activeTaskIdRef.current === targetId && mutationSeqRef.current === seq) {
        onClose();
      }
    } catch (err: unknown) {
      if (activeTaskIdRef.current === targetId && mutationSeqRef.current === seq) {
        setError(err instanceof Error ? err.message : 'Failed to delete task');
      }
    } finally {
      if (activeTaskIdRef.current === targetId && mutationSeqRef.current === seq) {
        setSaving(false);
      }
    }
  };

  const pendingApproval = detail?.approvals.find((a) => a.status === 'pending') ?? null;
  const driftedFiles = drift.driftedTasks[taskId] ?? [];

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/55 p-2 backdrop-blur-[2px] sm:p-3"
      onClick={onClose}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Task Details"
        onClick={(e) => e.stopPropagation()}
        className="nb-panel flex h-full w-full max-w-xl flex-col overflow-hidden"
      >
        <div className="flex items-center justify-between border-b border-[var(--ux-line)] px-5 py-3.5">
          <div className="min-w-0">
            <span className="nb-mono text-xs text-[var(--ux-ink-3)]">{taskId}</span>
            <h2 className="truncate text-[15px] font-bold tracking-tight text-[var(--ux-ink)]">
              {detail?.task.title ?? 'Task Detail'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close drawer"
            className="nb-btn-ghost px-2.5 py-1 text-xs font-semibold"
          >
            Esc
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-5">
          {loading && <p className="text-xs text-[var(--ux-ink-3)]">Loading task details…</p>}
          {error && (
            <div
              role="alert"
              className="rounded-xl p-3 text-xs font-medium"
              style={{
                background: 'color-mix(in srgb, var(--ux-danger) 12%, var(--ux-surface))',
                color: 'var(--ux-danger)',
                boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--ux-danger) 30%, transparent)',
              }}
            >
              {error}
            </div>
          )}

          {detail && (
            <>
              {pendingApproval && (
                <ApprovalReview
                  key={pendingApproval.id}
                  approval={pendingApproval}
                  externalPins={externalNodePins}
                  onRemoveExternalPin={onRemoveExternalPin}
                  onOpenRadar={onJumpToRadarForReview}
                  onResolve={async (payload) => {
                    const targetId = taskId;
                    await onResolveApproval(pendingApproval.id, payload);
                    const refreshed = await fetchTaskDetail(targetId);
                    if (activeTaskIdRef.current === targetId) {
                      setDetail(refreshed);
                    }
                  }}
                />
              )}

              {(detail.task.gitSummary || driftedFiles.length > 0) && (
                <div className="nb-card p-3.5 text-xs">
                  <div className="font-bold text-[var(--ux-ink)]">Git Verification</div>
                  {detail.task.gitSummary && (
                    <p className="nb-mono mt-1 font-medium" style={{ color: 'var(--ux-mint)' }}>
                      {detail.task.gitSummary}
                    </p>
                  )}
                  {driftedFiles.length > 0 && (
                    <div
                      className="mt-2 rounded-xl p-2.5"
                      style={{
                        background: 'color-mix(in srgb, var(--ux-warn) 12%, var(--ux-surface))',
                        color: 'var(--ux-warn)',
                      }}
                    >
                      <strong>Code Drift detected:</strong> Modified outside Roadmap —{' '}
                      <span className="nb-mono">{driftedFiles.join(', ')}</span>
                    </div>
                  )}
                </div>
              )}

              <form
                onSubmit={(e) => {
                  void handleSave(e);
                }}
                className="nb-card space-y-3 p-4"
              >
                <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--ux-ink-3)]">
                  Edit Task · 2-Way Control
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--ux-ink-2)]" htmlFor="td-title">
                    Title
                  </label>
                  <input
                    id="td-title"
                    type="text"
                    required
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className="nb-input w-full px-3 py-1.5 text-xs"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[var(--ux-ink-2)]" htmlFor="td-status">
                      Status
                    </label>
                    <select
                      id="td-status"
                      value={status}
                      onChange={(e) => setStatus(e.target.value as TaskStatus)}
                      className="nb-input w-full px-3 py-1.5 text-xs"
                    >
                      {ALL_STATUSES.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-medium text-[var(--ux-ink-2)]" htmlFor="td-arch">
                      Architecture Node ID
                    </label>
                    <input
                      id="td-arch"
                      type="text"
                      value={archNodeId}
                      onChange={(e) => setArchNodeId(e.target.value)}
                      placeholder="e.g. AuthAPI"
                      className="nb-input nb-mono w-full px-3 py-1.5 text-xs"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--ux-ink-2)]" htmlFor="td-desc">
                    Description / Instructions
                  </label>
                  <textarea
                    id="td-desc"
                    rows={3}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Add requirements or guidance for the AI agent..."
                    className="nb-input w-full px-3 py-2 text-xs"
                  />
                </div>

                <div className="flex items-center justify-between pt-1">
                  {confirmDelete ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => {
                          void handleDelete();
                        }}
                        className="rounded-lg px-2.5 py-1 text-xs font-bold disabled:opacity-50"
                        style={{
                          background: 'var(--ux-danger)',
                          color: 'var(--ux-accent-ink)',
                        }}
                      >
                        Confirm Delete
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(false)}
                        className="text-xs font-medium text-[var(--ux-ink-3)] hover:text-[var(--ux-ink)]"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(true)}
                      className="text-xs font-semibold hover:opacity-80"
                      style={{ color: 'var(--ux-danger)' }}
                    >
                      Delete Task
                    </button>
                  )}

                  <button
                    type="submit"
                    disabled={saving || !title.trim()}
                    className="nb-btn-primary px-3.5 py-1.5 text-xs disabled:opacity-50"
                  >
                    {saving ? 'Saving…' : 'Save Changes'}
                  </button>
                </div>
              </form>

              {detail.approvals.filter((a) => a.status !== 'pending').length > 0 && (
                <div>
                  <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wider text-[var(--ux-ink-3)]">
                    Past Milestone Reviews
                  </h3>
                  <div className="space-y-2">
                    {detail.approvals
                      .filter((a) => a.status !== 'pending')
                      .map((app) => (
                        <div key={app.id} className="nb-card p-3 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-[var(--ux-ink)]">{app.summary}</span>
                            <span
                              className="rounded-full px-2 py-0.5 text-[10px] font-bold uppercase"
                              style={{
                                background:
                                  app.status === 'approved'
                                    ? 'color-mix(in srgb, var(--ux-mint) 16%, transparent)'
                                    : 'color-mix(in srgb, var(--ux-danger) 16%, transparent)',
                                color:
                                  app.status === 'approved'
                                    ? 'var(--ux-mint)'
                                    : 'var(--ux-danger)',
                              }}
                            >
                              {app.status}
                            </span>
                          </div>
                          {app.feedback && (
                            <p className="mt-1 text-[var(--ux-ink-2)]">Feedback: {app.feedback}</p>
                          )}
                          {app.annotations.length > 0 && (
                            <ul className="mt-2 space-y-1 border-t border-[var(--ux-line)] pt-2">
                              {app.annotations.map((ann, idx) => (
                                <li
                                  key={`${ann.targetType}-${ann.targetId}-${idx}`}
                                  className="text-[var(--ux-ink)]"
                                >
                                  <span
                                    className="nb-mono rounded-md px-1.5 py-0.5 text-[10px] font-bold"
                                    style={{
                                      background: 'var(--ux-accent-soft)',
                                      color: 'var(--ux-accent)',
                                    }}
                                  >
                                    {ann.targetType}:{ann.targetId}
                                  </span>{' '}
                                  {ann.comment}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      ))}
                  </div>
                </div>
              )}

              <div>
                <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wider text-[var(--ux-ink-3)]">
                  Activity Log ({detail.logs.length})
                </h3>
                {detail.logs.length === 0 ? (
                  <p className="text-xs text-[var(--ux-ink-3)]">No logs recorded yet.</p>
                ) : (
                  <ol className="space-y-1.5">
                    {detail.logs.map((log) => (
                      <li
                        key={log.id}
                        className="rounded-xl bg-[var(--ux-surface)] px-3 py-2 text-xs shadow-[inset_0_0_0_1px_var(--ux-line)]"
                      >
                        <div className="flex items-center justify-between text-[11px] text-[var(--ux-ink-3)]">
                          <span>
                            <strong className="text-[var(--ux-ink)]">{log.actor}</strong> &rarr;{' '}
                            <span className="nb-mono font-semibold text-[var(--ux-accent)]">
                              {log.status}
                            </span>
                          </span>
                          <span className="nb-mono nb-tabular text-[10px]">
                            {new Date(log.createdAt).toLocaleTimeString()}
                          </span>
                        </div>
                        {log.note && <p className="mt-0.5 text-[var(--ux-ink-2)]">{log.note}</p>}
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
