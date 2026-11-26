import { useCallback, useEffect, useRef, useState } from 'react';
import { useInterval } from '@/hooks/useInterval';
import { dailyUsageApi, usageStreamApi } from '@/services/api';
import type { UsageStreamEvent } from '@/services/api/usage';
import { useAuthStore } from '@/stores';
import { parseUsageStreamEvent } from '@/features/usage/usageView';
import {
  appendRecentRequest,
  applyDailyDelta,
  reapplyDailyDeltas,
  wibDateString,
} from '../dailyTraffic';
import type { DailyUsageResponse } from '../types';

// Daily totals grow as requests arrive, so re-fetch every 10 seconds. The
// buckets themselves only roll over once an hour; a failed fetch keeps the
// last good snapshot instead of blanking the dashboard. The live stream
// below carries the per-request updates in between, so a faster poll would
// mostly re-read the same numbers.
const DAILY_USAGE_POLL_MS = 10_000;
// Same reconnect backoff as 9router's usage stream (and the Usage page).
const STREAM_RECONNECT_MS = 3_000;
// Deltas buffered for re-application after a poll re-sync. The buffer only
// ever holds events from the last poll interval, so 100 is far beyond what
// can accumulate between two 10s polls.
const MAX_BUFFERED_DELTAS = 100;

export type DailyStreamStatus = 'live' | 'polling';

