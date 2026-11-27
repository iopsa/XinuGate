// Breakdown tables for the rebuilt Usage Overview (Omniroute §4.9–§4.12).
// All columns sortable (default totalTokens desc, except the provider-date
// table which defaults to date desc); no pagination — the row counts here
// are small (providers, keys, models). The provider-date table keeps its
// own loading/error state and its header date filter replaces the page
// range, like Omniroute's RequestCountByProviderDateTable.

import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { providerLabel } from '@/features/dashboard/utils';
import { filterApiKeyRows, sortBy, type SortDir } from './analyticsView';
import { formatCost, formatTokenCount } from './usageView';
import type {
  UsageAnalyticsApiKeyRow,
  UsageAnalyticsModelRow,
  UsageAnalyticsProviderRow,
  UsageProviderDateRow,
} from '@/services/api/usage';
import styles from './usage.module.scss';

type TableSort = { key: string; dir: SortDir };

function useTableSort(defaultKey: string, defaultDir: SortDir = 'desc') {
  const [sort, setSort] = useState<TableSort>({ key: defaultKey, dir: defaultDir });
  const toggleSort = (key: string, stringKey = false) => {
    setSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: stringKey ? 'asc' : 'desc' }
    );
  };
  return { sort, toggleSort };
}

function SortHeader({
  label,
  sortKey,
  sort,
  onToggle,
  stringKey,
  className,
}: {
  label: string;
  sortKey: string;
  sort: TableSort;
  onToggle: (key: string, stringKey?: boolean) => void;
  stringKey?: boolean;
  className?: string;
}) {
  return (
    <th
      className={className}
      aria-sort={
        sort.key === sortKey ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined
      }
    >
      <button
        type="button"
        className={`${styles.sortBtn} ${sort.key === sortKey ? styles.sortActive : ''}`}
        onClick={() => onToggle(sortKey, stringKey)}
      >
        {label}
        {sort.key === sortKey ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
      </button>
    </th>
  );
}

function ShareCell({ share }: { share: number }) {
  return (
    <td className={styles.num}>
      <div className={styles.shareCell}>
        <div className={styles.segmentTrack}>
          <span className={styles.fill_share} style={{ width: `${Math.min(100, share)}%` }} />
        </div>
        <span>{share.toFixed(1)}%</span>
      </div>
    </td>
  );
}

// ---------------------------------------------------------------------------
// Provider Breakdown (§4.9).
// ---------------------------------------------------------------------------

export function ProviderBreakdownTable({
  rows,
  exact,
}: {
  rows: readonly UsageAnalyticsProviderRow[];
  exact: boolean;
}) {
  const { t } = useTranslation();
  const unknown = t('dashboard.provider_unknown');
  const { sort, toggleSort } = useTableSort('totalTokens');
  const fmt = (value: number) => formatTokenCount(value, exact);
  const totalTokens = useMemo(() => rows.reduce((sum, row) => sum + row.totalTokens, 0), [rows]);
  const sorted = useMemo(() => {
    const getValue = (row: UsageAnalyticsProviderRow): string | number => {
      switch (sort.key) {
        case 'provider':
          return providerLabel(row.provider, unknown);
        case 'requests':
          return row.requests;
        case 'inputTokens':
          return row.promptTokens;
        case 'outputTokens':
          return row.completionTokens;
        case 'cost':
          return row.cost;
        default:
          return row.totalTokens;
      }
    };
    return sortBy(rows, getValue, sort.dir);
  }, [rows, sort, unknown]);

  return (
    <section className={styles.card}>
      <header className={styles.cardHeader}>
        <div>
          <h2>{t('usage.analytics_provider_table_title')}</h2>
          <p>{t('usage.analytics_provider_table_description')}</p>
        </div>
        <span className={styles.countBadge}>{rows.length}</span>
      </header>
      {rows.length === 0 ? (
        <p className={styles.empty}>{t('usage.models_empty')}</p>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <SortHeader
                  label={t('usage.col_provider')}
                  sortKey="provider"
                  sort={sort}
                  onToggle={toggleSort}
                  stringKey
                  className={styles.left}
                />
                <SortHeader
                  label={t('usage.col_requests')}
                  sortKey="requests"
                  sort={sort}
                  onToggle={toggleSort}
                />
                <SortHeader
                  label={t('usage.col_input')}
                  sortKey="inputTokens"
                  sort={sort}
                  onToggle={toggleSort}
                />
                <SortHeader
                  label={t('usage.col_output')}
                  sortKey="outputTokens"
                  sort={sort}
                  onToggle={toggleSort}
                />
                <SortHeader
                  label={t('usage.col_total')}
                  sortKey="totalTokens"
                  sort={sort}
                  onToggle={toggleSort}
                />
                <SortHeader
                  label={t('usage.col_cost')}
                  sortKey="cost"
                  sort={sort}
                  onToggle={toggleSort}
                />
                <th>{t('usage.analytics_col_share')}</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((row) => (
                <tr key={row.provider}>
                  <td className={styles.left}>
                    <strong>{providerLabel(row.provider, unknown)}</strong>
                  </td>
                  <td className={styles.num}>{row.requests.toLocaleString()}</td>
                  <td className={styles.num}>{fmt(row.promptTokens)}</td>
                  <td className={styles.num}>{fmt(row.completionTokens)}</td>
                  <td className={styles.num}>{fmt(row.totalTokens)}</td>
                  <td className={styles.num}>{formatCost(row.cost)}</td>
                  <ShareCell share={totalTokens > 0 ? (row.totalTokens / totalTokens) * 100 : 0} />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Requests by Provider & Date (§4.10).
// ---------------------------------------------------------------------------

export function ProviderDateTable({
  rows,
  loading,
  error,
  dateFilter,
  onDateFilterChange,
  exact,
}: {
  rows: readonly UsageProviderDateRow[];
  loading: boolean;
  error: boolean;
  dateFilter: string;
  onDateFilterChange: (date: string) => void;
  exact: boolean;
}) {
  const { t } = useTranslation();
  const unknown = t('dashboard.provider_unknown');
  const { sort, toggleSort } = useTableSort('date');
  const fmt = (value: number) => formatTokenCount(value, exact);
  const sorted = useMemo(() => {
    const getValue = (row: UsageProviderDateRow): string | number => {
      switch (sort.key) {
        case 'provider':
          return providerLabel(row.provider, unknown);
        case 'requests':
          return row.requests;
        default:
          return sort.key === 'date' ? row.date : row.totalTokens;
      }
    };
    return sortBy(rows, getValue, sort.dir);
  }, [rows, sort, unknown]);

  return (
    <section className={styles.card}>
      <header className={styles.cardHeader}>
        <div>
          <h2>{t('usage.analytics_provider_date_title')}</h2>
          <p>{t('usage.analytics_provider_date_description')}</p>
        </div>
        <label className={styles.dateFilterLabel}>
          <span>{t('usage.analytics_provider_date_filter')}</span>
          <input
            type="date"
            value={dateFilter}
            onChange={(event) => onDateFilterChange(event.target.value)}
          />
        </label>
      </header>
      {loading && rows.length === 0 ? (
        <p className={styles.empty}>{t('common.loading')}</p>
      ) : error ? (
        <p className={styles.errorNote} role="alert">
          {t('usage.error_note')}
        </p>
      ) : rows.length === 0 ? (
        <p className={styles.empty}>{t('usage.chart_empty')}</p>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <SortHeader
                  label={t('usage.analytics_col_date')}
                  sortKey="date"
                  sort={sort}
                  onToggle={toggleSort}
                  stringKey
                  className={styles.left}
                />
                <SortHeader
                  label={t('usage.col_provider')}
                  sortKey="provider"
                  sort={sort}
                  onToggle={toggleSort}
                  stringKey
                />
                <SortHeader
                  label={t('usage.col_requests')}
                  sortKey="requests"
                  sort={sort}
                  onToggle={toggleSort}
                />
                <SortHeader
                  label={t('usage.col_total')}
                  sortKey="totalTokens"
                  sort={sort}
                  onToggle={toggleSort}
                />
              </tr>
            </thead>
            <tbody>
              {sorted.map((row) => (
                <tr key={`${row.date}\u0000${row.provider}`}>
                  <td className={`${styles.left} ${styles.num}`}>{row.date}</td>
                  <td className={styles.left}>
                    <strong>{providerLabel(row.provider, unknown)}</strong>
                  </td>
                  <td className={styles.num}>{row.requests.toLocaleString()}</td>
                  <td className={styles.num}>{fmt(row.totalTokens)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// API Key Breakdown (§4.11).
// ---------------------------------------------------------------------------

export function ApiKeyBreakdownTable({
  rows,
  exact,
}: {
  rows: readonly UsageAnalyticsApiKeyRow[];
  exact: boolean;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const { sort, toggleSort } = useTableSort('totalTokens');
  const fmt = (value: number) => formatTokenCount(value, exact);
  const filtered = useMemo(() => filterApiKeyRows(rows, search), [rows, search]);
  const sorted = useMemo(() => {
    const getValue = (row: UsageAnalyticsApiKeyRow): string | number => {
      switch (sort.key) {
        case 'apiKey':
          return row.apiKey;
        case 'requests':
          return row.requests;
        case 'inputTokens':
          return row.promptTokens;
        case 'outputTokens':
          return row.completionTokens;
        case 'cost':
          return row.cost;
        default:
          return row.totalTokens;
      }
    };
    return sortBy(filtered, getValue, sort.dir);
  }, [filtered, sort]);

  return (
    <section className={styles.card}>
      <header className={styles.cardHeader}>
        <div>
          <h2>{t('usage.analytics_api_key_table_title')}</h2>
          <p>{t('usage.analytics_api_key_table_description')}</p>
        </div>
        <span className={styles.countBadge}>{filtered.length}</span>
      </header>
      <label className={styles.searchLabel}>
        <span>{t('usage.breakdown_search')}</span>
        <input
          type="search"
          className={styles.searchInput}
          value={search}
          placeholder={t('usage.analytics_api_key_search')}
          onChange={(event) => setSearch(event.target.value)}
        />
      </label>
      {filtered.length === 0 ? (
        <p className={styles.empty}>
          {rows.length === 0 ? t('usage.models_empty') : t('usage.analytics_api_key_no_match')}
        </p>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <SortHeader
                  label={t('usage.analytics_col_api_key')}
                  sortKey="apiKey"
                  sort={sort}
                  onToggle={toggleSort}
                  stringKey
                  className={styles.left}
                />
                <SortHeader
                  label={t('usage.col_requests')}
                  sortKey="requests"
                  sort={sort}
                  onToggle={toggleSort}
                />
                <SortHeader
                  label={t('usage.col_input')}
                  sortKey="inputTokens"
                  sort={sort}
                  onToggle={toggleSort}
                />
                <SortHeader
                  label={t('usage.col_output')}
                  sortKey="outputTokens"
                  sort={sort}
                  onToggle={toggleSort}
                />
                <SortHeader
                  label={t('usage.col_total')}
                  sortKey="totalTokens"
                  sort={sort}
                  onToggle={toggleSort}
                />
                <SortHeader
                  label={t('usage.col_cost')}
                  sortKey="cost"
                  sort={sort}
                  onToggle={toggleSort}
                />
              </tr>
            </thead>
            <tbody>
              {sorted.map((row) => (
                <tr key={row.apiKeyId || row.apiKey}>
                  <td className={styles.left}>
                    <strong title={row.apiKeyName || row.apiKeyId}>{row.apiKey}</strong>
                  </td>
                  <td className={styles.num}>{row.requests.toLocaleString()}</td>
                  <td className={styles.num}>{fmt(row.promptTokens)}</td>
                  <td className={styles.num}>{fmt(row.completionTokens)}</td>
                  <td className={styles.num}>{fmt(row.totalTokens)}</td>
                  <td className={styles.num}>{formatCost(row.cost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Model Breakdown (§4.12). The Input cell shows the cache sub-row when the
// model has cached tokens; Share is the server-computed pct.
// ---------------------------------------------------------------------------

export function ModelBreakdownTable({
  rows,
  exact,
}: {
  rows: readonly UsageAnalyticsModelRow[];
  exact: boolean;
}) {
  const { t } = useTranslation();
  const unknown = t('dashboard.provider_unknown');
  const { sort, toggleSort } = useTableSort('totalTokens');
  const fmt = (value: number) => formatTokenCount(value, exact);
  const sorted = useMemo(() => {
    const getValue = (row: UsageAnalyticsModelRow): string | number => {
      switch (sort.key) {
        case 'model':
          return row.model;
        case 'requests':
          return row.requests;
        case 'inputTokens':
          return row.promptTokens;
        case 'outputTokens':
          return row.completionTokens;
        case 'cost':
          return row.cost;
        default:
          return row.totalTokens;
      }
    };
    return sortBy(rows, getValue, sort.dir);
  }, [rows, sort]);

  return (
    <section className={styles.card}>
      <header className={styles.cardHeader}>
        <div>
          <h2>{t('usage.analytics_model_table_title')}</h2>
          <p>{t('usage.analytics_model_table_description')}</p>
        </div>
        <span className={styles.countBadge}>{rows.length}</span>
      </header>
      {rows.length === 0 ? (
        <p className={styles.empty}>{t('usage.models_empty')}</p>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <SortHeader
                  label={t('usage.col_model')}
                  sortKey="model"
                  sort={sort}
                  onToggle={toggleSort}
                  stringKey
                  className={styles.left}
                />
                <SortHeader
                  label={t('usage.col_requests')}
                  sortKey="requests"
                  sort={sort}
                  onToggle={toggleSort}
                />
                <SortHeader
                  label={t('usage.col_input')}
                  sortKey="inputTokens"
                  sort={sort}
                  onToggle={toggleSort}
                />
                <SortHeader
                  label={t('usage.col_output')}
                  sortKey="outputTokens"
                  sort={sort}
                  onToggle={toggleSort}
                />
                <SortHeader
                  label={t('usage.col_total')}
                  sortKey="totalTokens"
                  sort={sort}
                  onToggle={toggleSort}
                />
                <SortHeader
                  label={t('usage.col_cost')}
                  sortKey="cost"
                  sort={sort}
                  onToggle={toggleSort}
                />
                <th>{t('usage.analytics_col_share')}</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((row) => (
                <tr key={`${row.provider}\u0000${row.model}`}>
                  <td className={styles.left}>
                    <strong>{row.model}</strong>
                    <small>{providerLabel(row.provider, unknown)}</small>
                  </td>
                  <td className={styles.num}>{row.requests.toLocaleString()}</td>
                  <td className={styles.num}>
                    {fmt(row.promptTokens)}
                    {row.cachedTokens > 0 && (
                      <small className={styles.cacheSubRow}>
                        {t('usage.analytics_cached_sub', { tokens: fmt(row.cachedTokens) })}
                      </small>
                    )}
                  </td>
                  <td className={styles.num}>{fmt(row.completionTokens)}</td>
                  <td className={styles.num}>{fmt(row.totalTokens)}</td>
                  <td className={styles.num}>{formatCost(row.cost)}</td>
                  <ShareCell share={row.pct} />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
