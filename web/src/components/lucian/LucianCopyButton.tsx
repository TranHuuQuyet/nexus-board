// Lucian UX/UI Prompt #008 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#008
import { useEffect, useRef, useState } from 'react';
import { copyToClipboard } from '../../lib/clipboard.js';
import '../../styles/lucian-elements.css';

export interface LucianCopyButtonProps {
  text: string;
  label: string;
  copiedLabel?: string;
  variant?: 'primary' | 'subtle';
  mode?: 'button' | 'command-box';
  prefix?: string;
  displayCode?: string;
  onCopied?: () => void;
  className?: string;
}

export function LucianCopyButton({
  text,
  label,
  copiedLabel = 'Copied',
  variant = 'subtle',
  mode = 'button',
  prefix = '$',
  displayCode,
  onCopied,
  className = '',
}: LucianCopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const mountedRef = useRef(true);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  const handleCopy = async (): Promise<void> => {
    const ok = await copyToClipboard(text);
    if (!ok || !mountedRef.current) {
      return;
    }
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
    }
    setCopied(false);
    // Re-trigger sweep/check animation cleanly on rapid repeated clicks
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      if (!mountedRef.current) {
        return;
      }
      setCopied(true);
      onCopied?.();
    });
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      if (mountedRef.current) {
        setCopied(false);
      }
    }, 1800);
  };

  if (mode === 'command-box') {
    return (
      <div className={`ux u008-inline w-full${copied ? ' is-copied' : ''} ${className}`}>
        <div className="u008-box">
          <code className="u008-code" title={displayCode ?? text}>
            <em aria-hidden="true">{prefix}</em>
            {displayCode ?? text}
          </code>
          <button
            type="button"
            onClick={() => {
              void handleCopy();
            }}
            aria-label={label}
            className="u008-btn"
          >
            <svg className="u008-cp" viewBox="0 0 24 24" aria-hidden="true">
              <rect x="8.5" y="8.5" width="11" height="11" rx="2.5" />
              <path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2" />
            </svg>
            <svg className="u008-ok" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M5.5 12.5l4.2 4.2L18.5 8" />
            </svg>
          </button>
          <span className="u008-tip" role="status">
            {copied ? copiedLabel : ''}
          </span>
        </div>
      </div>
    );
  }

  return (
    <span className={`ux u008-inline${copied ? ' is-copied' : ''} ${className}`}>
      <button
        type="button"
        onClick={() => {
          void handleCopy();
        }}
        className={`u008-pill-btn${variant === 'primary' ? ' is-primary' : ''}`}
      >
        <span className="u008-icon-wrap" aria-hidden="true">
          <svg className="u008-cp" viewBox="0 0 24 24">
            <rect x="8.5" y="8.5" width="11" height="11" rx="2.5" />
            <path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2" />
          </svg>
          <svg className="u008-ok" viewBox="0 0 24 24">
            <path d="M5.5 12.5l4.2 4.2L18.5 8" />
          </svg>
        </span>
        <span>{copied ? copiedLabel : label}</span>
      </button>
      <span className="u008-tip" role="status">
        {copied ? copiedLabel : ''}
      </span>
    </span>
  );
}
