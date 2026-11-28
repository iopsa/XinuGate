/** Tab state for the unified Logs page (/logs). */
export type LogsTab = 'console' | 'requests';

/** Resolve the ?tab= param: only 'requests' switches away from the default console tab. */
export function resolveLogsTab(value: string | null): LogsTab {
  return value === 'requests' ? 'requests' : 'console';
}

// P1-3: the last Logs tab, so the sidebar link can keep ?tab= when the
// user returns to /logs from another menu (a plain "/logs" link would
// always reset to the console tab).
const LOGS_TAB_STORAGE_KEY = 'xinugate-logs-tab';

export function storeLogsTab(tab: LogsTab): void {
  try {
    window.localStorage.setItem(LOGS_TAB_STORAGE_KEY, tab);
  } catch {
    // Storage unavailable: the sidebar just links to plain /logs.
  }
}

export function readStoredLogsTab(): LogsTab | null {
  try {
    const stored = window.localStorage.getItem(LOGS_TAB_STORAGE_KEY);
    return stored === 'requests' || stored === 'console' ? stored : null;
  } catch {
    return null;
  }
}

/** Build the search string for the unified Logs page, preserving an open detail id. */
export function logsTabSearch(tab: LogsTab, id?: string | null): string {
  const params = new URLSearchParams();
  params.set('tab', tab);
  if (id) params.set('id', id);
  return params.toString();
}
