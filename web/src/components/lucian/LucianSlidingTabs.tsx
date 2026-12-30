// Lucian UX/UI Prompt #039 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#039
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import '../../styles/lucian-elements.css';

export interface LucianSlidingTabOption<T extends string> {
  value: T;
  label: string;
  badge?: string | number;
}

interface LucianSlidingTabsProps<T extends string> {
  ariaLabel: string;
  options: ReadonlyArray<LucianSlidingTabOption<T>>;
  value: T;
  onChange: (value: T) => void;
}

export function LucianSlidingTabs<T extends string>({
  ariaLabel,
  options,
  value,
  onChange,
}: LucianSlidingTabsProps<T>) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [pillStyle, setPillStyle] = useState<{ x: number; w: number; instant: boolean }>({
    x: 4,
    w: 80,
    instant: true,
  });
  const hasMeasuredRef = useRef(false);

  const activeIndex = Math.max(
    0,
    options.findIndex((opt) => opt.value === value),
  );

  const measure = useCallback(
    (animate: boolean) => {
      const btn = tabRefs.current[activeIndex];
      if (!btn) {
        return;
      }
      setPillStyle({
        x: btn.offsetLeft,
        w: btn.offsetWidth,
        instant: !animate,
      });
    },
    [activeIndex],
  );

  useLayoutEffect(() => {
    measure(hasMeasuredRef.current);
    hasMeasuredRef.current = true;
  }, [measure, options.length]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(() => {
      measure(false);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure]);

  return (
    <div ref={containerRef} className="ux u039-tabs" role="tablist" aria-label={ariaLabel}>
      <span
        className={`u039-pill${pillStyle.instant ? ' is-instant' : ''}`}
        aria-hidden="true"
        style={
          {
            '--x': `${pillStyle.x}px`,
            '--w': `${pillStyle.w}px`,
          } as React.CSSProperties
        }
      />
      {options.map((opt, idx) => {
        const selected = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(node) => {
              tabRefs.current[idx] = node;
            }}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(opt.value)}
            onKeyDown={(e) => {
              let nextIdx = -1;
              if (e.key === 'ArrowRight') {
                nextIdx = (idx + 1) % options.length;
              } else if (e.key === 'ArrowLeft') {
                nextIdx = (idx - 1 + options.length) % options.length;
              } else if (e.key === 'Home') {
                nextIdx = 0;
              } else if (e.key === 'End') {
                nextIdx = options.length - 1;
              }
              if (nextIdx < 0) {
                return;
              }
              e.preventDefault();
              const nextOpt = options[nextIdx];
              if (nextOpt) {
                onChange(nextOpt.value);
                tabRefs.current[nextIdx]?.focus();
              }
            }}
            className="u039-tab"
          >
            <span>{opt.label}</span>
            {opt.badge !== undefined && <span className="u039-badge">{opt.badge}</span>}
          </button>
        );
      })}
    </div>
  );
}
