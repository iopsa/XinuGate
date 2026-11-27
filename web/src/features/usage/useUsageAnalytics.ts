// Live hook for the rebuilt Usage Overview: GET /usage-analytics plus the
// provider-date table endpoint, polled every 30s, with per-request SSE
// deltas folded in between polls (same pattern as useUsageOverview).
//
// The analytics endpoint caches snapshots server-side for 60s, so a poll
// can return a snapshot that predates SSE events already folded into the
// live view. Applying it would make the numbers visibly drop and then
// jump back on the next poll, so such a snapshot is skipped while events
// are pending (bounded — see shouldSkipStaleSnapshot) instead of
// clobbering the folded state. Events that land between a poll fetch
// starting and its snapshot arriving are never double-counted: they are
// re-applied only by the next fresh snapshot.

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  usageAnalyticsApi,
  usageStreamApi,
  type UsageAnalytics,
  type UsageAnalyticsApiKeyRow,
  type UsageProviderDateRow,
} from '@/services/api';
import { useAuthStore } from '@/stores';
import { useInterval } from '@/hooks/useInterval';
import {
  applyAnalyticsDelta,
  filterableApiKeyRows,
  resolveAnalyticsWindow,
  shouldSkipStaleSnapshot,
  type AnalyticsRange,
} from './analyticsView';
import { parseUsageStreamEvent } from './usageView';
import type { UsageStreamStatus } from './useUsageOverview';

const USAGE_POLL_MS = 30_000;
const STREAM_RECONNECT_MS = 3_000;

export interface UsageAnalyticsQuery {
  range: AnalyticsRange;
  startDate: string;
  endDate: string;
  apiKeyIds: string[];
  providerDate: string;
}

