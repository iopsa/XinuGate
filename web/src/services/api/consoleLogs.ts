import { apiClient } from './client';
import { computeApiUrl } from '@/utils/connection';

export type ConsoleLogLevel = 'debug' | 'info' | 'warn' | 'error';

export type ConsoleLogRange = '1h' | '24h' | '7d' | 'all';

export interface ConsoleLogEntry {
  time: string;
  level: ConsoleLogLevel;
  line: string;
  request_id?: string;
  caller?: string;
  message?: string;
  component?: string;
}

export interface ConsoleLogsResponse {
  success: boolean;
  logs: ConsoleLogEntry[];
  nextCursor?: string;
  truncated?: boolean;
  // P1-24: console.jsonl writer losses (queue-full drops, disk write errors).
  dropped_lines?: number;
  write_errors?: number;
}

export interface ConsoleLogLevelResponse {
  success: boolean;
  level: string;
}

export interface FetchConsoleLogsParams {
  /** Display threshold: all/debug/info/warn/error. Server-side filter. */
  level?: string;
  /** Time range: 1h/24h/7d/all. Server-side filter. */
  range?: ConsoleLogRange;
  /** Component substring. Server-side filter. */
  component?: string;
  /** Page size. Server clamps to 2000. */
  limit?: number;
  /** Opaque cursor from a previous page for older entries. */
  cursor?: string;
}

export const consoleLogsApi = {
  fetchLogs: (params: FetchConsoleLogsParams = {}): Promise<ConsoleLogsResponse> => {
    const query = new URLSearchParams();
    if (params.level) query.set('level', params.level);
    if (params.range) query.set('range', params.range);
    if (params.component) query.set('component', params.component);
    if (params.limit !== undefined) query.set('limit', String(params.limit));
    if (params.cursor) query.set('cursor', params.cursor);
    const suffix = query.toString();
    return apiClient.get(`/console-logs${suffix ? `?${suffix}` : ''}`);
  },

  clearLogs: (): Promise<{ success: boolean }> => apiClient.delete('/console-logs'),

  getLevel: (): Promise<ConsoleLogLevelResponse> => apiClient.get('/console-logs/level'),

  setLevel: (level: string): Promise<ConsoleLogLevelResponse> =>
    apiClient.put('/console-logs/level', { level }),

  getStreamUrl: (apiBase: string): string => {
    const base = computeApiUrl(apiBase);
    const url = new URL(`${base}/console-logs/stream`, window.location.href);
    return url.toString();
  },
};
