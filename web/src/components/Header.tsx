import type { SseConnectionState } from '../api.js';
import nexusLogoUrl from '../assets/nexus-logo.svg';
import type {
  ActiveView,
  AgentModel,
  ApprovalModel,
  DashboardTheme,
  TaskModel,
} from '../types.js';
import { LucianCopyButton } from './lucian/LucianCopyButton.js';
import { LucianSlidingTabs, type LucianSlidingTabOption } from './lucian/LucianSlidingTabs.js';
import { LucianThemeToggle } from './lucian/LucianThemeToggle.js';

export const WAKEUP_PROMPT =
  'Check the latest updates on Nexus Board (call roadmap_get) and continue.';

interface HeaderProps {
  projectName: string;
  gitBranch: string | null;
  sseState: SseConnectionState;
  activeView: ActiveView;
  onChangeView: (view: ActiveView) => void;
  theme: DashboardTheme;
  onChangeTheme: (next: DashboardTheme) => void;
  agents: readonly AgentModel[];
  pendingApprovals: readonly ApprovalModel[];
  alertTasks: readonly TaskModel[];
  hasPendingUserEvents: boolean;
  muted: boolean;
  onToggleMute: () => void;
  onOpenSettings: () => void;
  onReviewApproval: (approval: ApprovalModel) => void;
  onSelectTask: (taskId: string) => void;
}

const VIEW_TABS: ReadonlyArray<LucianSlidingTabOption<ActiveView>> = [
  { value: 'board', label: 'Roadmap Board' },
  { value: 'radar', label: 'Architecture Radar' },
];

