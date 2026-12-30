import type { DashboardTheme } from '../types.js';

const THEME_STORAGE_KEY = 'nexus-board-theme';

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface MediaQueryLike {
  matches: boolean;
}

interface WindowLike {
  localStorage?: StorageLike;
  matchMedia?: (query: string) => MediaQueryLike;
}

interface DocumentLike {
  documentElement?: {
    dataset: Record<string, string | undefined>;
  };
}

interface ThemeGlobalScope {
  window?: WindowLike;
  document?: DocumentLike;
}

function getThemeGlobal(): ThemeGlobalScope {
  return globalThis as ThemeGlobalScope;
}

export function readInitialTheme(): DashboardTheme {
  const win = getThemeGlobal().window;
  if (!win) {
    return 'dark';
  }
  try {
    const saved = win.localStorage?.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') {
      return saved;
    }
  } catch {
    // Restricted IDE webview may disallow localStorage
  }

  if (
    typeof win.matchMedia === 'function' &&
    win.matchMedia('(prefers-color-scheme: light)').matches
  ) {
    return 'light';
  }
  return 'dark';
}

export function applyThemeToDocument(theme: DashboardTheme): void {
  const scope = getThemeGlobal();
  if (scope.document?.documentElement) {
    scope.document.documentElement.dataset['theme'] = theme;
  }
  if (scope.window?.localStorage) {
    try {
      scope.window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage write errors in restricted webviews
    }
  }
}
