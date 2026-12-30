// Lucian UX/UI Prompt #090 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#090
import { useCallback, useEffect, useRef, useState } from 'react';
import '../../styles/lucian-elements.css';

interface LucianErrorWidgetProps {
  errorMessage: string;
  onRetry: () => Promise<void>;
}

const AUTO_RETRY_SEC = 8;

export function LucianErrorWidget({ errorMessage, onRetry }: LucianErrorWidgetProps) {
  const [status, setStatus] = useState<'wait' | 'try'>('wait');
  const [attempts, setAttempts] = useState(1);
  const [countdown, setCountdown] = useState(AUTO_RETRY_SEC);
  const [zap, setZap] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const onRetryRef = useRef(onRetry);
  onRetryRef.current = onRetry;
  const zapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (zapTimerRef.current !== null) {
        clearTimeout(zapTimerRef.current);
      }
    };
  }, []);

  const triggerRetry = useCallback(async (): Promise<void> => {
    if (inFlightRef.current) {
      return;
    }
    inFlightRef.current = true;
    setStatus('try');
    setAttempts((n) => n + 1);
    try {
      await onRetryRef.current();
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) {
        setStatus('wait');
        setCountdown(AUTO_RETRY_SEC);
        setZap(true);
        if (zapTimerRef.current !== null) {
          clearTimeout(zapTimerRef.current);
        }
        zapTimerRef.current = setTimeout(() => {
          if (mountedRef.current) {
            setZap(false);
          }
        }, 600);
      }
    }
  }, []);

  useEffect(() => {
    if (status !== 'wait') {
      return;
    }
    const timer = setTimeout(() => {
      if (countdown <= 1) {
        void triggerRetry();
      } else {
        setCountdown((c) => c - 1);
      }
    }, 1000);
    return () => clearTimeout(timer);
  }, [status, countdown, triggerRetry]);

  const progressOffset = ((AUTO_RETRY_SEC - countdown) / AUTO_RETRY_SEC) * 100;

  return (
    <div className="nb-shell flex items-center justify-center">
      <div className={`ux u090${zap ? ' zap' : ''}`} data-s={status}>
        <div className="u090-h">
          <i aria-hidden="true">N</i>
          <b>Nexus Board</b>
          <span
            className="u090-pill"
            role="status"
            style={{ '--c': status === 'try' ? 'var(--ux-warn)' : 'var(--ux-danger)' } as React.CSSProperties}
          >
            {status === 'try' ? 'Reconnecting' : 'Disconnected'}
          </span>
        </div>

        <div className="my-5 flex flex-col items-center text-center">
          <svg className="u090-plug" viewBox="0 0 220 70" aria-hidden="true">
            <g className="u090-L">
              <path className="u090-cord" d="M-14 54C24 54 40 35 72 35" />
              <path className="u090-pr" d="M100 28h14M100 42h14" />
              <rect className="u090-bd" x="68" y="19" width="34" height="32" rx="8" />
            </g>
            <g className="u090-spark">
              <path d="M121 20l-2-7M129 24l5-5M113 24l-5-5M121 50l-2 7M129 46l5 5M113 46l-5 5" />
            </g>
            <g className="u090-R">
              <rect className="u090-bd" x="124" y="17" width="38" height="36" rx="9" />
              <path className="u090-hole" d="M124 28h6M124 42h6" />
              <circle className="u090-led" cx="153" cy="25" r="3" />
              <path className="u090-cord" d="M162 35C188 35 194 16 236 16" />
            </g>
          </svg>

          <p className="mt-4 text-[16px] font-extrabold tracking-tight text-[var(--ux-ink)]">
            Unable to reach local server
          </p>
          <p className="mt-1 text-xs font-medium text-[var(--ux-ink-3)]">
            Run <code className="nb-mono text-[var(--ux-accent)]">npx nexus-board start</code> or
            wait for automatic retry.
          </p>

          <div className="nb-tabular mt-3.5 flex items-center gap-2 text-xs font-semibold text-[var(--ux-ink-2)]">
            <span className="u090-dots" aria-hidden="true">
              {[0, 1, 2].map((slot) => (
                <i
                  key={slot}
                  className={
                    status === 'try' && slot === Math.min(2, attempts - 1)
                      ? 'cur'
                      : slot < Math.min(3, attempts)
                        ? 'f'
                        : ''
                  }
                />
              ))}
            </span>
            <span aria-live="polite">
              {status === 'try'
                ? `Attempt ${attempts}…`
                : `Retrying automatically in ${countdown}s`}
            </span>
          </div>

          <button
            type="button"
            aria-expanded={detailsOpen}
            onClick={() => setDetailsOpen((o) => !o)}
            className="mt-2.5 inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-[var(--ux-ink-3)] hover:bg-[var(--ux-surface-2)] hover:text-[var(--ux-ink)]"
          >
            {detailsOpen ? 'Hide details' : 'Details'}
            <svg
              className={`h-3 w-3 transition-transform ${detailsOpen ? 'rotate-180' : ''}`}
              viewBox="0 0 12 12"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <path d="M3 4.5l3 3 3-3" />
            </svg>
          </button>

          {detailsOpen && (
            <code className="nb-mono mt-2 block w-full rounded-xl bg-[var(--ux-surface-2)] p-2.5 text-left text-[11px] leading-relaxed text-[var(--ux-ink-2)]">
              GET /api/state{'\n'}
              {errorMessage}
              {'\n'}
              Localhost 127.0.0.1 · attempt {attempts}
            </code>
          )}
        </div>

        <button
          type="button"
          disabled={status === 'try'}
          onClick={() => {
            void triggerRetry();
          }}
          className="u090-go"
        >
          <svg className="u090-ring" viewBox="0 0 20 20" aria-hidden="true">
            <circle cx="10" cy="10" r="8" />
            <circle
              cx="10"
              cy="10"
              r="8"
              pathLength={100}
              style={{
                strokeDashoffset: status === 'try' ? 0 : progressOffset,
                transition: status === 'try' ? 'none' : 'stroke-dashoffset 0.9s linear',
              }}
            />
          </svg>
          <span>{status === 'try' ? 'Connecting…' : 'Retry now'}</span>
        </button>
      </div>
    </div>
  );
}
