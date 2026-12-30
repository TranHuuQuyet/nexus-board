// Lucian UX/UI Prompt #219 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#219
import { useRef } from 'react';
import type { DashboardTheme } from '../../types.js';
import '../../styles/lucian-elements.css';

interface LucianThemeToggleProps {
  theme: DashboardTheme;
  onChangeTheme: (next: DashboardTheme) => void;
}

export function LucianThemeToggle({ theme, onChangeTheme }: LucianThemeToggleProps) {
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  const handleToggle = (): void => {
    const next: DashboardTheme = theme === 'dark' ? 'light' : 'dark';
    const btn = buttonRef.current;
    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (
      btn &&
      !prefersReduced &&
      document.visibilityState !== 'hidden' &&
      typeof document.startViewTransition === 'function'
    ) {
      const rect = btn.getBoundingClientRect();
      const cx = Math.round(rect.left + rect.width / 2);
      const cy = Math.round(rect.top + rect.height / 2);
      const maxRadius = Math.ceil(
        Math.hypot(
          Math.max(cx, window.innerWidth - cx),
          Math.max(cy, window.innerHeight - cy),
        ),
      );
      document.documentElement.style.setProperty('--nb-reveal-x', `${cx}px`);
      document.documentElement.style.setProperty('--nb-reveal-y', `${cy}px`);
      document.documentElement.style.setProperty('--nb-reveal-r', `${maxRadius}px`);

      try {
        const transition = document.startViewTransition(() => {
          document.documentElement.dataset.theme = next;
          onChangeTheme(next);
        });
        void transition.finished.catch(() => undefined);
        return;
      } catch {
        // Fall through to direct theme switch if transition aborted
      }
    }

    onChangeTheme(next);
  };

  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={handleToggle}
      data-theme-state={theme}
      aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
      aria-pressed={theme === 'dark'}
      title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
      className="ux u219-tg"
    >
      <svg className="u219-sun" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="3" fill="currentColor" />
        <g stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <path d="M8 1.5v1.4M8 13.1v1.4M1.5 8h1.4M13.1 8h1.4M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1" />
        </g>
      </svg>
      <svg className="u219-moon" viewBox="0 0 16 16" aria-hidden="true">
        <path
          d="M13.5 9.8A5.6 5.6 0 0 1 6.2 2.5a5.6 5.6 0 1 0 7.3 7.3z"
          fill="currentColor"
        />
      </svg>
    </button>
  );
}
