import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconTrash2 } from '@/components/ui/icons';
import { ConsoleLogStream } from './ConsoleLogStream';
import { useAuthStore, useNotificationStore } from '@/stores';
import { consoleLogsApi, type ConsoleLogRange } from '@/services/api/consoleLogs';
import {
  passesLevelThreshold,
  toConsoleEntry,
  type ConsoleEntry,
  type DisplayLevel,
  type LogLevel,
} from '@/lib/consoleLog';
import styles from './TerminalView.module.scss';

const MAX_LINES = 200;
const LOG_LEVELS: LogLevel[] = ['debug', 'info', 'warn', 'error'];
const DISPLAY_LEVELS: DisplayLevel[] = ['all', 'debug', 'info', 'warn', 'error'];
const RANGES: ConsoleLogRange[] = ['1h', '24h', '7d', 'all'];

const entryKey = (entry: ConsoleEntry): string =>
  `${entry.time}|${entry.level}|${entry.line}`;

export function TerminalView({
  onLineCountChange,
}: {
  /** Reports how many lines are currently shown, for the Logs tab badge. */
  onLineCountChange?: (count: number) => void;
}) {
  const { t } = useTranslation();
  const { showNotification, showConfirmation } = useNotificationStore();
  const apiBase = useAuthStore((state) => state.apiBase);
  const managementKey = useAuthStore((state) => state.managementKey);

  const [entries, setEntries] = useState<ConsoleEntry[]>([]);
  // Whether the viewport is pinned to the latest line. Owned here (not in
  // ConsoleLogStream) because MAX_LINES trimming below is gated on it: while
  // the user reads mid-log, new lines must not trim the buffer — trimming
  // 500 -> 200 entries clamps scrollTop to the new bottom, which flips
  // `following` back to true and drags the user down.
  const [following, setFollowing] = useState(true);
  const followingRef = useRef(true);
  const prevFollowingRef = useRef(true);
  useEffect(() => {
    followingRef.current = following;
  }, [following]);
  // Returning to the bottom collapses the buffer back to MAX_LINES (it may
  // have grown past it while unfollowed). Only on a false -> true
  // transition: the initial mount must not trim the 500-line history load.
  useEffect(() => {
    if (following && !prevFollowingRef.current) {
      setEntries((prev) => (prev.length > MAX_LINES ? prev.slice(-MAX_LINES) : prev));
    }
    prevFollowingRef.current = following;
  }, [following]);
  // Server log level: what the server records (PUT /console-logs/level).
  const [logLevel, setLogLevel] = useState<string>('info');
  const [levelBusy, setLevelBusy] = useState(false);
  // Display filters: what this view shows. They only filter, never change
  // what the server records.
  const [displayLevel, setDisplayLevel] = useState<DisplayLevel>('all');
  const [range, setRange] = useState<ConsoleLogRange>('24h');
  const [componentInput, setComponentInput] = useState('');
  const [component, setComponent] = useState('');
  const [nextCursor, setNextCursor] = useState('');
  const [truncated, setTruncated] = useState(false);
  // P1-24: console.jsonl writer losses reported by GET /console-logs.
  // Any non-zero value means the history on screen is incomplete.
  const [droppedLines, setDroppedLines] = useState(0);
  const [writeErrors, setWriteErrors] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [paused, setPaused] = useState(false);
  const [missed, setMissed] = useState(0);
  const seqRef = useRef(0);
  const prependSeqRef = useRef(0);
  const pausedRef = useRef(false);
  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  const adoptBuffer = useCallback((raw: unknown[]) => {
    seqRef.current = 0;
    setEntries(raw.map((item) => toConsoleEntry(item as Record<string, unknown>, seqRef.current++)));
  }, []);

  const mergeBuffer = useCallback((raw: unknown[]) => {
    const incoming = raw.map((item) =>
      toConsoleEntry(item as Record<string, unknown>, seqRef.current++)
    );
    setEntries((prev) => {
      if (prev.length === 0) return incoming;
      const keys = new Set(prev.map(entryKey));
      const fresh = incoming.filter((entry) => !keys.has(entryKey(entry)));
      if (fresh.length === 0) return prev;
      const merged = [...prev, ...fresh].sort(
        (a, b) => Date.parse(a.time) - Date.parse(b.time) || a.seq - b.seq
      );
      // Never trim while the user reads mid-log (see `following` above).
      return followingRef.current ? merged.slice(-MAX_LINES) : merged;
    });
  }, []);

  const loadHistory = useCallback(
    async (opts: { cursor?: string; prepend?: boolean } = {}) => {
      const params = {
        level: displayLevel,
        range,
        component: component || undefined,
        limit: 500,
        cursor: opts.cursor,
      };
      if (opts.prepend) setLoadingMore(true);
      else setLoadingHistory(true);
      try {
        const res = await consoleLogsApi.fetchLogs(params);
        const raw = Array.isArray(res.logs) ? res.logs : [];
        if (opts.prepend) {
          // Older page: prepend, keeping unique (negative) sequence numbers.
          const older = raw.map(
            (item) =>
              toConsoleEntry(item as unknown as Record<string, unknown>, --prependSeqRef.current)
          );
          setEntries((prev) => [...older, ...prev]);
        } else {
          adoptBuffer(raw);
        }
        setNextCursor(res.nextCursor ?? '');
        setTruncated(Boolean(res.truncated));
        setDroppedLines(typeof res.dropped_lines === 'number' ? res.dropped_lines : 0);
        setWriteErrors(typeof res.write_errors === 'number' ? res.write_errors : 0);
      } catch (err) {
        const status = (err as { status?: number } | null)?.status;
        if (status === 410) {
          showNotification(t('console.history_reset'), 'info');
          setNextCursor('');
          setTruncated(false);
        } else {
          showNotification(
            opts.prepend ? t('console.load_more_failed') : t('console.load_failed'),
            'error'
          );
        }
      } finally {
        if (opts.prepend) setLoadingMore(false);
        else setLoadingHistory(false);
      }
    },
    [adoptBuffer, component, displayLevel, range, showNotification, t]
  );

  const fetchLogLevel = async () => {
    try {
      const res = await consoleLogsApi.getLevel();
      if (typeof res.level === 'string') setLogLevel(res.level);
    } catch {
      // keep default
    }
  };

  const handleLevelChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const next = e.target.value;
    const prev = logLevel;
    setLogLevel(next);
    setLevelBusy(true);
    try {
      const res = await consoleLogsApi.setLevel(next);
      if (!res.success) throw new Error('Log level update was rejected');
      setLogLevel(res.level || next);
      showNotification(`Log level set to ${res.level || next} (no restart needed)`, 'success');
    } catch (err) {
      setLogLevel(prev);
      showNotification(
        `${t('console.level_set_failed')}: ${err instanceof Error ? err.message : String(err)}`,
        'error'
      );
    } finally {
      setLevelBusy(false);
    }
  };

  const handleClear = () => {
    // Same confirmation pattern as Purge in RequestLogsPage: nothing is
    // deleted until the user confirms. Cancelling sends no request and
    // leaves the console history untouched.
    showConfirmation({
      title: t('console.clear_confirm_title'),
      message: t('console.clear_confirm_message'),
      confirmText: t('console.clear_confirm'),
      variant: 'danger',
      onConfirm: async () => {
        try {
          await consoleLogsApi.clearLogs();
          setEntries([]);
          setNextCursor('');
          setTruncated(false);
          showNotification(t('console.clear_success'), 'success');
        } catch (err) {
          showNotification(
            `${t('console.clear_failed')}: ${err instanceof Error ? err.message : String(err)}`,
            'error'
          );
        }
      },
    });
  };

  const handlePauseToggle = () => {
    if (paused) {
      // Resume: reload the latest page so lines missed while paused come back.
      setPaused(false);
      setMissed(0);
      void loadHistory();
    } else {
      setPaused(true);
    }
  };

  const handleLoadMore = () => {
    if (!nextCursor || loadingMore) return;
    void loadHistory({ cursor: nextCursor, prepend: true });
  };

  useEffect(() => {
    fetchLogLevel();
  }, []);

  // Debounce the component substring filter before refetching history.
  useEffect(() => {
    const timer = setTimeout(() => setComponent(componentInput.trim()), 500);
    return () => clearTimeout(timer);
  }, [componentInput]);

  // Refetch file history whenever a display filter changes.
  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    let cancelled = false;
    let controller: AbortController | null = null;

    const connect = async () => {
      try {
        controller = new AbortController();
        const streamUrl = consoleLogsApi.getStreamUrl(apiBase);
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

        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        const reader = res.body?.getReader();
        if (!reader) return;

        const decoder = new TextDecoder();
        let buffer = '';

        while (!cancelled) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n');
          buffer = frames.pop() || '';

          for (const frame of frames) {
            const trimmed = frame.trim();
            if (!trimmed.startsWith('data: ')) continue;

            let msg: Record<string, unknown>;
            try {
              msg = JSON.parse(trimmed.slice(6));
            } catch {
              continue;
            }

            if (msg.type === 'init') {
              // Merge, don't replace: the file history loaded above already
              // holds older lines the buffer does not.
              mergeBuffer(Array.isArray(msg.entries) ? msg.entries : []);
            } else if (msg.type === 'line') {
              if (pausedRef.current) {
                setMissed((count) => count + 1);
              } else {
                setEntries((prev) => {
                  const next = [
                    ...prev,
                    toConsoleEntry(msg.entry as Record<string, unknown>, seqRef.current++),
                  ];
                  // Never trim while the user reads mid-log (see `following`
                  // above): trimming here clamped scrollTop to the new
                  // bottom and flipped `following` back to true.
                  return followingRef.current ? next.slice(-MAX_LINES) : next;
                });
              }
            } else if (msg.type === 'clear') {
              setEntries([]);
              setNextCursor('');
              setTruncated(false);
            }
          }
        }
      } catch {
        // stream closed or aborted — reconnect below
      }

      if (!cancelled) {
        setTimeout(connect, 5000);
      }
    };

    connect();

    return () => {
      cancelled = true;
      controller?.abort();
    };
  }, [apiBase, managementKey, mergeBuffer]);

  const visibleEntries = entries.filter((entry) => passesLevelThreshold(entry.level, displayLevel));

  // Report the shown line count to the parent (Logs tab badge).
  useEffect(() => {
    onLineCountChange?.(visibleEntries.length);
  }, [visibleEntries.length, onLineCountChange]);

  return (
    <div className={styles.cardWrapper}>
      {droppedLines > 0 || writeErrors > 0 ? (
        <div className={styles.lossBanner} role="alert">
          {[
            droppedLines > 0
              ? t('console.dropped_lines', { count: droppedLines })
              : null,
            writeErrors > 0
              ? t('console.write_errors', { count: writeErrors })
              : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </div>
      ) : null}
      {/* Upper Level Bar: server level (records) vs display filters (views) */}
      <div className={styles.levelBar}>
        <label className={styles.levelLabel} htmlFor="console-log-level">
          {t('console.server_level')}
        </label>
        <select
          id="console-log-level"
          className={styles.levelSelect}
          value={logLevel}
          disabled={levelBusy}
          onChange={handleLevelChange}
        >
          {LOG_LEVELS.map((level) => (
            <option key={level} value={level}>
              {level}
            </option>
          ))}
        </select>
        <span className={styles.levelHint}>{t('console.server_level_hint')}</span>

        <button
          type="button"
          className={`${styles.wrapButton} ${styles.clearButton}`}
          onClick={handleClear}
        >
          <IconTrash2 size={14} />
          Clear
        </button>
      </div>

      {/* Display filter bar: only affects what this view shows */}
      <div className={styles.levelBar}>
        <label className={styles.levelLabel} htmlFor="console-display-level">
          {t('console.display_level')}
        </label>
        <select
          id="console-display-level"
          className={styles.levelSelect}
          value={displayLevel}
          onChange={(e) => setDisplayLevel(e.target.value as DisplayLevel)}
        >
          {DISPLAY_LEVELS.map((level) => (
            <option key={level} value={level}>
              {t(`console.display_level_${level}`)}
            </option>
          ))}
        </select>

        <label className={styles.levelLabel} htmlFor="console-range">
          {t('console.range')}
        </label>
        <select
          id="console-range"
          className={styles.levelSelect}
          value={range}
          onChange={(e) => setRange(e.target.value as ConsoleLogRange)}
        >
          {RANGES.map((value) => (
            <option key={value} value={value}>
              {t(`console.range_${value}`)}
            </option>
          ))}
        </select>

        <label className={styles.levelLabel} htmlFor="console-component">
          {t('console.component_filter')}
        </label>
        <input
          id="console-component"
          type="search"
          className={styles.filterInput}
          value={componentInput}
          placeholder={t('console.component_placeholder')}
          onChange={(e) => setComponentInput(e.target.value)}
        />

        <button
          type="button"
          aria-pressed={paused}
          className={`${styles.wrapButton} ${paused ? styles.active : ''}`}
          onClick={handlePauseToggle}
        >
          {paused ? t('console.resume') : t('console.pause')}
        </button>
        <button
          type="button"
          className={styles.wrapButton}
          onClick={() => void loadHistory()}
          disabled={loadingHistory}
        >
          {t('console.refresh')}
        </button>
        <button
          type="button"
          className={styles.wrapButton}
          onClick={handleLoadMore}
          disabled={!truncated || loadingMore || loadingHistory}
        >
          {loadingMore ? t('console.loading_more') : t('console.load_more')}
        </button>
      </div>

      {/* Status line */}
      <div className={styles.levelBar}>
        <span className={styles.levelHint}>
          {t('console.status_lines', { count: visibleEntries.length })} · {t('console.range_' + range)} ·{' '}
          {paused
            ? t('console.status_paused', { missed })
            : t('console.status_live')}{' '}
          · {truncated ? t('console.status_more') : t('console.status_end')}
        </span>
      </div>

      {/* Stream Viewer Component */}
      <ConsoleLogStream
        entries={visibleEntries}
        following={following}
        onFollowingChange={setFollowing}
      />
    </div>
  );
}
