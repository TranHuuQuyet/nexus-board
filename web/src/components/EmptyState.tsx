// Lucian UX/UI Prompt #440 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#440
import { useEffect, useRef, useState } from 'react';
import { copyToClipboard } from '../lib/clipboard.js';
import '../styles/lucian-elements.css';
import { LucianCopyButton } from './lucian/LucianCopyButton.js';

const SCAN_REPO_PROMPT =
  'Scan this codebase and initialize Nexus Board: 1) Call `architecture_update` with a concise high-level Mermaid flowchart (max 10-12 nodes with clean IDs like WebUI, API, DB). 2) Call `roadmap_upsert` with upcoming phases/tasks linked via `archNodeId` to those diagram nodes. (If MCP tools are not connected in this session, run `npx nexus-board call <tool> --stdin` with JSON via terminal.)';

const IMPORT_PLAN_PROMPT =
  'Read existing TODO.md / PLAN.md / docs in this repository and call `roadmap_upsert` to populate Nexus Board phases and tasks. (If MCP tools are not connected in this session, run `npx nexus-board call roadmap_upsert --stdin` with JSON via terminal.)';

interface EmptyStateProps {
  serverUrl: string;
}

export function EmptyState({ serverUrl }: EmptyStateProps) {
  const [activated, setActivated] = useState(false);
  const mountedRef = useRef(true);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  const handlePrimaryPromptCopy = async (): Promise<void> => {
    const ok = await copyToClipboard(SCAN_REPO_PROMPT);
    if (!ok || !mountedRef.current) {
      return;
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
    }
    setActivated(false);
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      if (mountedRef.current) {
        setActivated(true);
      }
    });
  };

  return (
    <section className="nb-panel px-4 py-8 sm:px-8 sm:py-10">
      <div className={`ux u440 u440-stage mx-auto max-w-3xl${activated ? ' is-done' : ''}`}>
        {/* Lucian #440 Animated Floating Folder & Sparkles */}
        <div className="u440-ill" aria-hidden="true">
          <svg className="u440-il" viewBox="0 0 160 120">
            <ellipse className="sh" cx="80" cy="116" rx="50" ry="5" />
            <path
              className="sp"
              d="M138 22l1.8 4.4 4.4 1.8-4.4 1.8-1.8 4.4-1.8-4.4-4.4-1.8 4.4-1.8z"
            />
            <path
              className="sp"
              d="M20 40l1.4 3.4 3.4 1.4-3.4 1.4-1.4 3.4-1.4-3.4-3.4-1.4 3.4-1.4z"
            />
            <path
              className="sp"
              d="M128 70l1 2.5 2.5 1-2.5 1-1 2.5-1-2.5-2.5-1 2.5-1z"
            />
            <g className="fol">
              <path
                className="bk"
                d="M28 34a8 8 0 0 1 8-8h22a6 6 0 0 1 4.6 2.2l4.6 5.8H124a8 8 0 0 1 8 8v58a8 8 0 0 1-8 8H36a8 8 0 0 1-8-8z"
              />
              <g className="doc">
                <rect className="p" x="50" y="24" width="60" height="58" rx="6" />
                <rect className="hd" x="57" y="31" width="20" height="5" rx="2.5" />
                <rect className="ln" x="57" y="42" width="44" height="3.5" rx="1.75" />
                <rect className="ln" x="57" y="50" width="36" height="3.5" rx="1.75" />
              </g>
              <path
                className="fr"
                d="M22 56a8 8 0 0 1 8-8h100a8 8 0 0 1 8 8.6l-4.4 44a8 8 0 0 1-8 7.4H34.4a8 8 0 0 1-8-7.4z"
              />
              <path
                className="fh"
                d="M30 48h100a8 8 0 0 1 8 8.6l-.3 3H22.1l-.1-3.6A8 8 0 0 1 30 48z"
              />
            </g>
          </svg>
          <span className="u440-burst">
            <i style={{ '--a': '-60deg', '--c': 'var(--ux-warn)' } as React.CSSProperties} />
            <i style={{ '--a': '-25deg', '--c': 'var(--ux-mint)' } as React.CSSProperties} />
            <i style={{ '--a': '10deg', '--c': 'var(--ux-accent-2)' } as React.CSSProperties} />
            <i style={{ '--a': '45deg', '--c': 'var(--ux-warn)' } as React.CSSProperties} />
            <i style={{ '--a': '-95deg', '--c': 'var(--ux-accent)' } as React.CSSProperties} />
            <i style={{ '--a': '80deg', '--c': 'var(--ux-mint)' } as React.CSSProperties} />
          </span>
        </div>

        <div className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-[var(--ux-accent-soft)] px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-[var(--ux-accent)]">
          Cold-Start Quick Setup
        </div>

        <h2 className="mt-3 text-2xl font-extrabold tracking-tight text-[var(--g-ink)] sm:text-[28px]">
          Map your repository in <span className="nb-grad-text">30 seconds</span>
        </h2>

        <p className="mt-2 max-w-xl text-sm leading-relaxed text-[var(--ux-ink-2)]">
          No phases or architecture diagram yet. Paste a 1-click prompt into Claude Code, Cursor,
          or Antigravity to light up your Living Architecture Radar immediately.
        </p>

        <div className="mt-5">
          <button
            type="button"
            onClick={() => {
              void handlePrimaryPromptCopy();
            }}
            className="u440-go"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
              {activated ? (
                <path d="M5.5 12.5l4.2 4.2L18.5 8" />
              ) : (
                <path d="M12 5v14M5 12h14" />
              )}
            </svg>
            <span>{activated ? 'Prompt Copied — Paste in IDE Chat!' : 'Copy Scan & Radar Prompt'}</span>
          </button>
        </div>

        {/* Two Quick-Action Cards with Lucian #008 Copy Buttons */}
        <div className="mt-7 grid w-full gap-3 text-left sm:grid-cols-2">
          <div className="nb-card flex flex-col justify-between p-4">
            <div>
              <h3 className="text-sm font-bold text-[var(--ux-ink)]">
                1. Scan Repo &amp; Draw Live Radar
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--ux-ink-2)]">
                Generates a clean &le;12-node Mermaid architecture map and links upcoming roadmap
                tasks to each system block.
              </p>
            </div>
            <div className="mt-4">
              <LucianCopyButton
                text={SCAN_REPO_PROMPT}
                label="Copy Scan Prompt"
                copiedLabel="Copied!"
                variant="primary"
                onCopied={() => setActivated(true)}
              />
            </div>
          </div>

          <div className="nb-card flex flex-col justify-between p-4">
            <div>
              <h3 className="text-sm font-bold text-[var(--ux-ink)]">
                2. Import Existing TODO / Plan
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--ux-ink-2)]">
                Syncs existing markdown checklists or spec files straight into Nexus Board phases.
              </p>
            </div>
            <div className="mt-4">
              <LucianCopyButton
                text={IMPORT_PLAN_PROMPT}
                label="Copy Import Prompt"
                copiedLabel="Copied!"
              />
            </div>
          </div>
        </div>

        {/* IDE Split-View URL Box (#008 Command Box) */}
        <div className="mt-4 w-full text-left">
          <div className="mb-1.5 text-xs text-[var(--ux-ink-2)]">
            <strong className="text-[var(--ux-ink)]">IDE Split-View Tip:</strong> Open{' '}
            <code className="nb-mono rounded bg-[var(--ux-surface-2)] px-1.5 py-0.5 text-[11px] text-[var(--ux-accent)]">
              Simple Browser: Show
            </code>{' '}
            inside Cursor / VS Code / Antigravity with:
          </div>
          <LucianCopyButton
            mode="command-box"
            prefix="URL"
            text={serverUrl}
            displayCode={serverUrl}
            label="Copy local Dashboard URL"
            copiedLabel="Copied URL"
          />
        </div>
      </div>
    </section>
  );
}
