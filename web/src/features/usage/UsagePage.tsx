// Usage page: Overview rebuilt Omniroute-style over GET /usage-analytics
// (§4.0–§4.12) + the retained XinuGate extras (Breakdown tab with its
// model/provider filters and export, Success Rate in the stat grid,
// Tokens|Costs family chart and cache donut at the bottom of Overview).
// Fallback Rate is not shown anywhere: it cannot be computed honestly.

import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { providerLabel } from '@/features/dashboard/utils';
import type { UsageHistoryTotals } from '@/services/api/usage';
import { useUsageOverview } from './useUsageOverview';
import { useUsageAnalytics } from './useUsageAnalytics';
import { AnalyticsFilterBar, type CustomRangeValue } from './AnalyticsFilterBar';
import { AnalyticsKpiStrip, CompactStatGrid, EvidenceNotice } from './AnalyticsKpis';
import {
  ActivityHeatmap,
  DailyTrendChart,
  DonutCard,
  ModelOverTimeChart,
  ServiceTierCard,
} from './AnalyticsCharts';
import {
  ApiKeyBreakdownTable,
  ModelBreakdownTable,
  ProviderBreakdownTable,
  ProviderDateTable,
} from './AnalyticsTables';
import {
  datetimeLocalToRFC3339,
  LEGACY_PERIOD_FOR_RANGE,
  sliceDonut,
  TOKEN_DISPLAY_MODE_KEY,
  type AnalyticsRange,
} from './analyticsView';
import {
  breakdownToCsv,
  breakdownToJson,
  buildTokenSegments,
  cacheHitRate,
  filterBreakdownRows,
  filterModelRows,
  formatCost,
  formatTokenCount,
  groupRowsByProvider,
  paginateRows,
  sortBreakdownRows,
  toBreakdownRows,
  uniqueFilterValues,
  type BreakdownRow,
  type BreakdownSort,
  type BreakdownSortKey,
  type UsageTab,
} from './usageView';
import { UsageTrendChart } from './UsageTrendChart';
import styles from './usage.module.scss';

const DASH = '—';
const DONUT_CIRCUMFERENCE = 2 * Math.PI * 42;

