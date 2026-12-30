// Lucian UX/UI Prompt #072 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#072
import { useEffect, useRef, useState } from 'react';
import '../../styles/lucian-elements.css';

interface LucianInlineAlertProps {
  tone: 'danger' | 'warn' | 'accent' | 'mint';
  title: string;
  message: string;
  details?: string | null;
  actionLabel?: string;
  onAction?: () => void;
  onDismiss?: () => void;
  className?: string;
}

const TONE_COLOR: Record<LucianInlineAlertProps['tone'], string> = {
  danger: 'var(--ux-danger)',
  warn: 'var(--ux-warn)',
  accent: 'var(--ux-accent)',
  mint: 'var(--ux-mint)',
};

export function LucianInlineAlert({
  tone,
  title,
  message,
  details,
  actionLabel,
  onAction,
  onDismiss,
  className = '',
}: LucianInlineAlertProps) {
  const [expanded, setExpanded] = useState(false);
  const [collapsing, setCollapsing] = useState(false);
  const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (dismissTimerRef.current !== null) {
        clearTimeout(dismissTimerRef.current);
      }
    };
  }, []);

  const handleDismiss = (): void => {
    if (!onDismiss || collapsing) {
      return;
    }
    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) {
      onDismiss();
      return;
    }
    setCollapsing(true);
    dismissTimerRef.current = setTimeout(() => {
      onDismiss();
    }, 570);
  };

  return (
    <div className={`ux u072-it${collapsing ? ' gone' : ''} ${className}`}>
      <div>
        <div
          className="u072-a"
          role={tone === 'danger' ? 'alert' : 'status'}
          style={{ '--c': TONE_COLOR[tone] } as React.CSSProperties}
        >
          <span className="u072-ic" aria-hidden="true">
            {tone === 'danger' ? (
              <svg viewBox="0 0 16 16">
                <path d="M8 4.5v4M8 11.2h.01" />
              </svg>
            ) : tone === 'warn' ? (
              <svg viewBox="0 0 16 16">
                <path d="M8 2.5l6 10.5H2zM8 7v2.5M8 11.3h.01" />
              </svg>
            ) : tone === 'mint' ? (
              <svg viewBox="0 0 16 16">
                <path d="M4 8.4l2.6 2.6L12 5.5" />
              </svg>
            ) : (
              <svg viewBox="0 0 16 16">
                <path d="M8 7.5v4M8 4.8h.01" />
              </svg>
            )}
          </span>

          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-bold tracking-tight text-[var(--ux-ink)]">{title}</div>
            <p className="mt-0.5 text-xs leading-relaxed text-[var(--ux-ink-2)]">{message}</p>

            {details && (
              <>
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setExpanded((prev) => !prev)}
                  className="u072-more"
                >
                  {expanded ? 'Hide details' : 'Details'}
                  <svg viewBox="0 0 12 12" aria-hidden="true">
                    <path d="M3 4.5l3 3 3-3" />
                  </svg>
                </button>
                <div className={`u072-log${expanded ? ' on' : ''}`}>
                  <div>
                    <code>{details}</code>
                  </div>
                </div>
              </>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {actionLabel && onAction && (
              <button
                type="button"
                onClick={onAction}
                className="nb-btn-ghost px-2.5 py-1 text-xs font-semibold text-[var(--ux-ink)]"
              >
                {actionLabel}
              </button>
            )}
            {onDismiss && (
              <button
                type="button"
                onClick={handleDismiss}
                aria-label={`Dismiss ${title}`}
                className="u072-x"
              >
                <svg viewBox="0 0 13 13" aria-hidden="true">
                  <path d="M3 3l7 7M10 3l-7 7" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
