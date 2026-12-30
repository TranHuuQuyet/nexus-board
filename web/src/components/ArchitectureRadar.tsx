import mermaid from 'mermaid';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  buildStyledMermaidSource,
  computeNodeStatusMap,
  extractDiagramNodeIds,
  matchSvgNodeId,
} from '../lib/radar.js';
import type {
  AgentModel,
  ApprovalModel,
  ArchitectureVersionModel,
  CodeDriftReport,
  DashboardTheme,
  PendingPinDraft,
  ReviewAnnotation,
  TaskModel,
} from '../types.js';
import { ApprovalReview } from './ApprovalReview.js';
import { LucianCopyButton } from './lucian/LucianCopyButton.js';
import { LucianInlineAlert } from './lucian/LucianInlineAlert.js';

let initializedTheme: DashboardTheme | null = null;
let renderCounter = 0;

function ensureMermaidThemeInit(theme: DashboardTheme): void {
  if (initializedTheme === theme) {
    return;
  }
  initializedTheme = theme;
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    suppressErrorRendering: true,
    theme: theme === 'dark' ? 'dark' : 'default',
    flowchart: {
      curve: 'basis',
    },
    themeVariables:
      theme === 'dark'
        ? {
            background: '#0F0F10',
            primaryColor: '#1A1B25',
            primaryTextColor: '#F4F0E8',
            primaryBorderColor: '#57535F',
            lineColor: '#8E8A97',
            secondaryColor: '#13141C',
            tertiaryColor: '#252632',
            fontFamily:
              '"Pretendard Variable", Pretendard, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
          }
        : {
            background: '#F7F6F3',
            primaryColor: '#FFFFFF',
            primaryTextColor: '#16151B',
            primaryBorderColor: '#8E8A97',
            lineColor: '#57535F',
            secondaryColor: '#F5F3EF',
            tertiaryColor: '#EAE7E1',
            fontFamily:
              '"Pretendard Variable", Pretendard, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
          },
  });
}

interface ArchitectureRadarProps {
  versions: readonly ArchitectureVersionModel[];
  tasks: readonly TaskModel[];
  agents: readonly AgentModel[];
  drift: CodeDriftReport;
  theme: DashboardTheme;
  pendingApproval: ApprovalModel | null;
  initialSelectedNodeId: string | null;
  nodePins: readonly PendingPinDraft[];
  onAddNodePin: (pin: PendingPinDraft) => void;
  onRemoveNodePin: (index: number) => void;
  onSelectTask: (taskId: string) => void;
  onFilterBoardByNode: (nodeId: string) => void;
  onResolveApproval: (
    approvalId: string,
    payload: {
      status: 'approved' | 'rejected';
      feedback?: string | null;
      annotations: ReviewAnnotation[];
    },
  ) => Promise<void>;
}