function TokenBreakdown({
  totals,
  cacheHit,
  skeleton,
  exact,
}: {
  totals: UsageHistoryTotals;
  cacheHit: number | null;
  skeleton: boolean;
  exact: boolean;
}) {
  const { t } = useTranslation();
  const fmt = (value: number) => formatTokenCount(value, exact);
  const segments = useMemo(() => buildTokenSegments(totals), [totals]);
  const donutParts = useMemo(
    () =>
      segments.map((segment, index) => {
        const length = (segment.share / 100) * DONUT_CIRCUMFERENCE;
        const before = segments
          .slice(0, index)
          .reduce((sum, previous) => sum + (previous.share / 100) * DONUT_CIRCUMFERENCE, 0);
        return { ...segment, length, dashOffset: -before };
      }),
    [segments]
  );

  if (skeleton) {
    return (
      <section className={styles.card}>
        <header className={styles.cardHeader}>
          <div>
            <h2>{t('usage.breakdown_title')}</h2>
            <p>{t('usage.breakdown_description')}</p>
          </div>
        </header>
        <div className={styles.breakdown}>
          <div className={styles.skeletonCircle} role="status" aria-label={t('common.loading')} />
          <div className={styles.segments}>
            {[0, 1, 2].map((index) => (
              <div key={index} className={styles.segment}>
                <span className={`${styles.skeletonBar} ${styles.skeletonBarLabel}`} />
                <span className={`${styles.skeletonBar} ${styles.skeletonBarWide}`} />
              </div>
            ))}
          </div>
        </div>
        <div className={styles.miniGrid}>
          {[0, 1, 2, 3].map((index) => (
            <div key={index}>
              <span className={`${styles.skeletonBar} ${styles.skeletonBarLabel}`} />
              <span className={`${styles.skeletonBar} ${styles.skeletonBarValue}`} />
            </div>
          ))}
        </div>
      </section>
    );
  }

  return (
    <section className={styles.card}>
      <header className={styles.cardHeader}>
        <div>
          <h2>{t('usage.breakdown_title')}</h2>
          <p>{t('usage.breakdown_description')}</p>
        </div>
      </header>
      <div className={styles.breakdown}>
        <div className={styles.donut}>
          <svg viewBox="0 0 100 100" role="img" aria-label={t('usage.breakdown_title')}>
            <circle className={styles.donutTrack} cx="50" cy="50" r="42" />
            {donutParts.map((part) =>
              part.length <= 0 ? null : (
                <circle
                  key={part.key}
                  className={styles[`donut_${part.key}` as keyof typeof styles]}
                  cx="50"
                  cy="50"
                  r="42"
                  strokeDasharray={`${part.length} ${DONUT_CIRCUMFERENCE - part.length}`}
                  strokeDashoffset={part.dashOffset}
                  transform="rotate(-90 50 50)"
                />
              )
            )}
          </svg>
          <div className={styles.donutCenter}>
            <strong>{cacheHit === null ? DASH : `${cacheHit.toFixed(1)}%`}</strong>
            <span>{t('usage.cache_hit')}</span>
          </div>
        </div>
        <div className={styles.segments}>
          {segments.map((segment) => (
            <div key={segment.key} className={styles.segment}>
              <div className={styles.segmentHead}>
                <i className={styles[`dot_${segment.key}` as keyof typeof styles]} />
                <span>{t(segment.labelKey)}</span>
                <strong>{fmt(segment.value)}</strong>
                <em>{segment.share.toFixed(1)}%</em>
              </div>
              <div className={styles.segmentTrack}>
                <span
                  className={styles[`fill_${segment.key}` as keyof typeof styles]}
                  style={{ width: `${segment.share}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className={styles.miniGrid}>
        <div>
          <span>{t('usage.stat_input')}</span>
          <strong>{fmt(totals.inputTokens)}</strong>
        </div>
        <div>
          <span>{t('usage.stat_output')}</span>
          <strong>{fmt(totals.outputTokens)}</strong>
        </div>
        <div>
          <span>{t('usage.segment_cached')}</span>
          <strong>{fmt(totals.cachedTokens)}</strong>
        </div>
        <div>
          <span>{t('usage.mini_failed')}</span>
          <strong>{totals.failed.toLocaleString()}</strong>
        </div>
      </div>
    </section>
  );
}

const SORT_COLUMNS: { key: BreakdownSortKey; labelKey: string }[] = [
  { key: 'name', labelKey: 'usage.col_model' },
  { key: 'requests', labelKey: 'usage.col_requests' },
  { key: 'inputTokens', labelKey: 'usage.col_input' },
  { key: 'outputTokens', labelKey: 'usage.col_output' },
  { key: 'totalTokens', labelKey: 'usage.col_total' },
  { key: 'costUsd', labelKey: 'usage.col_cost' },
];

function downloadFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function BreakdownTable({
  rows,
  view,
  sort,
  search,
  onViewChange,
  onSortChange,
  onSearchChange,
  onExport,
  exact,
}: {
  rows: readonly BreakdownRow[];
  view: 'model' | 'provider';
  sort: BreakdownSort;
  search: string;
  onViewChange: (view: 'model' | 'provider') => void;
  onSortChange: (sort: BreakdownSort) => void;
  onSearchChange: (query: string) => void;
  onExport: (format: 'csv' | 'json') => void;
  exact: boolean;
}) {
  const { t } = useTranslation();
  const unknown = t('dashboard.provider_unknown');
  const fmt = (value: number) => formatTokenCount(value, exact);

  // Page resets when the visible set is re-sliced by the table's own
  // controls. Deliberately NOT on `rows`: the 30s poll refreshes the data
  // (new array identity) and must not yank the user back to page 1.
  // paginateRows clamps the page when a refresh shrinks the set.
  const [page, setPage] = useState(1);
  useEffect(() => {
    setPage(1);
  }, [search, view, sort]);
  const { pageRows, pageCount, safePage, start, end } = paginateRows(rows, page);

  const toggleSort = (key: BreakdownSortKey) => {
    if (sort.key === key) {
      onSortChange({ key, dir: sort.dir === 'asc' ? 'desc' : 'asc' });
    } else {
      onSortChange({ key, dir: key === 'name' ? 'asc' : 'desc' });
    }
  };

  return (
    <section className={styles.card}>
      <header className={styles.cardHeader}>
        <div>
          <h2>{t('usage.models_title')}</h2>
          <p>{t('usage.models_description')}</p>
        </div>
        <span className={styles.countBadge}>{rows.length}</span>
      </header>
      <div className={styles.breakdownToolbar}>
        <div className={styles.viewSwitcher} role="group" aria-label={t('usage.models_title')}>
          {(['model', 'provider'] as const).map((value) => (
            <button
              key={value}
              type="button"
              className={[styles.switchBtn, view === value && styles.switchActive]
                .filter(Boolean)
                .join(' ')}
              aria-pressed={view === value}
              onClick={() => onViewChange(value)}
            >
              {t(value === 'model' ? 'usage.breakdown_by_model' : 'usage.breakdown_by_provider')}
            </button>
          ))}
        </div>
        <label className={styles.searchLabel}>
          <span>{t('usage.breakdown_search')}</span>
          <input
            type="search"
            className={styles.searchInput}
            value={search}
            placeholder={t('usage.breakdown_search_placeholder')}
            onChange={(event) => onSearchChange(event.target.value)}
          />
        </label>
        <div className={styles.exportButtons}>
          <button
            type="button"
            className={styles.exportBtn}
            disabled={rows.length === 0}
            onClick={() => onExport('csv')}
          >
            {t('usage.export_csv')}
          </button>
          <button
            type="button"
            className={styles.exportBtn}
            disabled={rows.length === 0}
            onClick={() => onExport('json')}
          >
            {t('usage.export_json')}
          </button>
        </div>
      </div>
      {rows.length === 0 ? (
        <p className={styles.empty}>{t('usage.models_empty')}</p>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                {SORT_COLUMNS.map((column, index) => (
                  <th
                    key={column.key}
                    className={index === 0 ? styles.left : undefined}
                    aria-sort={
                      sort.key === column.key
                        ? sort.dir === 'asc'
                          ? 'ascending'
                          : 'descending'
                        : undefined
                    }
                  >
                    <button
                      type="button"
                      className={`${styles.sortBtn} ${sort.key === column.key ? styles.sortActive : ''}`}
                      onClick={() => toggleSort(column.key)}
                    >
                      {t(column.labelKey)}
                      {sort.key === column.key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {pageRows.map((row) => (
                <tr key={`${row.provider}\u0000${row.name}`}>
                  <td className={styles.left}>
                    <strong>
                      {view === 'provider' ? providerLabel(row.provider, unknown) : row.name}
                    </strong>
                    <small>
                      {view === 'provider'
                        ? t('usage.breakdown_models', { count: row.modelCount })
                        : providerLabel(row.provider, unknown)}
                    </small>
                  </td>
                  <td className={styles.num}>{row.requests.toLocaleString()}</td>
                  <td className={styles.num}>{fmt(row.inputTokens)}</td>
                  <td className={styles.num}>{fmt(row.outputTokens)}</td>
                  <td className={styles.num}>{fmt(row.totalTokens)}</td>
                  <td className={styles.num}>{formatCost(row.costUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > 0 && (
        <div className={styles.tableFooter}>
          <span>{t('usage.table_showing', { start, end, count: rows.length })}</span>
          <div className={styles.pageButtons}>
            <button
              type="button"
              className={styles.pageBtn}
              disabled={safePage <= 1}
              onClick={() => setPage(safePage - 1)}
            >
              {t('usage.table_prev')}
            </button>
            <span>
              {safePage} / {pageCount}
            </span>
            <button
              type="button"
              className={styles.pageBtn}
              disabled={safePage >= pageCount}
              onClick={() => setPage(safePage + 1)}
            >
              {t('usage.table_next')}
            </button>
          </div>
        </div>
      )}
      <p className={styles.disclaimer}>{t('usage.cost_disclaimer')}</p>
    </section>
  );
}

function defaultCustomRange(): CustomRangeValue {
  const now = new Date();
  const start = new Date(now.getTime() - 30 * 24 * 3600 * 1000);
  const toLocal = (date: Date) => {
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    return `${date.getFullYear()}-${month}-${day}T${hours}:${minutes}`;
  };
  return { start: toLocal(start), end: toLocal(now) };
}

export function UsagePage() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<UsageTab>('overview');
  const [range, setRange] = useState<AnalyticsRange>('30d');
  const [custom, setCustom] = useState<CustomRangeValue>(defaultCustomRange);
  const [selectedKeyIds, setSelectedKeyIds] = useState<string[]>([]);
  const [providerDateFilter, setProviderDateFilter] = useState('');
  const [exact, setExact] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(TOKEN_DISPLAY_MODE_KEY) === 'exact';
    } catch {
      return false;
    }
  });

  // The retained family chart + Breakdown tab run on the legacy endpoint;
  // its period is the analytics range mapped down (1D->24h, 7D->7d,
  // 30D->30d, everything else->all).
  const {
    connected,
    usage,
    loading: legacyLoading,
    error: legacyError,
    connectionStatus,
    hasLoaded: legacyLoaded,
  } = useUsageOverview(LEGACY_PERIOD_FOR_RANGE[range]);
  const {
    analytics,
    providerDateRows,
    providerDateLoading,
    providerDateError,
    error: analyticsError,
    hasLoaded: analyticsLoaded,
    keyOptions,
    streamStatus,
  } = useUsageAnalytics({
    range,
    startDate: range === 'custom' ? datetimeLocalToRFC3339(custom.start) : '',
    endDate: range === 'custom' ? datetimeLocalToRFC3339(custom.end) : '',
    apiKeyIds: selectedKeyIds,
    providerDate: providerDateFilter,
  });

  const [modelFilter, setModelFilter] = useState('');
  const [providerFilter, setProviderFilter] = useState('');
  const [view, setView] = useState<'model' | 'provider'>('model');
  const [sort, setSort] = useState<BreakdownSort>({ key: 'totalTokens', dir: 'desc' });
  const [search, setSearch] = useState('');

  useEffect(() => {
    try {
      window.localStorage.setItem(TOKEN_DISPLAY_MODE_KEY, exact ? 'exact' : 'compact');
    } catch {
      // Private mode etc: the toggle still works for this session.
    }
  }, [exact]);

  const timeline = usage.timeline;
  const filters = useMemo(() => uniqueFilterValues(usage.byModel), [usage.byModel]);
  const rows = useMemo(() => {
    const filtered = filterModelRows(usage.byModel, modelFilter, providerFilter);
    const grouped = view === 'provider' ? groupRowsByProvider(filtered) : toBreakdownRows(filtered);
    return sortBreakdownRows(filterBreakdownRows(grouped, search), sort);
  }, [modelFilter, providerFilter, search, sort, usage.byModel, view]);

  const showSkeleton = connected && !analyticsLoaded && !analyticsError;
  const legacySkeleton = connected && !legacyLoaded && !legacyError;
  const fmt = (value: number) => formatTokenCount(value, exact);

  const handleRangeChange = (next: AnalyticsRange, nextCustom?: CustomRangeValue) => {
    setRange(next);
    if (nextCustom) setCustom(nextCustom);
    // A range change drops the provider-date table's day filter: it
    // replaces the range, so it must not survive a range switch.
    setProviderDateFilter('');
  };

  const handleExport = (format: 'csv' | 'json') => {
    const filename = `xinugate-usage-${view}-${range}.${format}`;
    if (format === 'csv') {
      downloadFile(filename, breakdownToCsv(rows, view), 'text/csv;charset=utf-8');
    } else {
      downloadFile(filename, breakdownToJson(rows), 'application/json;charset=utf-8');
    }
  };

  const unknown = t('dashboard.provider_unknown');
  const costSegments = useMemo(
    () =>
      analytics
        ? sliceDonut(
            analytics.byProvider.filter((row) => row.cost > 0),
            (row) => providerLabel(row.provider, unknown),
            (row) => row.cost
          )
        : [],
    [analytics, unknown]
  );
  const accountSegments = useMemo(
    () =>
      analytics
        ? sliceDonut(
            analytics.byAccount,
            (row) => row.account,
            (row) => row.totalTokens
          )
        : [],
    [analytics]
  );
  const apiKeySegments = useMemo(
    () =>
      analytics
        ? sliceDonut(
            analytics.byApiKey,
            (row) => row.apiKey,
            (row) => row.totalTokens
          )
        : [],
    [analytics]
  );

  return (
    <div className={styles.page}>
      <header className={styles.pageHeader}>
        <div>
          <h1>{t('usage.hero_title')}</h1>
        </div>
        <div className={styles.headerActions}>
          <span
            className={`${styles.statusPill} ${streamStatus === 'live' ? styles.statusOn : ''}`}
          >
            <i />
            {t(streamStatus === 'live' ? 'usage.stream_live' : 'usage.stream_polling')}
          </span>
        </div>
      </header>

      <div className={styles.tabBar} role="tablist">
        {(['overview', 'breakdown'] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            className={tab === value ? styles.tabActive : styles.tab}
            onClick={() => setTab(value)}
          >
            {t(value === 'overview' ? 'usage.tab_overview' : 'usage.tab_breakdown')}
          </button>
        ))}
      </div>

      {tab === 'overview' ? (
        <>
          <AnalyticsFilterBar
            range={range}
            custom={custom}
            onRangeChange={handleRangeChange}
            keyOptions={keyOptions}
            selectedKeyIds={selectedKeyIds}
            onKeyIdsChange={setSelectedKeyIds}
            exact={exact}
            onExactChange={setExact}
          />
          {range === 'all' && analytics && (
            <p className={styles.retentionNote}>
              {t('usage.retention_note', { days: analytics.retentionDays })}
            </p>
          )}

          {analyticsError && (
            <p className={styles.errorNote} role="alert">
              {t('usage.error_note')}
            </p>
          )}
          {connected && analytics && !analytics.enabled && !analyticsError && (
            <p className={styles.empty}>{t('usage.disabled_note')}</p>
          )}
          {connectionStatus !== 'connected' && (
            <p className={styles.empty}>{t('common.disconnected')}</p>
          )}

          {showSkeleton ? (
            <section className={styles.kpiStrip} aria-busy="true">
              {Array.from({ length: 6 }, (_, index) => (
                <div key={index} className={styles.kpi}>
                  <span className={`${styles.skeletonBar} ${styles.skeletonBarLabel}`} />
                  <span className={`${styles.skeletonBar} ${styles.skeletonBarValue}`} />
                </div>
              ))}
            </section>
          ) : analytics ? (
            <div className={styles.overviewStack}>
              <EvidenceNotice data={analytics} />
              <AnalyticsKpiStrip data={analytics} exact={exact} />
              <CompactStatGrid data={analytics} exact={exact} />
              <ActivityHeatmap data={analytics} exact={exact} />
              <div className={styles.dashboardGrid}>
                <DailyTrendChart data={analytics} exact={exact} />
                <DonutCard
                  title={t('usage.analytics_cost_by_provider')}
                  description={t('usage.analytics_cost_by_provider_description')}
                  segments={costSegments}
                  formatValue={formatCost}
                  emptyText={t('usage.analytics_no_cost_data')}
                />
              </div>
              <ServiceTierCard data={analytics} exact={exact} />
              <ModelOverTimeChart data={analytics} exact={exact} />
              <div className={styles.dashboardGrid}>
                <DonutCard
                  title={t('usage.analytics_by_account')}
                  description={t('usage.analytics_by_account_description')}
                  segments={accountSegments}
                  formatValue={fmt}
                  emptyText={t('usage.models_empty')}
                />
                <DonutCard
                  title={t('usage.analytics_by_api_key')}
                  description={t('usage.analytics_by_api_key_description')}
                  segments={apiKeySegments}
                  formatValue={fmt}
                  emptyText={t('usage.models_empty')}
                />
              </div>
              <ProviderBreakdownTable rows={analytics.byProvider} exact={exact} />
              <ProviderDateTable
                rows={providerDateRows}
                loading={providerDateLoading}
                error={providerDateError}
                dateFilter={providerDateFilter}
                onDateFilterChange={setProviderDateFilter}
                exact={exact}
              />
              <ApiKeyBreakdownTable rows={analytics.byApiKey} exact={exact} />
              <ModelBreakdownTable rows={analytics.byModel} exact={exact} />
              <div className={styles.dashboardGrid}>
                <UsageTrendChart
                  timeline={timeline}
                  granularity={usage.granularity}
                  skeleton={legacySkeleton}
                  exact={exact}
                />
                <TokenBreakdown
                  totals={usage.totals}
                  cacheHit={cacheHitRate(usage.totals)}
                  skeleton={legacySkeleton}
                  exact={exact}
                />
              </div>
            </div>
          ) : null}
        </>
      ) : (
        <>
          <div className={styles.filters}>
            <label>
              {t('usage.col_model')}
              <select value={modelFilter} onChange={(event) => setModelFilter(event.target.value)}>
                <option value="">{t('usage.filter_all_models')}</option>
                {filters.models.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('usage.col_provider')}
              <select
                value={providerFilter}
                onChange={(event) => setProviderFilter(event.target.value)}
              >
                <option value="">{t('usage.filter_all_providers')}</option>
                {filters.providers.map((value) => (
                  <option key={value} value={value}>
                    {providerLabel(value, value)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className={styles.retentionNote}>
            {t('usage.analytics_breakdown_range_note', {
              range: t(`usage.analytics_range_${range}`),
            })}
          </p>
          {legacyError && (
            <p className={styles.errorNote} role="alert">
              {t('usage.error_note')}
            </p>
          )}
          {connected && !usage.enabled && !legacyLoading && (
            <p className={styles.empty}>{t('usage.disabled_note')}</p>
          )}
          {connectionStatus !== 'connected' && (
            <p className={styles.empty}>{t('common.disconnected')}</p>
          )}
          <BreakdownTable
            rows={rows}
            view={view}
            sort={sort}
            search={search}
            onViewChange={setView}
            onSortChange={setSort}
            onSearchChange={setSearch}
            onExport={handleExport}
            exact={exact}
          />
        </>
      )}
    </div>
  );
}
