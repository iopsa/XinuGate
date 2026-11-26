import { useCallback, useEffect, useRef, useState } from 'react';
import {
  normalizeUsageHistory,
  usageHistoryApi,
  usageStreamApi,
  type UsageHistory,
  type UsageStreamEvent,
} from '@/services/api';
import { useAuthStore } from '@/stores';
import { useInterval } from '@/hooks/useInterval';
import { applyUsageDelta, parseUsageStreamEvent, reapplyUsageDeltas, type UsageRange } from './usageView';

// Re-fetch while the page is visible; 9router polls its Overview every
// 5s/30s, this page settles for 30s as the poll fallback — the live stream
// below carries the per-request updates in between, so a faster poll would
// mostly re-read the same numbers.
const USAGE_POLL_MS = 30_000;
// Same reconnect backoff as 9router's usage stream.
const STREAM_RECONNECT_MS = 3_000;
// Deltas buffered for re-application after a poll/snapshot re-sync. The
// buffer only ever holds events from the last poll interval, so 100 is far
// beyond what can accumulate between two 30s polls.
const MAX_BUFFERED_DELTAS = 100;

export type UsageStreamStatus = 'live' | 'polling';

const EMPTY_USAGE: UsageHistory = {
  enabled: false,
  period: 'all',
  granularity: 'daily',
  retentionDays: 90,
  seq: 0,
  totals: {
    requests: 0,
    failed: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    totalTokens: 0,
    costUsd: 0,
  },
  byModel: [],
  timeline: [],
};

function isUsageStreamSnapshot(raw: unknown): raw is Record<string, unknown> {
  return (
    typeof raw === 'object' &&
    raw !== null &&
    (raw as Record<string, unknown>).type === 'snapshot' &&
    typeof (raw as Record<string, unknown>).totals === 'object'
  );
}

export function useUsageOverview(period: UsageRange) {
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const connected = connectionStatus === 'connected';
  const apiBase = useAuthStore((state) => state.apiBase);
  const managementKey = useAuthStore((state) => state.managementKey);

  const [usage, setUsage] = useState<UsageHistory>(EMPTY_USAGE);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  // True once the first fetch has completed (success or failure). The page
  // shows skeletons until then, so it never flashes 0/— and an empty message
  // while the first response is still on its way.
  const [hasLoaded, setHasLoaded] = useState(false);
  const [streamStatus, setStreamStatus] = useState<UsageStreamStatus>('polling');

  // Stream deltas applied since the last poll/snapshot, in arrival order.
  // The poll (or a stream snapshot) replaces the totals entirely; deltas
  // with seq above the snapshot watermark are re-applied on top, so no
  // request is ever counted twice.
  const deltaBufferRef = useRef<UsageStreamEvent[]>([]);
  const streamStatusRef = useRef<UsageStreamStatus>('polling');
  const streamEpochRef = useRef(0);

  const setStatus = useCallback((status: UsageStreamStatus) => {
    streamStatusRef.current = status;
    setStreamStatus(status);
  }, []);

  const load = useCallback(async () => {
    if (!connected) return;
    setLoading(true);
    setError(false);
    try {
      const result = await usageHistoryApi.get(period);
      const buffered = deltaBufferRef.current;
      deltaBufferRef.current = buffered.filter((event) => event.seq > result.seq);
      setUsage(reapplyUsageDeltas(result, deltaBufferRef.current, result.seq));
    } catch {
      setUsage(EMPTY_USAGE);
      setError(true);
    } finally {
      setLoading(false);
      setHasLoaded(true);
    }
  }, [connected, period]);

  const clear = useCallback(async () => {
    if (!connected) return;
    await usageHistoryApi.clear();
    await load();
  }, [connected, load]);

  // Live stream (SSE, same fetch + reader pattern as the Console Log page).
  // On connect the server sends a snapshot for the selected period, then one
  // event per completed request. The stream pauses while the tab is hidden
  // (same guard as the 30s poll) and reconnects 3s after a drop.
  useEffect(() => {
    if (!connected) {
      setStatus('polling');
      return;
    }
    let cancelled = false;
    let controller: AbortController | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = async () => {
      // Never run two stream loops at once: the visibility handler can fire
      // while an aborted loop is still unwinding.
      if (cancelled || document.hidden || streamStatusRef.current === 'live') return;
      const epoch = ++streamEpochRef.current;
      try {
        controller = new AbortController();
        const streamUrl = usageStreamApi.getStreamUrl(apiBase, period);
        const headers: Record<string, string> = {
          Accept: 'text/event-stream',
        };
        if (managementKey) {
          headers.Authorization = `Bearer ${managementKey}`;
        }
        const res = await fetch(streamUrl, {
          method: 'GET',
          headers,
          signal: controller.signal,
        });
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
            if (!trimmed.startsWith('data: ')) continue; // heartbeat comments + blanks
            let raw: unknown;
            try {
              raw = JSON.parse(trimmed.slice(6));
            } catch {
              continue;
            }
            if (isUsageStreamSnapshot(raw)) {
              const snapshot = normalizeUsageHistory(raw);
              const buffered = deltaBufferRef.current;
              deltaBufferRef.current = buffered.filter((event) => event.seq > snapshot.seq);
              setUsage(reapplyUsageDeltas(snapshot, deltaBufferRef.current, snapshot.seq));
            } else {
              const event = parseUsageStreamEvent(raw);
              if (!event) continue;
              deltaBufferRef.current = [
                ...deltaBufferRef.current.slice(-(MAX_BUFFERED_DELTAS - 1)),
                event,
              ];
              setUsage((prev) => applyUsageDelta(prev, event));
            }
          }
        }
      } catch {
        // Stream closed, aborted or failed — reconnect below unless the
        // page unmounted or a newer loop took over.
      }
      if (cancelled || streamEpochRef.current !== epoch) return;
      // The connection dropped: discard buffered deltas. They were published
      // by the process that just went away, and its sequence numbers restart
      // from zero — re-applying them against a fresh snapshot would count
      // those requests twice. The reconnect snapshot (and the next 30s poll)
      // re-syncs the totals, so at most a few seconds of live increments
      // are re-shown from the snapshot instead of from the buffer.
      deltaBufferRef.current = [];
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
  }, [apiBase, connected, managementKey, period, setStatus]);

  // Auto-refresh, skipped while the tab is hidden (same guard 9router uses
  // for its Overview polling). This is the fallback and the periodic
  // re-sync; the stream carries the live updates between polls.
  const poll = useCallback(() => {
    if (!document.hidden) void load();
  }, [load]);
  useInterval(poll, connected ? USAGE_POLL_MS : null);

  useEffect(() => {
    if (!connected) {
      setUsage(EMPTY_USAGE);
      return;
    }
    // A period change starts from a fresh snapshot; buffered deltas belong
    // to the previous window and are re-derived from the new one.
    deltaBufferRef.current = [];
    void load();
  }, [connected, load]);

  const refresh = useCallback(async () => {
    await load();
  }, [load]);

  return {
    connectionStatus,
    connected,
    usage,
    loading,
    error,
    hasLoaded,
    refresh,
    clear,
    streamStatus,
  };
}
