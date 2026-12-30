import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createUserTask,
  deleteUserTask,
  fetchDashboardState,
  resolveMilestoneApproval,
  subscribeSseEvents,
  updateProjectSettings,
  updateUserTask,
  type SseConnectionState,
} from './api.js';
import { ArchitectureRadar } from './components/ArchitectureRadar.js';
import { EmptyState } from './components/EmptyState.js';
import { Header } from './components/Header.js';
import { LucianErrorWidget } from './components/lucian/LucianErrorWidget.js';
import { LucianInlineAlert } from './components/lucian/LucianInlineAlert.js';
import { RoadmapBoard } from './components/RoadmapBoard.js';
import { SettingsModal } from './components/SettingsModal.js';
import { TaskDrawer } from './components/TaskDrawer.js';
import { computeTaskAlerts } from './lib/radar.js';
import { playApprovalChime } from './lib/sound.js';
import { applyThemeToDocument, readInitialTheme } from './lib/theme.js';
import type {
  ActiveView,
  DashboardApiState,
  DashboardTheme,
  PendingPinDraft,
  ProjectSettings,
  ReviewAnnotation,
  TaskStatus,
} from './types.js';

export function App() {
  const [data, setData] = useState<DashboardApiState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sseState, setSseState] = useState<SseConnectionState>('connecting');

  const [theme, setTheme] = useState<DashboardTheme>(() => readInitialTheme());
  const [activeView, setActiveView] = useState<ActiveView>('board');
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [radarSelectedNodeId, setRadarSelectedNodeId] = useState<string | null>(null);
  const [boardNodeFilter, setBoardNodeFilter] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [muted, setMuted] = useState(false);
  const [nodePins, setNodePins] = useState<PendingPinDraft[]>([]);

  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const loadSeqRef = useRef(0);

  useEffect(() => {
    applyThemeToDocument(theme);
  }, [theme]);

  const loadState = useCallback(async (): Promise<void> => {
    const seq = ++loadSeqRef.current;
    try {
      const fresh = await fetchDashboardState();
      if (seq === loadSeqRef.current) {
        setData(fresh);
        setError(null);
      }
    } catch (err: unknown) {
      if (seq === loadSeqRef.current) {
        setError(err instanceof Error ? err.message : 'Failed to load dashboard state');
      }
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadState();

    const unsubscribe = subscribeSseEvents({
      onStateChange: setSseState,
      onReconnect: () => {
        void loadState();
      },
      onEvent: (event) => {
        if (event.type === 'approval_requested') {
          if (!mutedRef.current) {
            playApprovalChime();
          }
          void loadState();
        } else if (event.type === 'state_changed') {
          void loadState();
        }
      },
    });

    return unsubscribe;
  }, [loadState]);

  const pendingApprovals = useMemo(
    () => (data ? data.state.approvals.filter((a) => a.status === 'pending') : []),
    [data],
  );

  const alertTasks = useMemo(() => {
    if (!data) {
      return [];
    }
    const nowMs = Date.now();
    return data.state.tasks.filter((task) => {
      if (task.status === 'done') {
        return false;
      }
      const alert = computeTaskAlerts(task, data.state.settings, nowMs);
      return task.status === 'blocked' || alert.isHighRetry || alert.isStuck;
    });
  }, [data]);

  const handleCreateTask = async (payload: {
    phaseId: string;
    title: string;
    archNodeId?: string | null;
  }): Promise<void> => {
    await createUserTask(payload);
    await loadState();
  };

  const handleUpdateTask = async (
    taskId: string,
    payload: {
      title?: string;
      description?: string | null;
      status?: TaskStatus;
      sortOrder?: number;
      archNodeId?: string | null;
    },
  ): Promise<void> => {
    await updateUserTask(taskId, payload);
    await loadState();
  };

  const handleReorderTasks = async (
    updates: ReadonlyArray<{ taskId: string; sortOrder: number }>,
  ): Promise<void> => {
    for (const item of updates) {
      await updateUserTask(item.taskId, { sortOrder: item.sortOrder });
    }
    await loadState();
  };

  const handleDeleteTask = async (taskId: string): Promise<void> => {
    await deleteUserTask(taskId);
    await loadState();
  };

  const handleResolveApproval = async (
    approvalId: string,
    payload: {
      status: 'approved' | 'rejected';
      feedback?: string | null;
      annotations: ReviewAnnotation[];
    },
  ): Promise<void> => {
    await resolveMilestoneApproval(approvalId, payload);
    setNodePins([]);
    await loadState();
  };

  const handleSaveSettings = async (payload: Partial<ProjectSettings>): Promise<void> => {
    await updateProjectSettings(payload);
    await loadState();
  };

  if (loading && !data) {
    return (
      <div className="nb-shell flex items-center justify-center">
        <div className="nb-panel flex items-center gap-2.5 px-5 py-3.5 text-xs font-semibold text-[var(--ux-ink-2)]">
          <span
            className="h-2 w-2 animate-pulse rounded-full"
            style={{ background: 'var(--ux-accent)' }}
          />
          Connecting to Nexus Board…
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <LucianErrorWidget
        errorMessage={error ?? 'Local server is not responding on 127.0.0.1'}
        onRetry={loadState}
      />
    );
  }

  const isEmpty =
    data.state.phases.length === 0 && data.state.architectureVersions.length === 0;

  return (
    <div className="nb-shell">
      <div className="nb-shell-inner">
        <Header
          projectName={data.state.settings.projectName}
          gitBranch={data.projectMeta.gitBranch}
          sseState={sseState}
          activeView={activeView}
          onChangeView={setActiveView}
          theme={theme}
          onChangeTheme={setTheme}
          agents={data.state.agents}
          pendingApprovals={pendingApprovals}
          alertTasks={alertTasks}
          hasPendingUserEvents={data.hasPendingUserEvents}
          muted={muted}
          onToggleMute={() => setMuted((m) => !m)}
          onOpenSettings={() => setSettingsOpen(true)}
          onReviewApproval={(approval) => {
            if (approval.architectureVersionId) {
              setActiveView('radar');
            } else {
              setSelectedTaskId(approval.taskId);
            }
          }}
          onSelectTask={setSelectedTaskId}
        />

        {error && (
          <LucianInlineAlert
            tone="danger"
            title="Sync error"
            message={error}
            actionLabel="Retry"
            onAction={() => {
              void loadState();
            }}
            onDismiss={() => setError(null)}
          />
        )}

        <main>
          {isEmpty ? (
            <EmptyState serverUrl={data.projectMeta.serverUrl} />
          ) : activeView === 'board' ? (
            <RoadmapBoard
              phases={data.state.phases}
              tasks={data.state.tasks}
              agents={data.state.agents}
              approvals={data.state.approvals}
              settings={data.state.settings}
              drift={data.drift}
              nodeFilter={boardNodeFilter}
              onClearNodeFilter={() => setBoardNodeFilter(null)}
              onJumpToNode={(nodeId) => {
                setRadarSelectedNodeId(nodeId);
                setActiveView('radar');
              }}
              onSelectTask={setSelectedTaskId}
              onCreateTask={handleCreateTask}
              onUpdateTask={handleUpdateTask}
              onReorderTasks={handleReorderTasks}
            />
          ) : (
            <ArchitectureRadar
              versions={data.state.architectureVersions}
              tasks={data.state.tasks}
              agents={data.state.agents}
              drift={data.drift}
              theme={theme}
              pendingApproval={pendingApprovals[0] ?? null}
              initialSelectedNodeId={radarSelectedNodeId}
              nodePins={nodePins}
              onAddNodePin={(pin) => setNodePins((prev) => [...prev, pin])}
              onRemoveNodePin={(idx) => setNodePins((prev) => prev.filter((_, i) => i !== idx))}
              onSelectTask={setSelectedTaskId}
              onFilterBoardByNode={(nodeId) => {
                setBoardNodeFilter(nodeId);
                setActiveView('board');
              }}
              onResolveApproval={handleResolveApproval}
            />
          )}
        </main>
      </div>

      <TaskDrawer
        taskId={selectedTaskId}
        drift={data.drift}
        externalNodePins={nodePins}
        onRemoveExternalPin={(idx) => setNodePins((prev) => prev.filter((_, i) => i !== idx))}
        onClose={() => setSelectedTaskId(null)}
        onUpdateTask={handleUpdateTask}
        onDeleteTask={handleDeleteTask}
        onResolveApproval={handleResolveApproval}
        onJumpToRadarForReview={() => {
          setSelectedTaskId(null);
          setActiveView('radar');
        }}
      />

      <SettingsModal
        open={settingsOpen}
        settings={data.state.settings}
        repoDir={data.projectMeta.repoDir}
        serverUrl={data.projectMeta.serverUrl}
        agents={data.state.agents}
        onClose={() => setSettingsOpen(false)}
        onSave={handleSaveSettings}
      />
    </div>
  );
}
