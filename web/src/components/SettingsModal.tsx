import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { AgentModel, ProjectSettings } from '../types.js';

interface SettingsModalProps {
  open: boolean;
  settings: ProjectSettings;
  repoDir: string;
  serverUrl: string;
  agents: readonly AgentModel[];
  onClose: () => void;
  onSave: (payload: Partial<ProjectSettings>) => Promise<void>;
}

export function SettingsModal({
  open,
  settings,
  repoDir,
  serverUrl,
  agents,
  onClose,
  onSave,
}: SettingsModalProps) {
  const [projectName, setProjectName] = useState(settings.projectName);
  const [maxRetryWarning, setMaxRetryWarning] = useState(settings.maxRetryWarning);
  const [stuckTaskMinutes, setStuckTaskMinutes] = useState(settings.stuckTaskMinutes);
  const [agentIdleMinutes, setAgentIdleMinutes] = useState(settings.agentIdleMinutes);
  const [approvalWaitSec, setApprovalWaitSec] = useState(settings.approvalWaitSec);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wasOpenRef = useRef(false);

  // Sync draft fields ONLY when transitioning closed -> open so SSE refreshes never wipe unsaved edits
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setProjectName(settings.projectName);
      setMaxRetryWarning(settings.maxRetryWarning);
      setStuckTaskMinutes(settings.stuckTaskMinutes);
      setAgentIdleMinutes(settings.agentIdleMinutes);
      setApprovalWaitSec(settings.approvalWaitSec);
      setError(null);
    }
    wasOpenRef.current = open;
  }, [open, settings]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  const handleSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!projectName.trim() || saving) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave({
        projectName: projectName.trim(),
        maxRetryWarning,
        stuckTaskMinutes,
        agentIdleMinutes,
        approvalWaitSec,
      });
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Nexus Board Settings"
        onClick={(e) => e.stopPropagation()}
        className="nb-panel max-h-[90vh] w-full max-w-lg overflow-y-auto"
      >
        <div className="flex items-center justify-between border-b border-[var(--ux-line)] px-5 py-3.5">
          <h2 className="text-[15px] font-bold tracking-tight text-[var(--ux-ink)]">
            Settings &amp; Local Info
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="nb-btn-ghost px-2.5 py-1 text-xs font-semibold"
          >
            Esc
          </button>
        </div>

        <form
          onSubmit={(e) => {
            void handleSubmit(e);
          }}
          className="space-y-4 p-5"
        >
          <div className="nb-mono rounded-xl bg-[var(--ux-surface)] p-3.5 text-[11px] text-[var(--ux-ink-2)] shadow-[inset_0_0_0_1px_var(--ux-line)]">
            <div className="truncate">
              <span className="text-[var(--ux-ink-3)]">Repo:</span>{' '}
              <span className="text-[var(--ux-ink)]">{repoDir}</span>
            </div>
            <div className="mt-1 truncate">
              <span className="text-[var(--ux-ink-3)]">URL:</span>{' '}
              <span className="font-semibold text-[var(--ux-accent)]">{serverUrl}</span> (100%
              localhost)
            </div>
            <div className="mt-1">
              <span className="text-[var(--ux-ink-3)]">Agents:</span>{' '}
              {agents.length === 0
                ? 'None connected yet'
                : agents.map((a) => `${a.name} (${a.status})`).join(', ')}
            </div>
          </div>

          <div>
            <label htmlFor="set-name" className="mb-1 block text-xs font-medium text-[var(--ux-ink-2)]">
              Project Name
            </label>
            <input
              id="set-name"
              type="text"
              required
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              className="nb-input w-full px-3 py-2 text-xs"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="set-retry" className="mb-1 block text-xs font-medium text-[var(--ux-ink-2)]">
                Max Retry Warning
              </label>
              <input
                id="set-retry"
                type="number"
                required
                step={1}
                min={1}
                max={100}
                value={maxRetryWarning}
                onChange={(e) =>
                  setMaxRetryWarning(Math.max(1, Math.trunc(Number(e.target.value) || 1)))
                }
                className="nb-input nb-mono nb-tabular w-full px-3 py-2 text-xs"
              />
            </div>

            <div>
              <label htmlFor="set-stuck" className="mb-1 block text-xs font-medium text-[var(--ux-ink-2)]">
                Stuck Task Alert (min)
              </label>
              <input
                id="set-stuck"
                type="number"
                required
                step={1}
                min={1}
                max={1440}
                value={stuckTaskMinutes}
                onChange={(e) =>
                  setStuckTaskMinutes(Math.max(1, Math.trunc(Number(e.target.value) || 1)))
                }
                className="nb-input nb-mono nb-tabular w-full px-3 py-2 text-xs"
              />
            </div>

            <div>
              <label htmlFor="set-idle" className="mb-1 block text-xs font-medium text-[var(--ux-ink-2)]">
                Agent Idle Timeout (min)
              </label>
              <input
                id="set-idle"
                type="number"
                required
                step={1}
                min={1}
                max={1440}
                value={agentIdleMinutes}
                onChange={(e) =>
                  setAgentIdleMinutes(Math.max(1, Math.trunc(Number(e.target.value) || 1)))
                }
                className="nb-input nb-mono nb-tabular w-full px-3 py-2 text-xs"
              />
            </div>

            <div>
              <label htmlFor="set-wait" className="mb-1 block text-xs font-medium text-[var(--ux-ink-2)]">
                Hybrid Approval Wait (sec)
              </label>
              <input
                id="set-wait"
                type="number"
                required
                step={1}
                min={1}
                max={300}
                value={approvalWaitSec}
                onChange={(e) =>
                  setApprovalWaitSec(Math.max(1, Math.trunc(Number(e.target.value) || 1)))
                }
                className="nb-input nb-mono nb-tabular w-full px-3 py-2 text-xs"
              />
            </div>
          </div>

          {error && (
            <p className="text-xs font-medium" style={{ color: 'var(--ux-danger)' }}>
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2 border-t border-[var(--ux-line)] pt-3.5">
            <button
              type="button"
              onClick={onClose}
              className="nb-btn-ghost px-3.5 py-1.5 text-xs font-semibold"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !projectName.trim()}
              className="nb-btn-primary px-4 py-1.5 text-xs disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save Settings'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
