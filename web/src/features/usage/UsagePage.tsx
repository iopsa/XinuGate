import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { providerLabel } from '@/features/dashboard/utils';
import type { UsageHistoryTotals } from '@/services/api/usage';
import { useUsageOverview } from './useUsageOverview';
import {
  breakdownToCsv,
  breakdownToJson,
  buildKpis,
  buildTokenSegments,
  cacheHitRate,
  filterBreakdownRows,
  filterModelRows,
  formatCost,
  formatTokens,
  groupRowsByProvider,
  paginateRows,
  sortBreakdownRows,
  toBreakdownRows,
  uniqueFilterValues,
  type BreakdownRow,
  type BreakdownSort,
  type BreakdownSortKey,
  type UsageRange,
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
}: {
  totals: UsageHistoryTotals;
  cacheHit: number | null;
  skeleton: boolean;
}) {
  const { t } = useTranslation();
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
                <strong>{formatTokens(segment.value)}</strong>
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
        <div><span>{t('usage.stat_input')}</span><strong>{formatTokens(totals.inputTokens)}</strong></div>
        <div><span>{t('usage.stat_output')}</span><strong>{formatTokens(totals.outputTokens)}</strong></div>
        <div><span>{t('usage.segment_cached')}</span><strong>{formatTokens(totals.cachedTokens)}</strong></div>
        <div><span>{t('usage.mini_failed')}</span><strong>{totals.failed.toLocaleString()}</strong></div>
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
}: {
  rows: readonly BreakdownRow[];
  view: 'model' | 'provider';
  sort: BreakdownSort;
  search: string;
  onViewChange: (view: 'model' | 'provider') => void;
  onSortChange: (sort: BreakdownSort) => void;
  onSearchChange: (query: string) => void;
  onExport: (format: 'csv' | 'json') => void;
}) {
  const { t } = useTranslation();
  const unknown = t('dashboard.provider_unknown');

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
              className={[styles.switchBtn, view === value && styles.switchActive].filter(Boolean).join(" ")}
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
          <button type="button" className={styles.exportBtn} disabled={rows.length === 0} onClick={() => onExport('csv')}>
            {t('usage.export_csv')}
          </button>
          <button type="button" className={styles.exportBtn} disabled={rows.length === 0} onClick={() => onExport('json')}>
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
                    aria-sort={sort.key === column.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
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
                    <strong>{view === 'provider' ? providerLabel(row.provider, unknown) : row.name}</strong>
                    <small>
                      {view === 'provider'
                        ? t('usage.breakdown_models', { count: row.modelCount })
                        : providerLabel(row.provider, unknown)}
                    </small>
                  </td>
                  <td className={styles.num}>{row.requests.toLocaleString()}</td>
                  <td className={styles.num}>{formatTokens(row.inputTokens)}</td>
                  <td className={styles.num}>{formatTokens(row.outputTokens)}</td>
                  <td className={styles.num}>{formatTokens(row.totalTokens)}</td>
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

export function UsagePage() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<UsageTab>('overview');
  const [range, setRange] = useState<UsageRange>('24h');
  const { connected, usage, loading, error, connectionStatus, hasLoaded } =
    useUsageOverview(range);
  const [modelFilter, setModelFilter] = useState('');
  const [providerFilter, setProviderFilter] = useState('');
  const [view, setView] = useState<'model' | 'provider'>('model');
  const [sort, setSort] = useState<BreakdownSort>({ key: 'totalTokens', dir: 'desc' });
  const [search, setSearch] = useState('');


  const timeline = usage.timeline;
  const filters = useMemo(() => uniqueFilterValues(usage.byModel), [usage.byModel]);
  const rows = useMemo(() => {
    const filtered = filterModelRows(usage.byModel, modelFilter, providerFilter);
    const grouped = view === 'provider' ? groupRowsByProvider(filtered) : toBreakdownRows(filtered);
    return sortBreakdownRows(filterBreakdownRows(grouped, search), sort);
  }, [modelFilter, providerFilter, search, sort, usage.byModel, view]);
  const kpis = useMemo(() => buildKpis(usage.totals), [usage.totals]);
  // First load only: show skeletons until the first fetch completes, so the
  // page never flashes 0/— and an empty message while data is on its way.
  // Later polls refresh in place and keep showing the last known data.
  const showSkeleton = connected && !hasLoaded && !error;
  const handleExport = (format: 'csv' | 'json') => {
    const filename = `xinugate-usage-${view}-${range}.${format}`;
    if (format === 'csv') {
      downloadFile(filename, breakdownToCsv(rows, view), 'text/csv;charset=utf-8');
    } else {
      downloadFile(filename, breakdownToJson(rows), 'application/json;charset=utf-8');
    }
  };

  return (
    <div className={styles.page}>
      <header className={styles.pageHeader}>
        <div>
          <h1>{t('usage.hero_title')}</h1>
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

      <div className={styles.filters}>
        <label>{t('usage.filter_range')}
          <select value={range} onChange={(event) => setRange(event.target.value as UsageRange)}>
            <option value="24h">{t('usage.range_24h')}</option>
            <option value="7d">{t('usage.range_7d')}</option>
            <option value="30d">{t('usage.range_30d')}</option>
            <option value="all">{t('usage.range_all')}</option>
          </select>
        </label>
        <label>{t('usage.col_model')}
          <select value={modelFilter} onChange={(event) => setModelFilter(event.target.value)}>
            <option value="">{t('usage.filter_all_models')}</option>
            {filters.models.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <label>{t('usage.col_provider')}
          <select value={providerFilter} onChange={(event) => setProviderFilter(event.target.value)}>
            <option value="">{t('usage.filter_all_providers')}</option>
            {filters.providers.map((value) => <option key={value} value={value}>{providerLabel(value, value)}</option>)}
          </select>
        </label>
      </div>
      {range === 'all' && (
        <p className={styles.retentionNote}>{t('usage.retention_note', { days: usage.retentionDays })}</p>
      )}

      {error && <p className={styles.errorNote} role="alert">{t('usage.error_note')}</p>}
      {connected && !usage.enabled && !loading && <p className={styles.empty}>{t('usage.disabled_note')}</p>}
      {connectionStatus !== 'connected' && <p className={styles.empty}>{t('common.disconnected')}</p>}

      <section className={styles.kpiStrip} aria-busy={showSkeleton}>
        {showSkeleton
          ? Array.from({ length: 6 }, (_, index) => (
              <div key={index} className={styles.kpi}>
                <span className={`${styles.skeletonBar} ${styles.skeletonBarLabel}`} />
                <span className={`${styles.skeletonBar} ${styles.skeletonBarValue}`} />
              </div>
            ))
          : kpis.map((kpi) => (
              <div key={kpi.key} className={styles.kpi}>
                <span>{t(kpi.labelKey)}</span>
                <strong className={styles[kpi.tone]}>{kpi.value}</strong>
              </div>
            ))}
      </section>

      {tab === 'overview' ? (
        <div className={styles.dashboardGrid}>
          <UsageTrendChart
            timeline={timeline}
            granularity={usage.granularity}
            skeleton={showSkeleton}
          />
          <TokenBreakdown
            totals={usage.totals}
            cacheHit={cacheHitRate(usage.totals)}
            skeleton={showSkeleton}
          />
        </div>
      ) : (
        <BreakdownTable
          rows={rows}
          view={view}
          sort={sort}
          search={search}
          onViewChange={setView}
          onSortChange={setSort}
          onSearchChange={setSearch}
          onExport={handleExport}
        />
      )}
    </div>
  );
}