export function useDailyUsage({ enabled }: { enabled?: boolean }) {
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const connected = connectionStatus === 'connected';
  const apiBase = useAuthStore((state) => state.apiBase);
  const managementKey = useAuthStore((state) => state.managementKey);

  const [daily, setDaily] = useState<DailyUsageResponse | null>(null);
  const [dailyError, setDailyError] = useState(false);
  const [streamStatus, setStreamStatus] = useState<DailyStreamStatus>('polling');
  // Rolling recent requests for the Live Requests panel (display-only,
  // newest first, capped). Fed from the same SSE events as the aggregates.
  const [recentRequests, setRecentRequests] = useState<UsageStreamEvent[]>([]);

  // Stream deltas applied since the last poll, in arrival order. The poll
  // replaces the daily data entirely; deltas newer than the poll watermark
  // are re-applied on top, so no request is ever counted twice.
  const deltaBufferRef = useRef<UsageStreamEvent[]>([]);
  // Highest stream seq received so far. Captured when a poll fetch starts,
  // it is the watermark: buffered events at or below it are already inside
  // the snapshot the poll returns.
  const lastSeqRef = useRef(0);
  const streamStatusRef = useRef<DailyStreamStatus>('polling');
  const streamEpochRef = useRef(0);
  const hadDisconnectRef = useRef(false);
  // Mirror of the displayed day for the stream loop, which must not restart
  // every time the 10s poll replaces the daily object.
  const dailyRef = useRef<DailyUsageResponse | null>(null);

  useEffect(() => {
    dailyRef.current = daily;
  }, [daily]);

  // Midnight reset for the rolling list: when the displayed WIB day moves on
  // (e.g. the poll picked up the new day while the stream was down), drop
  // rows from the old day. New-day events reset the list themselves via
  // appendRecentRequest.
  const dailyDate = daily?.date ?? null;
  useEffect(() => {
    if (!dailyDate) return;
    setRecentRequests((prev) =>
      prev.length > 0 && wibDateString(prev[0].timestamp) !== dailyDate ? [] : prev,
    );
  }, [dailyDate]);

  const setStatus = useCallback((status: DailyStreamStatus) => {
    streamStatusRef.current = status;
    setStreamStatus(status);
  }, []);

  const refreshDailyUsage = useCallback(async () => {
    if (!enabled) return;
    const watermark = lastSeqRef.current;
    try {
      const response = await dailyUsageApi.getDailyUsage();
      const buffered = deltaBufferRef.current;
      deltaBufferRef.current = buffered.filter(
        (event) => event.seq > watermark && wibDateString(event.timestamp) === response.date,
      );
      setDaily(reapplyDailyDeltas(response, deltaBufferRef.current, watermark));
      setDailyError(false);
    } catch {
      setDailyError(true);
    }
  }, [enabled]);

  // Live stream (SSE, same fetch + reader pattern as the Usage page and the
  // Console Log page). On connect the server sends a usage-history snapshot
  // — ignored here, its totals are for a rolling window, not the WIB day —
  // then today's buffered events as "replay" frames (list only, never the
  // aggregates), then one event per completed request. The stream stays
  // connected while the tab is hidden: a request that finishes in the
  // background must still land in the Live Requests panel, so nothing here
  // aborts on visibilitychange and the 3s reconnect timer runs either way.
  useEffect(() => {
    if (!connected) {
      setStatus('polling');
      return;
    }
    let cancelled = false;
    let controller: AbortController | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = async () => {
      // Never run two stream loops at once: a reconnect timer can fire
      // while an aborted loop is still unwinding.
      if (cancelled || streamStatusRef.current === 'live') return;
      const epoch = ++streamEpochRef.current;
      try {
        controller = new AbortController();
        const streamUrl = usageStreamApi.getStreamUrl(apiBase);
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
            if (
              typeof raw === 'object' &&
              raw !== null &&
              (raw as Record<string, unknown>).type === 'snapshot'
            ) {
              // A reconnect snapshot only re-syncs: re-fetch the daily data
              // (the snapshot itself is usage-history shaped and must never
              // replace the WIB day). No refresh on the first connect — the
              // mount effect below already fetched.
              if (hadDisconnectRef.current) {
                hadDisconnectRef.current = false;
                void refreshDailyUsage();
              }
              continue;
            }
            if (
              typeof raw === 'object' &&
              raw !== null &&
              (raw as Record<string, unknown>).type === 'replay'
            ) {
              // Replay of today's buffered events, sent after the snapshot
              // on (re)connect: list only. The snapshot already contains
              // these requests, so they must never touch the aggregates
              // (lastSeqRef, delta buffer, daily totals) or they would be
              // counted twice. appendRecentRequest dedupes by seq, so a
              // replayed row that also arrives as a live delta is harmless.
              const replayed = parseUsageStreamEvent({
                ...(raw as Record<string, unknown>),
                type: 'event',
              });
              if (replayed) {
                setRecentRequests((prev) => appendRecentRequest(prev, replayed));
              }
              continue;
            }
            const event = parseUsageStreamEvent(raw);
            if (!event) continue;
            lastSeqRef.current = Math.max(lastSeqRef.current, event.seq);
            // Rolling list first, before the daily-baseline check below:
            // events that arrive before the first poll are dropped by the
            // aggregate path (`if (!current) continue`), but the panel must
            // not start empty.
            setRecentRequests((prev) => appendRecentRequest(prev, event));
            const current = dailyRef.current;
            if (!current) continue; // no daily baseline yet; the next poll picks the event up
            if (wibDateString(event.timestamp) !== current.date) {
              // Midnight crossed mid-stream: the displayed day is over. Do
              // not merge — re-fetch, which returns the new day (the event
              // is already inside that snapshot).
              void refreshDailyUsage();
              continue;
            }
            deltaBufferRef.current = [
              ...deltaBufferRef.current.slice(-(MAX_BUFFERED_DELTAS - 1)),
              event,
            ];
            setDaily((prev) => (prev ? applyDailyDelta(prev, event) : prev));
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
      // those requests twice. The reconnect snapshot (and the next 10s poll)
      // re-syncs the totals, so at most a few seconds of live increments
      // are re-shown from the snapshot instead of from the buffer.
      deltaBufferRef.current = [];
      // The rolling list restarts with the stream: seq numbers restart with
      // the new process, so stale rows would dedupe fresh events away.
      setRecentRequests([]);
      hadDisconnectRef.current = true;
      setStatus('polling');
      reconnectTimer = setTimeout(() => void connect(), STREAM_RECONNECT_MS);
    };

    // No visibilitychange handling on purpose: aborting the stream when the
    // tab hides drops every request that finishes in the background (the
    // panel has no backfill), so the stream simply stays up.
    void connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      controller?.abort();
    };
  }, [apiBase, connected, managementKey, refreshDailyUsage, setStatus]);

  useEffect(() => {
    if (!enabled) return;
    void refreshDailyUsage();
  }, [enabled, refreshDailyUsage]);

  useInterval(
    () => {
      void refreshDailyUsage();
    },
    enabled ? DAILY_USAGE_POLL_MS : null,
  );

  return { daily, dailyError, recentRequests, refreshDailyUsage, streamStatus };
}
