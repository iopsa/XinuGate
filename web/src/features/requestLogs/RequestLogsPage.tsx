import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Select } from '@/components/ui/Select';
import { useNotificationStore } from '@/stores';
import {
  requestLogsApi,
  type RequestLogExportRange,
  type RequestLogFiltersResponse,
  type RequestLogGroup,
  type RequestLogStats,
  type RequestLogStatusFilter,
} from '@/services/api/requestLogs';
import {
  formatDurationMs,
  formatTokens,
  mergeGroups,
  sortGroups,
  type RequestLogsSortKey,
  type SortDirection,
} from '@/lib/requestLogs';
import { RequestLogDetailModal } from './RequestLogDetailModal';
import { providerLabel } from '@/features/dashboard/utils';
import styles from './RequestLogsPage.module.scss';

const PAGE_SIZE = 50;
const COLUMNS_KEY = 'xinugate-request-logs-columns';
const REFRESH_KEY = 'xinugate-request-logs-refresh';

const ALL_COLUMNS = [
  'time',
  'status',
  'model',
  'requested',
  'provider',
  'account',
  'apiKey',
  'tokens',
  'duration',
  'ttft',
  'queue',
  'attempts',
  'error',
] as const;

type ColumnId = (typeof ALL_COLUMNS)[number];

const DEFAULT_HIDDEN_COLUMNS: ColumnId[] = ['requested', 'queue'];

const REFRESH_OPTIONS = [0, 1, 5, 10, 30, 60, 120, 300];

const SORT_OPTIONS: Array<{ value: string; key: RequestLogsSortKey; dir: SortDirection }> = [
  { value: 'timestamp:desc', key: 'timestamp', dir: 'desc' },
  { value: 'timestamp:asc', key: 'timestamp', dir: 'asc' },
  { value: 'status:desc', key: 'status', dir: 'desc' },
  { value: 'status:asc', key: 'status', dir: 'asc' },
  { value: 'tokens:desc', key: 'tokens', dir: 'desc' },
  { value: 'tokens:asc', key: 'tokens', dir: 'asc' },
  { value: 'duration_ms:desc', key: 'duration_ms', dir: 'desc' },
  { value: 'duration_ms:asc', key: 'duration_ms', dir: 'asc' },
  { value: 'ttft_ms:desc', key: 'ttft_ms', dir: 'desc' },
  { value: 'ttft_ms:asc', key: 'ttft_ms', dir: 'asc' },
];

function loadColumns(): Set<ColumnId> {
  try {
    const raw = window.localStorage.getItem(COLUMNS_KEY);
    if (!raw) return new Set(ALL_COLUMNS.filter((id) => !DEFAULT_HIDDEN_COLUMNS.includes(id)));
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('bad columns');
    const valid = parsed.filter((id): id is ColumnId =>
      (ALL_COLUMNS as readonly string[]).includes(id),
    );
    return new Set(valid.length > 0 ? valid : ALL_COLUMNS);
  } catch {
    return new Set(ALL_COLUMNS.filter((id) => !DEFAULT_HIDDEN_COLUMNS.includes(id)));
  }
}

function loadRefresh(): number {
  try {
    // P1-2: a missing key means "never saved", which defaults to 10s
    // (auto-refresh ON). Number(null) is 0, so reading the raw string
    // first is what keeps an explicit 0 (Off) apart from "never saved".
    const stored = window.localStorage.getItem(REFRESH_KEY);
    if (stored === null) return 10;
    const raw = Number(stored);
    if (REFRESH_OPTIONS.includes(raw)) return raw;
  } catch {
    // Fall through to the default.
  }
  return 10;
}

function formatClock(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  return new Date(ms).toLocaleTimeString([], { hour12: false });
}

function statusClass(status: number): string {
  if (status >= 200 && status < 400) return styles.statusOk;
  if (status === 0) return styles.statusPending;
  return styles.statusError;
}

