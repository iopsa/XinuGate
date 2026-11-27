/** Tab state for the unified Logs page (/logs). */
export type LogsTab = 'console' | 'requests';

/** Resolve the ?tab= param: only 'requests' switches away from the default console tab. */
export function resolveLogsTab(value: string | null): LogsTab {
  return value === 'requests' ? 'requests' : 'console';
}

/** Build the search string for the unified Logs page, preserving an open detail id. */
export function logsTabSearch(tab: LogsTab, id?: string | null): string {
  const params = new URLSearchParams();
  params.set('tab', tab);
  if (id) params.set('id', id);
  return params.toString();
}