export function ArchitectureRadar({
  versions,
  tasks,
  agents,
  drift,
  theme,
  pendingApproval,
  initialSelectedNodeId,
  nodePins,
  onAddNodePin,
  onRemoveNodePin,
  onSelectTask,
  onFilterBoardByNode,
  onResolveApproval,
}: ArchitectureRadarProps) {
  const [selectedVersionId, setSelectedVersionId] = useState<number | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(initialSelectedNodeId);
  const [renderedSvg, setRenderedSvg] = useState<string | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [pinDraftText, setPinDraftText] = useState('');

  const panStartRef = useRef({ x: 0, y: 0, originX: 0, originY: 0 });
  const svgContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (initialSelectedNodeId) {
      setSelectedNodeId(initialSelectedNodeId);
    }
  }, [initialSelectedNodeId]);

  const activeVersion = useMemo(() => {
    if (versions.length === 0) {
      return null;
    }
    if (selectedVersionId !== null) {
      const found = versions.find((v) => v.id === selectedVersionId);
      if (found) {
        return found;
      }
    }
    return versions[0] ?? null;
  }, [versions, selectedVersionId]);

  const nodeMap = useMemo(
    () => computeNodeStatusMap(tasks, drift, agents),
    [tasks, drift, agents],
  );

  const diagramNodeIds = useMemo(
    () => (activeVersion ? extractDiagramNodeIds(activeVersion.mermaidCode) : []),
    [activeVersion],
  );

  const styledMermaidSource = useMemo(() => {
    if (!activeVersion) {
      return null;
    }
    // Omit selectedNodeId from Mermaid source so clicking a node toggles CSS class in-place without re-rendering SVG
    return buildStyledMermaidSource(activeVersion.mermaidCode, nodeMap, null, theme);
  }, [activeVersion, nodeMap, theme]);

  // Render Mermaid SVG with Safe Fallback (preserves lastValidSvg & cleans up error DOM nodes)
  useEffect(() => {
    if (!styledMermaidSource) {
      return;
    }
    let cancelled = false;
    ensureMermaidThemeInit(theme);
    renderCounter += 1;
    const renderId = `nexus-radar-${renderCounter}`;

    mermaid
      .render(renderId, styledMermaidSource)
      .then((output) => {
        if (!cancelled) {
          setRenderedSvg(output.svg);
          setRenderError(null);
        }
      })
      .catch((err: unknown) => {
        document.getElementById(renderId)?.remove();
        document.getElementById(`d${renderId}`)?.remove();
        if (!cancelled) {
          setRenderError(
            err instanceof Error ? err.message : 'Mermaid syntax error in latest diagram',
          );
          // Deliberately preserve previous renderedSvg (Safe Render Fallback)
        }
      });

    return () => {
      cancelled = true;
    };
  }, [styledMermaidSource, theme]);

  // Sync selected highlight class directly in SVG DOM without forcing Mermaid re-render
  useEffect(() => {
    const container = svgContainerRef.current;
    if (!container || !renderedSvg) {
      return;
    }
    const nodeEls = container.querySelectorAll<SVGGElement>('g.node');
    nodeEls.forEach((el) => {
      const rawId = el.getAttribute('data-id') || el.id;
      const resolvedId = matchSvgNodeId(rawId, diagramNodeIds);
      if (resolvedId && resolvedId === selectedNodeId) {
        el.classList.add('nbSelected');
      } else {
        el.classList.remove('nbSelected');
      }
    });
  }, [renderedSvg, diagramNodeIds, selectedNodeId]);

  // Bind click & keyboard handlers directly to rendered Mermaid SVG nodes
  useEffect(() => {
    const container = svgContainerRef.current;
    if (!container || !renderedSvg) {
      return;
    }

    const nodeEls = container.querySelectorAll<SVGGElement>('g.node');
    const cleanups: Array<() => void> = [];

    nodeEls.forEach((el) => {
      const rawId = el.getAttribute('data-id') || el.id;
      const resolvedId = matchSvgNodeId(rawId, diagramNodeIds);
      if (!resolvedId) {
        return;
      }
      el.setAttribute('role', 'button');
      el.setAttribute('tabindex', '0');
      el.setAttribute('aria-label', `Inspect architecture module ${resolvedId}`);

      const handleActivate = (ev: Event): void => {
        ev.stopPropagation();
        setSelectedNodeId(resolvedId);
      };
      const handleKeyDown = (ev: KeyboardEvent): void => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          setSelectedNodeId(resolvedId);
        }
      };

      el.addEventListener('click', handleActivate);
      el.addEventListener('keydown', handleKeyDown);
      cleanups.push(() => {
        el.removeEventListener('click', handleActivate);
        el.removeEventListener('keydown', handleKeyDown);
      });
    });

    return () => {
      for (const cleanup of cleanups) {
        cleanup();
      }
    };
  }, [renderedSvg, diagramNodeIds]);

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (e.target instanceof Element && e.target.closest('g.node')) {
      return;
    }
    setIsPanning(true);
    panStartRef.current = { x: e.clientX, y: e.clientY, originX: pan.x, originY: pan.y };
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!isPanning) {
      return;
    }
    setPan({
      x: panStartRef.current.originX + (e.clientX - panStartRef.current.x),
      y: panStartRef.current.originY + (e.clientY - panStartRef.current.y),
    });
  };

  const handlePointerUp = (): void => {
    setIsPanning(false);
  };

  const handlePinNodeSubmit = (e: FormEvent): void => {
    e.preventDefault();
    if (!selectedNodeId || !pinDraftText.trim()) {
      return;
    }
    onAddNodePin({
      targetType: 'node',
      targetId: selectedNodeId,
      comment: pinDraftText.trim(),
    });
    setPinDraftText('');
  };

  if (!activeVersion) {
    return (
      <section className="nb-panel p-8 text-center">
        <h2 className="text-base font-bold text-[var(--ux-ink)]">No Architecture Diagram Yet</h2>
        <p className="mt-1.5 text-xs text-[var(--ux-ink-2)]">
          Ask your AI agent to call{' '}
          <code className="nb-mono rounded bg-[var(--ux-surface-2)] px-1.5 py-0.5 text-[var(--ux-accent)]">
            architecture_update
          </code>{' '}
          with a high-level Mermaid flowchart (&le; 12 nodes) to activate the Live Architecture
          Radar.
        </p>
      </section>
    );
  }

  const selectedNodeInfo = selectedNodeId ? nodeMap.get(selectedNodeId) ?? null : null;

  return (
    <section className="nb-panel p-3.5 sm:p-5">
      {/* Radar Toolbar */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <select
            id="radar-version-select"
            name="architectureVersionId"
            aria-label="Architecture Version History"
            value={activeVersion.id}
            onChange={(e) => setSelectedVersionId(Number(e.target.value))}
            className="nb-input max-w-full px-3 py-1.5 text-xs font-semibold"
          >
            {versions.map((ver) => (
              <option key={ver.id} value={ver.id}>
                v{ver.id} — {ver.title}
              </option>
            ))}
          </select>
          {activeVersion.changeSummary && (
            <span className="hidden text-xs text-[var(--ux-ink-2)] md:inline">
              {activeVersion.changeSummary}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.4, Number((z - 0.15).toFixed(2))))}
            aria-label="Zoom out"
            className="nb-btn-ghost flex h-8 w-8 items-center justify-center font-bold"
          >
            -
          </button>
          <button
            type="button"
            onClick={() => {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            }}
            className="nb-btn-ghost nb-mono nb-tabular h-8 px-2.5 text-[11px] font-semibold"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(2.4, Number((z + 0.15).toFixed(2))))}
            aria-label="Zoom in"
            className="nb-btn-ghost flex h-8 w-8 items-center justify-center font-bold"
          >
            +
          </button>
          <LucianCopyButton
            text={activeVersion.mermaidCode}
            label="Copy Mermaid"
            copiedLabel="Copied!"
          />
        </div>
      </div>

      {/* Legend */}
      <div className="mb-3 flex flex-wrap items-center gap-3 text-[11.5px] text-[var(--ux-ink-2)]">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full" style={{ background: 'var(--ux-mint)' }} /> Done
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span
            className="h-2 w-2 animate-pulse rounded-full"
            style={{ background: 'var(--ux-accent)' }}
          />{' '}
          Active AI
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full" style={{ background: 'var(--ux-warn)' }} /> Review
          / Drift
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full" style={{ background: 'var(--ux-danger)' }} />{' '}
          Blocked
        </span>
        <span className="text-[var(--ux-ink-3)]">
          Click any block to inspect tasks or pin feedback
        </span>
      </div>

      {/* Safe Render Fallback Banner (Lucian #072) */}
      {renderError && (
        <div className="mb-3">
          <LucianInlineAlert
            tone="warn"
            title="Mermaid syntax warning"
            message="Keeping last valid diagram visible so your Radar never crashes."
            details={renderError}
          />
        </div>
      )}

      {/* Main Split: Diagram Canvas + Node Inspector / Milestone Review Panel */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={handlePointerUp}
          className={`nb-card relative min-h-[380px] overflow-hidden lg:col-span-2 ${
            isPanning ? 'cursor-grabbing' : 'cursor-grab'
          }`}
        >
          {renderedSvg ? (
            <div
              ref={svgContainerRef}
              className="nb-radar-svg flex h-full min-h-[380px] w-full items-center justify-center p-4"
              style={{
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                transformOrigin: 'center center',
              }}
              // SVG output is strictly sanitized by Mermaid securityLevel: 'strict'
              dangerouslySetInnerHTML={{ __html: renderedSvg }}
            />
          ) : renderError ? (
            <div className="flex h-[380px] flex-col items-center justify-center gap-2 p-6 text-center text-xs">
              <div className="font-bold" style={{ color: 'var(--ux-warn)' }}>
                Unable to render initial Mermaid diagram
              </div>
              <p className="max-w-md text-[var(--ux-ink-2)]">
                Select an earlier version from Version History or ask the agent to fix the syntax
                via <code className="nb-mono text-[var(--ux-accent)]">architecture_update</code>.
              </p>
            </div>
          ) : (
            <div className="flex h-[380px] items-center justify-center text-xs text-[var(--ux-ink-3)]">
              Rendering Living Architecture Radar…
            </div>
          )}
        </div>

        {/* Right Panel: Selected Node Inspector + Active Milestone Review */}
        <div className="space-y-4">
          <div className="nb-card p-4">
            {selectedNodeId ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--ux-ink-3)]">
                      Architecture Module
                    </div>
                    <h3 className="nb-mono text-sm font-bold text-[var(--ux-accent)]">
                      #{selectedNodeId}
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => onFilterBoardByNode(selectedNodeId)}
                    className="nb-btn-ghost px-2.5 py-1 text-[11px] font-semibold text-[var(--ux-ink)]"
                  >
                    Filter Board
                  </button>
                </div>

                {selectedNodeInfo ? (
                  <div className="mt-3 space-y-2.5 text-xs">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="nb-mono nb-tabular rounded-full bg-[var(--ux-surface-2)] px-2 py-0.5 text-[11px] font-semibold text-[var(--ux-ink)]">
                        {selectedNodeInfo.doneCount}/{selectedNodeInfo.taskCount} done
                      </span>
                      {selectedNodeInfo.activeAgents.map((ag) => (
                        <span
                          key={ag}
                          className="rounded-full bg-[var(--ux-accent-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--ux-accent)]"
                        >
                          @{ag}
                        </span>
                      ))}
                      {selectedNodeInfo.hasDrift && (
                        <span
                          className="rounded-full px-2 py-0.5 text-[11px] font-semibold"
                          style={{
                            background: 'color-mix(in srgb, var(--ux-warn) 16%, transparent)',
                            color: 'var(--ux-warn)',
                          }}
                        >
                          Code Drift
                        </span>
                      )}
                    </div>

                    <ul className="space-y-1.5">
                      {selectedNodeInfo.tasks.map((task) => (
                        <li key={task.id}>
                          <button
                            type="button"
                            onClick={() => onSelectTask(task.id)}
                            className="w-full rounded-xl bg-[var(--ux-surface-2)] p-2.5 text-left shadow-[inset_0_0_0_1px_var(--ux-line)] transition-colors hover:bg-[var(--ux-surface-3)]"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="nb-mono text-[10px] text-[var(--ux-ink-3)]">
                                {task.id}
                              </span>
                              <span className="nb-mono text-[10px] font-semibold text-[var(--ux-accent)]">
                                {task.status}
                              </span>
                            </div>
                            <p className="mt-0.5 text-xs font-semibold text-[var(--ux-ink)]">
                              {task.title}
                            </p>
                            {task.gitSummary && (
                              <p
                                className="nb-mono mt-0.5 truncate text-[10px]"
                                style={{ color: 'var(--ux-mint)' }}
                              >
                                {task.gitSummary}
                              </p>
                            )}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <p className="mt-2 text-xs text-[var(--ux-ink-2)]">
                    No tasks linked to <code className="nb-mono">#{selectedNodeId}</code> yet.
                  </p>
                )}

                {/* Point-and-Comment Pin directly on selected Mermaid Node */}
                {pendingApproval && (
                  <form
                    onSubmit={handlePinNodeSubmit}
                    className="mt-3.5 border-t border-[var(--ux-line)] pt-3"
                  >
                    <label
                      htmlFor="radar-node-pin"
                      className="mb-1.5 block text-[11px] font-semibold"
                      style={{ color: 'var(--ux-warn)' }}
                    >
                      Pin Point-and-Comment on #{selectedNodeId}
                    </label>
                    <div className="flex gap-1.5">
                      <input
                        id="radar-node-pin"
                        type="text"
                        value={pinDraftText}
                        onChange={(e) => setPinDraftText(e.target.value)}
                        placeholder={`e.g. Simplify ${selectedNodeId}...`}
                        className="nb-input flex-1 px-2.5 py-1.5 text-xs"
                      />
                      <button
                        type="submit"
                        disabled={!pinDraftText.trim()}
                        className="rounded-lg px-3 py-1.5 text-xs font-bold disabled:opacity-40"
                        style={{
                          background: 'var(--ux-warn)',
                          color: 'var(--ux-accent-ink)',
                        }}
                      >
                        Pin
                      </button>
                    </div>
                  </form>
                )}
              </>
            ) : (
              <div className="text-xs text-[var(--ux-ink-2)]">
                <div className="font-bold text-[var(--ux-ink)]">Module Inspector</div>
                <p className="mt-1 leading-relaxed">
                  Click any node on the architecture diagram to inspect linked tasks, Git changes,
                  or pin review feedback.
                </p>
                {diagramNodeIds.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {diagramNodeIds.map((nid) => (
                      <button
                        key={nid}
                        type="button"
                        onClick={() => setSelectedNodeId(nid)}
                        className="nb-mono rounded-full bg-[var(--ux-surface-2)] px-2.5 py-1 text-[11px] font-semibold text-[var(--ux-ink-2)] shadow-[inset_0_0_0_1px_var(--ux-line)] transition-colors hover:bg-[var(--ux-accent-soft)] hover:text-[var(--ux-accent)]"
                      >
                        #{nid}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {pendingApproval && (
            <ApprovalReview
              key={pendingApproval.id}
              approval={pendingApproval}
              externalPins={nodePins}
              onRemoveExternalPin={onRemoveNodePin}
              onResolve={(payload) => onResolveApproval(pendingApproval.id, payload)}
            />
          )}
        </div>
      </div>
    </section>
  );
}