export function RequestLogsPage({
  hideHeader = false,
  onTotalChange,
  tab,
}: {
  /** Hide the page header when embedded as a tab of the unified Logs page. */
  hideHeader?: boolean;
  /** Reports the server-side total, for the Logs tab badge. */
  onTotalChange?: (total: number) => void;
  /** Current tab of the unified Logs page, when embedded: written next to ?id=
   * so a detail deep-link refreshes back onto this tab. The routed search
   * params are frozen by PageTransition on same-pathname navigations, so the
   * tab cannot be read back from `prev` here. */
  tab?: string;
}) {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const showConfirmation = useNotificationStore((state) => state.showConfirmation);

  const [groups, setGroups] = useState<RequestLogGroup[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState<RequestLogStats | null>(null);
  const [filterOptions, setFilterOptions] = useState<RequestLogFiltersResponse | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<RequestLogStatusFilter>('all');
  const [provider, setProvider] = useState('');
  const [model, setModel] = useState('');
  const [account, setAccount] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [sortKey, setSortKey] = useState<RequestLogsSortKey>('timestamp');
  const [sortDir, setSortDir] = useState<SortDirection>('desc');
  const [visibleColumns, setVisibleColumns] = useState<Set<ColumnId>>(loadColumns);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [refreshSeconds, setRefreshSeconds] = useState<number>(loadRefresh);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(() => searchParams.get('id'));
  const [exportRange, setExportRange] = useState<RequestLogExportRange>('24h');
  const [exportBusy, setExportBusy] = useState(false);
  // Compact filter bar: open by default on desktop, collapsed on mobile
  // (search + toggle stay visible); the toggle works on desktop too.
  const [filtersOpen, setFiltersOpen] = useState(
    () => typeof window === 'undefined' || window.innerWidth > 768,
  );

  const paramsRef = useRef({ query, status, provider, model, account, apiKey });
  paramsRef.current = { query, status, provider, model, account, apiKey };

  // Debounce the text search like the console component filter (500 ms).
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(searchInput.trim()), 500);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const fetchPage = useCallback(
    async (cursor: string | undefined, append: boolean) => {
      const params = paramsRef.current;
      const response = await requestLogsApi.fetchLogs({
        q: params.query || undefined,
        status: params.status,
        provider: params.provider || undefined,
        model: params.model || undefined,
        account: params.account || undefined,
        apiKey: params.apiKey || undefined,
        limit: PAGE_SIZE,
        cursor,
      });
      setGroups((current) => (append ? mergeGroups(current, response.logs) : response.logs));
      setNextCursor(response.nextCursor ?? null);
      setTotal(response.total);
      setStats(response.stats);
    },
    [],
  );

  const refresh = useCallback(async () => {
    try {
      await fetchPage(undefined, false);
      setError('');
    } catch {
      setError(t('requestLogs.load_failed'));
    }
  }, [fetchPage, t]);

  // Initial load + refetch when filters change.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetchPage(undefined, false)
      .catch(() => {
        if (!cancelled) setError(t('requestLogs.load_failed'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [fetchPage, query, status, provider, model, account, apiKey, t]);

  // Filter dropdown values (once).
  useEffect(() => {
    let cancelled = false;
    requestLogsApi
      .fetchFilters()
      .then((data) => {
        if (!cancelled) setFilterOptions(data);
      })
      .catch(() => {
        // Filter dropdowns stay empty; the table still works.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Polling auto-refresh (Omniroute behavior, literally): default 10 s,
  // configurable 1–300 s, paused while the detail modal is open and while
  // the tab is hidden; refetch immediately when the tab becomes visible.
  useEffect(() => {
    if (refreshSeconds <= 0 || selectedId !== null) return undefined;
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, refreshSeconds * 1000);
    return () => window.clearInterval(timer);
  }, [refreshSeconds, selectedId, refresh]);

  useEffect(() => {
    if (refreshSeconds <= 0) return undefined;
    const onVisibility = () => {
      if (!document.hidden && selectedId === null) void refresh();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [refreshSeconds, selectedId, refresh]);

  // Report the server-side total to the parent (Logs tab badge).
  useEffect(() => {
    onTotalChange?.(total);
  }, [total, onTotalChange]);

  // Persist column + refresh choices.
  useEffect(() => {
    try {
      window.localStorage.setItem(COLUMNS_KEY, JSON.stringify([...visibleColumns]));
    } catch {
      // Storage unavailable; the choice just does not persist.
    }
  }, [visibleColumns]);

  useEffect(() => {
    try {
      window.localStorage.setItem(REFRESH_KEY, String(refreshSeconds));
    } catch {
      // Ignore.
    }
  }, [refreshSeconds]);

  const sortedGroups = useMemo(
    () => sortGroups(groups, sortKey, sortDir),
    [groups, sortKey, sortDir],
  );

  const orderedIds = useMemo(
    () => sortedGroups.flatMap((group) => group.attempts.map((row) => row.id)),
    [sortedGroups],
  );

  const openDetail = useCallback(
    (id: string) => {
      setSelectedId(id);
      // Preserve the other params and the embedding tab (notably ?tab=requests
      // on the unified Logs page) so opening a detail does not switch tabs.
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (tab) next.set('tab', tab);
          next.set('id', id);
          return next;
        },
        { replace: true }
      );
    },
    [setSearchParams, tab],
  );

  const closeDetail = useCallback(() => {
    setSelectedId(null);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (tab) next.set('tab', tab);
        next.delete('id');
        return next;
      },
      { replace: true }
    );
  }, [setSearchParams, tab]);

  const handleLoadMore = useCallback(async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      await fetchPage(nextCursor, true);
      setError('');
    } catch {
      setError(t('requestLogs.load_more_failed'));
    } finally {
      setLoadingMore(false);
    }
  }, [nextCursor, loadingMore, fetchPage, t]);

  const handleExport = useCallback(async () => {
    setExportBusy(true);
    try {
      const data = await requestLogsApi.exportLogs(exportRange);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `request-logs-${exportRange}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch {
      setError(t('requestLogs.export_failed'));
    } finally {
      setExportBusy(false);
    }
  }, [exportRange, t]);

  const handlePurge = useCallback(() => {
    showConfirmation({
      title: t('requestLogs.purge_title'),
      message: t('requestLogs.purge_message'),
      confirmText: t('requestLogs.purge_confirm'),
      variant: 'danger',
      onConfirm: async () => {
        try {
          await requestLogsApi.purge(true);
          await refresh();
        } catch {
          setError(t('requestLogs.purge_failed'));
        }
      },
    });
  }, [showConfirmation, t, refresh]);

  const toggleSort = (key: RequestLogsSortKey) => {
    if (sortKey === key) {
      setSortDir((dir) => (dir === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir('desc');
    }
  };

  const toggleColumn = (id: ColumnId) => {
    setVisibleColumns((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        if (next.size > 1) next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const toggleExpanded = (correlationId: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(correlationId)) next.delete(correlationId);
      else next.add(correlationId);
      return next;
    });
  };

  const has = (id: ColumnId) => visibleColumns.has(id);
  const sortArrow = (key: RequestLogsSortKey) =>
    sortKey === key ? (sortDir === 'asc' ? ' ↑' : ' ↓') : '';

  const activeFilterCount = useMemo(
    () =>
      (status !== 'all' ? 1 : 0) +
      (provider ? 1 : 0) +
      (model ? 1 : 0) +
      (account ? 1 : 0) +
      (apiKey ? 1 : 0) +
      (query ? 1 : 0),
    [status, provider, model, account, apiKey, query],
  );

  const sortLabel = (key: RequestLogsSortKey, dir: SortDirection) => {
    const label =
      key === 'timestamp'
        ? t('requestLogs.column_time')
        : key === 'status'
          ? t('requestLogs.column_status')
          : key === 'tokens'
            ? t('requestLogs.column_tokens')
            : key === 'duration_ms'
              ? t('requestLogs.column_duration')
              : t('requestLogs.column_ttft');
    return `${label}${dir === 'asc' ? ' ↑' : ' ↓'}`;
  };

  const handleSortSelect = (value: string) => {
    const option = SORT_OPTIONS.find((item) => item.value === value);
    if (!option) return;
    setSortKey(option.key);
    setSortDir(option.dir);
  };

  const th = (key: RequestLogsSortKey, label: string) => (
    <th>
      <button type="button" className={styles.sortButton} onClick={() => toggleSort(key)}>
        {label}
        {sortArrow(key)}
      </button>
    </th>
  );

  return (
    <div className={styles.container}>
      {!hideHeader && (
        <div className={styles.header}>
          <h1 className={styles.title}>{t('requestLogs.title')}</h1>
          <p className={styles.subtitle}>{t('requestLogs.subtitle')}</p>
        </div>
      )}

      {stats && (
        <div className={styles.stats} role="status">
          <span><strong>{t('requestLogs.stat_total')}</strong> {stats.total}</span>
          <span><strong>{t('requestLogs.stat_running')}</strong> {stats.running}</span>
          <span><strong>{t('requestLogs.stat_success')}</strong> {stats.success}</span>
          <span><strong>{t('requestLogs.stat_error')}</strong> {stats.error}</span>
          <span><strong>{t('requestLogs.stat_keys')}</strong> {stats.keys}</span>
          <span className={styles.muted}>{t('requestLogs.stat_shown', { count: groups.length, total })}</span>
        </div>
      )}

      <div className={`${styles.filters} ${filtersOpen ? '' : styles.filtersCollapsed}`}>
        <button
          type="button"
          className={styles.filterToggle}
          aria-expanded={filtersOpen}
          onClick={() => setFiltersOpen((open) => !open)}
        >
          {t('requestLogs.filters')}
          {activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
        </button>
        <input
          className={styles.search}
          type="search"
          value={searchInput}
          onChange={(event) => setSearchInput(event.target.value)}
          placeholder={t('requestLogs.search_placeholder')}
          aria-label={t('requestLogs.search_placeholder')}
        />
        <Select
          value={status}
          fullWidth={false}
          size="sm"
          ariaLabel={t('requestLogs.status')}
          options={[
            { value: 'all', label: t('requestLogs.status_all') },
            { value: 'success', label: t('requestLogs.status_success') },
            { value: 'error', label: t('requestLogs.status_error') },
            { value: 'pending', label: t('requestLogs.status_pending') },
          ]}
          onChange={(value) => setStatus(value as RequestLogStatusFilter)}
        />
        <Select
          value={provider}
          fullWidth={false}
          size="sm"
          ariaLabel={t('requestLogs.provider')}
          placeholder={t('requestLogs.provider')}
          options={(filterOptions?.providers ?? []).map((value) => ({ value, label: providerLabel(value, value) }))}
          onChange={setProvider}
        />
        <Select
          value={model}
          fullWidth={false}
          size="sm"
          ariaLabel={t('requestLogs.model')}
          placeholder={t('requestLogs.model')}
          options={(filterOptions?.models ?? []).map((value) => ({ value, label: value }))}
          onChange={setModel}
        />
        <Select
          value={account}
          fullWidth={false}
          size="sm"
          ariaLabel={t('requestLogs.account')}
          placeholder={t('requestLogs.account')}
          options={(filterOptions?.accounts ?? []).map((entry) => ({
            value: entry.id,
            label: entry.name,
          }))}
          onChange={setAccount}
        />
        <Select
          value={apiKey}
          fullWidth={false}
          size="sm"
          ariaLabel={t('requestLogs.api_key')}
          placeholder={t('requestLogs.api_key')}
          options={(filterOptions?.apiKeys ?? []).map((entry) => ({
            value: entry.id,
            label: entry.name,
          }))}
          onChange={setApiKey}
        />
        <Select
          value={`${sortKey}:${sortDir}`}
          fullWidth={false}
          size="sm"
          ariaLabel={t('requestLogs.sort')}
          options={SORT_OPTIONS.map((option) => ({
            value: option.value,
            label: sortLabel(option.key, option.dir),
          }))}
          onChange={handleSortSelect}
        />
        <Select
          value={String(refreshSeconds)}
          fullWidth={false}
          size="sm"
          ariaLabel={t('requestLogs.refresh')}
          options={REFRESH_OPTIONS.map((seconds) => ({
            value: String(seconds),
            label:
              seconds === 0
                ? t('requestLogs.refresh_off')
                : t('requestLogs.refresh_seconds', { seconds }),
          }))}
          onChange={(value) => setRefreshSeconds(Number(value))}
        />
        <details className={styles.columns}>
          <summary>{t('requestLogs.columns')}</summary>
          <div className={styles.columnsMenu}>
            {ALL_COLUMNS.map((id) => (
              <label key={id}>
                <input
                  type="checkbox"
                  checked={visibleColumns.has(id)}
                  onChange={() => toggleColumn(id)}
                />
                {t(`requestLogs.column_${id}`)}
              </label>
            ))}
          </div>
        </details>
      </div>

      <div className={styles.actions}>
        <Select
          value={exportRange}
          ariaLabel={t('requestLogs.export_range')}
          options={(['1h', '6h', '12h', '24h'] as RequestLogExportRange[]).map((range) => ({
            value: range,
            label: range,
          }))}
          onChange={(value) => setExportRange(value as RequestLogExportRange)}
        />
        <Button variant="secondary" size="sm" onClick={handleExport} loading={exportBusy}>
          {t('requestLogs.export')}
        </Button>
        <Button variant="danger" size="sm" onClick={handlePurge}>
          {t('requestLogs.purge')}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => void refresh()}>
          {t('requestLogs.refresh_now')}
        </Button>
        {selectedId !== null && (
          <span className={styles.muted}>{t('requestLogs.polling_paused')}</span>
        )}
      </div>

      {error !== '' && <p className={styles.error}>{error}</p>}

      {loading ? (
        <p className={styles.muted}>{t('requestLogs.loading')}</p>
      ) : sortedGroups.length === 0 ? (
        <EmptyState
          title={t('requestLogs.empty')}
          description={t('requestLogs.empty_hint')}
        />
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                {has('time') && th('timestamp', t('requestLogs.column_time'))}
                {has('status') && th('status', t('requestLogs.column_status'))}
                {has('model') && <th>{t('requestLogs.column_model')}</th>}
                {has('requested') && <th>{t('requestLogs.column_requested')}</th>}
                {has('provider') && <th>{t('requestLogs.column_provider')}</th>}
                {has('account') && <th>{t('requestLogs.column_account')}</th>}
                {has('apiKey') && <th>{t('requestLogs.column_apiKey')}</th>}
                {has('tokens') && th('tokens', t('requestLogs.column_tokens'))}
                {has('duration') && th('duration_ms', t('requestLogs.column_duration'))}
                {has('ttft') && th('ttft_ms', t('requestLogs.column_ttft'))}
                {has('queue') && <th>{t('requestLogs.column_queue')}</th>}
                {has('attempts') && <th>{t('requestLogs.column_attempts')}</th>}
                {has('error') && <th>{t('requestLogs.column_error')}</th>}
              </tr>
            </thead>
            <tbody>
              {sortedGroups.map((group) => {
                const latest = group.latest;
                const isExpanded = expanded.has(group.correlationId);
                return [
                  <tr
                    key={group.correlationId}
                    className={styles.row}
                    onClick={() => openDetail(latest.id)}
                  >
                    {has('time') && <td>{formatClock(latest.timestamp)}</td>}
                    {has('status') && (
                      <td>
                        <span className={`${styles.status} ${statusClass(latest.status)}`}>
                          {latest.status || '—'}
                        </span>
                        {group.groupStatus === 'healed' && (
                          <span className={styles.healed} title={t('requestLogs.healed_hint')}>
                            {t('requestLogs.healed')}
                          </span>
                        )}
                      </td>
                    )}
                    {has('model') && <td>{latest.model || '—'}</td>}
                    {has('requested') && <td>{latest.requested_model || '—'}</td>}
                    {has('provider') && <td>{providerLabel(latest.provider, latest.provider || '—')}</td>}
                    {has('account') && <td>{latest.account || '—'}</td>}
                    {has('apiKey') && <td title={latest.api_key_id}>{latest.api_key_name || '—'}</td>}
                    {has('tokens') && (
                      <td
                        title={t('requestLogs.tokens_title', {
                          cacheRead: latest.cache_read,
                          cacheCreation: latest.cache_creation,
                          reasoning: latest.reasoning_tokens,
                        })}
                      >
                        {formatTokens(latest.tokens_in)} / {formatTokens(latest.tokens_out)}
                      </td>
                    )}
                    {has('duration') && <td>{formatDurationMs(latest.duration_ms)}</td>}
                    {has('ttft') && <td>{formatDurationMs(latest.ttft_ms)}</td>}
                    {has('queue') && <td>{formatDurationMs(latest.queue_wait_ms)}</td>}
                    {has('attempts') && (
                      <td>
                        {group.attemptCount > 1 ? (
                          <button
                            type="button"
                            className={styles.attemptsButton}
                            onClick={(event) => {
                              event.stopPropagation();
                              toggleExpanded(group.correlationId);
                            }}
                            aria-expanded={isExpanded}
                          >
                            {isExpanded ? '▾' : '▸'} ×{group.attemptCount}
                          </button>
                        ) : (
                          '1'
                        )}
                      </td>
                    )}
                    {has('error') && (
                      <td className={styles.errorCell} title={latest.error_summary || ''}>
                        {latest.error_type || '—'}
                      </td>
                    )}
                  </tr>,
                  ...(isExpanded
                    ? group.attempts.slice(1).map((attempt, attemptIndex) => (
                        <tr
                          key={attempt.id}
                          className={`${styles.row} ${styles.retryRow}`}
                          onClick={() => openDetail(attempt.id)}
                        >
                          {has('time') && <td>{formatClock(attempt.timestamp)}</td>}
                          {has('status') && (
                            <td>
                              <span className={`${styles.status} ${statusClass(attempt.status)}`}>
                                {attempt.status || '—'}
                              </span>
                            </td>
                          )}
                          {has('model') && <td>{attempt.model || '—'}</td>}
                          {has('requested') && <td>{attempt.requested_model || '—'}</td>}
                          {has('provider') && <td>{providerLabel(attempt.provider, attempt.provider || '—')}</td>}
                          {has('account') && <td>{attempt.account || '—'}</td>}
                          {has('apiKey') && <td title={attempt.api_key_id}>{attempt.api_key_name || '—'}</td>}
                          {has('tokens') && (
                            <td>
                              {formatTokens(attempt.tokens_in)} / {formatTokens(attempt.tokens_out)}
                            </td>
                          )}
                          {has('duration') && <td>{formatDurationMs(attempt.duration_ms)}</td>}
                          {has('ttft') && <td>{formatDurationMs(attempt.ttft_ms)}</td>}
                          {has('queue') && <td>{formatDurationMs(attempt.queue_wait_ms)}</td>}
                          {has('attempts') && (
                            <td className={styles.muted}>
                              {t('requestLogs.attempt', { n: group.attemptCount - attemptIndex - 1 })}
                            </td>
                          )}
                          {has('error') && (
                            <td className={styles.errorCell} title={attempt.error_summary || ''}>
                              {attempt.error_type || '—'}
                            </td>
                          )}
                        </tr>
                      ))
                    : []),
                ];
              })}
            </tbody>
          </table>
        </div>
      )}

      {nextCursor && (
        <div className={styles.loadMore}>
          <Button variant="secondary" onClick={handleLoadMore} loading={loadingMore}>
            {t('requestLogs.load_more')}
          </Button>
        </div>
      )}

      <RequestLogDetailModal
        id={selectedId}
        orderedIds={orderedIds}
        onClose={closeDetail}
        onNavigate={openDetail}
      />
    </div>
  );
}