export function Header({
  projectName,
  gitBranch,
  sseState,
  activeView,
  onChangeView,
  theme,
  onChangeTheme,
  agents,
  pendingApprovals,
  alertTasks,
  hasPendingUserEvents,
  muted,
  onToggleMute,
  onOpenSettings,
  onReviewApproval,
  onSelectTask,
}: HeaderProps) {
  const hasWorkingAgent = agents.some((a) => a.status === 'working');
  const firstPending = pendingApprovals[0] ?? null;
  const firstAlertTask = alertTasks[0] ?? null;

  return (
    <header className="nb-panel sticky top-2.5 z-30 overflow-visible">
      <div className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5 sm:px-5">
        {/* Left: Lucian Brand Mark + Project Name + Git Branch + SSE Pill */}
        <div className="flex min-w-0 items-center gap-2.5">
          <div
            className="flex h-9 shrink-0 items-center justify-center rounded-[10px] border border-[var(--g-border)] bg-[var(--g-pill)] px-2"
            aria-hidden="true"
          >
            <img
              src={nexusLogoUrl}
              alt=""
              className="h-5 w-auto select-none"
              draggable={false}
            />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-[14.5px] font-bold tracking-tight text-[var(--g-ink)]">
                {projectName}
              </h1>
              {gitBranch && (
                <span className="nb-mono hidden rounded-full bg-[var(--g-pill)] px-2 py-0.5 text-[11px] font-medium text-[var(--g-ink-2)] sm:inline-block">
                  {gitBranch}
                </span>
              )}
            </div>
            <div className="mt-0.5 flex items-center gap-2 text-[11px]">
              <span
                className="inline-flex items-center gap-1.5 font-semibold"
                style={{
                  color: sseState === 'live' ? 'var(--ux-mint)' : 'var(--ux-warn)',
                }}
                title={`Realtime SSE: ${sseState}`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    sseState === 'live' ? '' : 'animate-pulse'
                  }`}
                  style={{
                    background: sseState === 'live' ? 'var(--ux-mint)' : 'var(--ux-warn)',
                  }}
                />
                {sseState === 'live' ? 'Live Sync' : 'Reconnecting…'}
              </span>
            </div>
          </div>
        </div>

        {/* Center: Lucian #039 Sliding Pill Tabs */}
        <nav aria-label="Primary Views" className="order-3 w-full sm:order-2 sm:w-auto">
          <div className="flex justify-center">
            <LucianSlidingTabs
              ariaLabel="Primary Views"
              options={VIEW_TABS}
              value={activeView}
              onChange={onChangeView}
            />
          </div>
        </nav>

        {/* Right: Multi-Agent Pills + #219 Theme Toggle + Mute + Settings */}
        <div className="order-2 flex items-center gap-1.5 sm:order-3">
          {agents.length > 0 && (
            <div className="hidden items-center gap-1.5 lg:flex" aria-label="Connected Agents">
              {agents.slice(0, 3).map((agent) => {
                const isWorking = agent.status === 'working';
                return (
                  <span
                    key={agent.id}
                    className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-semibold"
                    style={{
                      background: isWorking
                        ? 'var(--ux-accent-soft)'
                        : 'var(--g-pill)',
                      color: isWorking ? 'var(--ux-accent)' : 'var(--g-ink-2)',
                    }}
                    title={`${agent.name} (${agent.role ?? 'agent'}) — ${agent.status}`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${isWorking ? 'animate-pulse' : ''}`}
                      style={{
                        background: isWorking ? 'var(--ux-accent)' : 'var(--ux-ink-3)',
                      }}
                    />
                    <span className="max-w-[96px] truncate">{agent.name}</span>
                  </span>
                );
              })}
            </div>
          )}

          <LucianThemeToggle theme={theme} onChangeTheme={onChangeTheme} />

          <button
            type="button"
            onClick={onToggleMute}
            aria-label={muted ? 'Unmute approval chime' : 'Mute approval chime'}
            title={muted ? 'Sound muted' : 'Approval chime enabled'}
            className="nb-btn-ghost flex h-[34px] w-[34px] items-center justify-center"
          >
            {muted ? (
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M11 5L6 9H2v6h4l5 4V5z" />
                <line x1="23" y1="9" x2="17" y2="15" />
                <line x1="17" y1="9" x2="23" y2="15" />
              </svg>
            ) : (
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M11 5L6 9H2v6h4l5 4V5z" />
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
              </svg>
            )}
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            aria-label="Open Settings"
            title="Settings & Info"
            className="nb-btn-ghost flex h-[34px] w-[34px] items-center justify-center"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
        </div>
      </div>

      {/* Action Required Strip */}
      {(firstPending || firstAlertTask) && (
        <div
          role="status"
          className={`border-t border-[var(--g-line)] px-3.5 py-2 text-xs sm:px-5${
            hasPendingUserEvents ? '' : ' rounded-b-[var(--g-r)]'
          }`}
          style={{
            background: firstPending
              ? 'color-mix(in srgb, var(--ux-warn) 11%, transparent)'
              : 'color-mix(in srgb, var(--ux-danger) 11%, transparent)',
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            {firstPending ? (
              <>
                <span className="min-w-0 flex-1 truncate font-semibold" style={{ color: 'var(--ux-warn)' }}>
                  Milestone Review Pending ({pendingApprovals.length}):{' '}
                  <span className="text-[var(--ux-ink)]">{firstPending.summary}</span>
                </span>
                <button
                  type="button"
                  onClick={() => onReviewApproval(firstPending)}
                  className="shrink-0 rounded-full px-3 py-1 text-xs font-bold transition-transform active:scale-95"
                  style={{
                    background: 'var(--ux-warn)',
                    color: 'var(--ux-accent-ink)',
                  }}
                >
                  Review &amp; Annotate
                </button>
              </>
            ) : firstAlertTask ? (
              <>
                <span className="min-w-0 flex-1 truncate font-semibold" style={{ color: 'var(--ux-danger)' }}>
                  Attention ({alertTasks.length} alert):{' '}
                  <span className="text-[var(--ux-ink)]">
                    [{firstAlertTask.id}] {firstAlertTask.title}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => onSelectTask(firstAlertTask.id)}
                  className="shrink-0 rounded-full px-3 py-1 text-xs font-bold transition-transform active:scale-95"
                  style={{
                    background: 'var(--ux-danger)',
                    color: 'var(--ux-accent-ink)',
                  }}
                >
                  Inspect Task
                </button>
              </>
            ) : null}
          </div>
        </div>
      )}

      {/* Honest 2-Way Wakeup Bar with Lucian #008 Copy Check Button */}
      {hasPendingUserEvents && (
        <div className="border-t border-[var(--g-line)] bg-[var(--ux-surface-2)]/70 px-3.5 py-2 text-xs sm:px-5 rounded-b-[var(--g-r)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {hasWorkingAgent ? (
              <span className="font-medium" style={{ color: 'var(--ux-accent)' }}>
                Updates queued — active AI agent will automatically receive them on its next MCP call.
              </span>
            ) : (
              <>
                <span className="text-[var(--ux-ink-2)]">
                  Updates queued while AI is idle. Paste into your IDE chat to wake the agent:
                </span>
                <LucianCopyButton
                  text={WAKEUP_PROMPT}
                  label="Copy Wakeup Prompt"
                  copiedLabel="Copied!"
                  variant="primary"
                />
              </>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