export function useUsageAnalytics(query: UsageAnalyticsQuery) {
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const connected = connectionStatus === 'connected';
  const apiBase = useAuthStore((state) => state.apiBase);
  const managementKey = useAuthStore((state) => state.managementKey);

  const [analytics, setAnalytics] = useState<UsageAnalytics | null>(null);
  const [providerDateRows, setProviderDateRows] = useState<UsageProviderDateRow[]>([]);
  const [providerDateLoading, setProviderDateLoading] = useState(false);
  const [providerDateError, setProviderDateError] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [keyOptions, setKeyOptions] = useState<UsageAnalyticsApiKeyRow[]>([]);
  const [streamStatus, setStreamStatus] = useState<UsageStreamStatus>('polling');

  const queryRef = useRef(query);
  // Kept in sync after every render so the stream loop and the poll
  // always read the current query without reconnecting on each change.
  useEffect(() => {
    queryRef.current = query;
  });
  const analyticsRef = useRef<UsageAnalytics | null>(null);
  useEffect(() => {
    analyticsRef.current = analytics;
  });
  // SSE events folded since the last accepted snapshot, and how many
  // stale snapshots were skipped in a row for them (see load()).
  const pendingEventsRef = useRef(0);
  const skippedSnapshotsRef = useRef(0);
  // Query key of the last accepted snapshot: the stale check only makes
  // sense when the incoming snapshot answers the same query.
  const loadedQueryKeyRef = useRef('');
  const streamStatusRef = useRef<UsageStreamStatus>('polling');
  const streamEpochRef = useRef(0);

  const setStatus = useCallback((status: UsageStreamStatus) => {
    streamStatusRef.current = status;
    setStreamStatus(status);
  }, []);

  const loadProviderDate = useCallback(async () => {
    if (!connected) return;
    const current = queryRef.current;
    setProviderDateLoading(true);
    setProviderDateError(false);
    try {
      const rows = await usageAnalyticsApi.getProviderDate(
        current.providerDate !== ''
          ? { date: current.providerDate }
          : current.range === 'custom'
            ? { range: 'custom', startDate: current.startDate, endDate: current.endDate }
            : { range: current.range }
      );
      setProviderDateRows(rows);
    } catch {
      setProviderDateError(true);
    } finally {
      setProviderDateLoading(false);
    }
  }, [connected]);

  const load = useCallback(async () => {
    if (!connected) return;
    const current = queryRef.current;
    setLoading(true);
    setError(false);
    try {
      const data = await usageAnalyticsApi.get({
        range: current.range,
        startDate: current.startDate,
        endDate: current.endDate,
        apiKeyIds: current.apiKeyIds,
      });
      const prev = analyticsRef.current;
      const queryKey = JSON.stringify(current);
      if (
        prev !== null &&
        queryKey === loadedQueryKeyRef.current &&
        shouldSkipStaleSnapshot(
          prev.summary.totalRequests,
          data.summary.totalRequests,
          pendingEventsRef.current,
          skippedSnapshotsRef.current
        )
      ) {
        // Server-cached snapshot that predates folded SSE events: keep the
        // live view instead of showing the numbers drop and jump back.
        skippedSnapshotsRef.current += 1;
      } else {
        setAnalytics(data);
        loadedQueryKeyRef.current = queryKey;
        pendingEventsRef.current = 0;
        skippedSnapshotsRef.current = 0;
        // Filter options come from the unfiltered response only (Omniroute
        // rule): while a key filter is active the list is left stale
        // rather than shrinking to the filtered set.
        if (current.apiKeyIds.length === 0) {
          setKeyOptions(filterableApiKeyRows(data.byApiKey));
        }
      }
      void loadProviderDate();
    } catch {
      setError(true);
    } finally {
      setLoading(false);
      setHasLoaded(true);
    }
  }, [connected, loadProviderDate]);

  // Live stream (SSE). Snapshot frames are ignored — the poll re-syncs —
  // only per-request event frames are folded into the analytics payload.
  useEffect(() => {
    if (!connected) {
      setStatus('polling');
      return;
    }
    let cancelled = false;
    let controller: AbortController | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = async () => {
      if (cancelled || document.hidden || streamStatusRef.current === 'live') return;
      const epoch = ++streamEpochRef.current;
      try {
        controller = new AbortController();
        const streamUrl = usageStreamApi.getStreamUrl(apiBase);
        const headers: Record<string, string> = { Accept: 'text/event-stream' };
        if (managementKey) {
          headers.Authorization = `Bearer ${managementKey}`;
        }
        const res = await fetch(streamUrl, { method: 'GET', headers, signal: controller.signal });
        if (cancelled || streamEpochRef.current !== epoch) return;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const reader = res.body?.getReader();
        if (!reader) throw new Error('no stream body');

        setStatus('live');
        const decoder = new TextDecoder();
        let buffer = '';
        while (!cancelled && streamEpochRef.current === epoch) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n');
          buffer = frames.pop() || '';
          for (const frame of frames) {
            const trimmed = frame.trim();
            if (!trimmed.startsWith('data: ')) continue;
            let raw: unknown;
            try {
              raw = JSON.parse(trimmed.slice(6));
            } catch {
              continue;
            }
            const event = parseUsageStreamEvent(raw);
            if (!event) continue;
            const current = queryRef.current;
            const window = resolveAnalyticsWindow(current.range, {
              startDate: current.startDate,
              endDate: current.endDate,
            });
            const eventTsMs = event.timestamp * 1000;
            if (
              analyticsRef.current !== null &&
              eventTsMs >= window.startMs &&
              eventTsMs < window.endMs
            ) {
              pendingEventsRef.current += 1;
            }
            setAnalytics((prev) =>
              prev === null ? prev : applyAnalyticsDelta(prev, event, window)
            );
          }
        }
      } catch {
        // Stream closed, aborted or failed — reconnect below unless the
        // page unmounted or a newer loop took over.
      }
      if (cancelled || streamEpochRef.current !== epoch) return;
      setStatus('polling');
      if (!document.hidden) {
        reconnectTimer = setTimeout(() => void connect(), STREAM_RECONNECT_MS);
      }
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        controller?.abort();
      } else if (!cancelled) {
        void connect();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    void connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      controller?.abort();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [apiBase, connected, managementKey, setStatus]);

  const poll = useCallback(() => {
    if (!document.hidden) void load();
  }, [load]);
  useInterval(poll, connected ? USAGE_POLL_MS : null);

  const queryKey = JSON.stringify(query);
  useEffect(() => {
    if (!connected) {
      setAnalytics(null);
      setProviderDateRows([]);
      return;
    }
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, queryKey]);

  const refresh = useCallback(async () => {
    await load();
  }, [load]);

  return {
    analytics,
    providerDateRows,
    providerDateLoading,
    providerDateError,
    loading,
    error,
    hasLoaded,
    keyOptions,
    streamStatus,
    refresh,
  };
}
