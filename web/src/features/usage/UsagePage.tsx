import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconRefreshCw } from '@/components/ui/icons';
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh';
import { formatDateTimeValue } from '@/utils/format';
import { providerLabel } from '@/features/dashboard/utils';
import type {
  UsageHistoryModelRow,
  UsageHistoryTimePoint,
  UsageHistoryTotals,
} from '@/services/api/usage';
import { useUsageOverview } from './useUsageOverview';
import {
  buildKpis,
  buildTokenSegments,
  cacheHitRate,
  downsampleTimeline,
  filterModelRows,
  filterTimelineByRange,
  trendScale,
  uniqueFilterValues,
  type UsageRange,
  type UsageTab,
} from './usageView';
import styles from './usage.module.scss';

const DASH = '—';
const DONUT_CIRCUMFERENCE = 2 * Math.PI * 42;

const formatTokens = (value: number): string => {
  if (value < 100_000) return Math.round(value).toLocaleString();
  if (value < 1_000_000) return `${(value / 1000).toFixed(1)}K`;
  if (value < 1_000_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  return `${(value / 1_000_000_000).toFixed(2)}B`;
};

const formatCost = (value: number): string => {
  if (!Number.isFinite(value) || value <= 0) return '$0.00';
  if (value < 0.01) return '<$0.01';
  if (value < 1000) return `$${value.toFixed(2)}`;
  return `$${formatTokens(value)}`;
};

type TrendProps = {
  timeline: readonly UsageHistoryTimePoint[];
  language: string;
};

function TokenTrend({ timeline, language }: TrendProps) {
  const { t } = useTranslation();
  const bars = useMemo(() => downsampleTimeline(timeline), [timeline]);
  const scale = trendScale(bars);
  const first = timeline[0]?.hour;
  const last = timeline[timeline.length - 1]?.hour;

  return (
    <section className={styles.card}>
      <header className={styles.cardHeader}>
        <div>
          <h2>{t('usage.trend_title')}</h2>
          <p>{t('usage.trend_description')}</p>
        </div>
        <div className={styles.chartLegend}>
          <span><i className={styles.dotInput} />{t('usage.stat_input')}</span>
          <span><i className={styles.dotOutput} />{t('usage.segment_output')}</span>
        </div>
      </header>
      {timeline.length === 0 ? (
        <p className={styles.empty}>{t('usage.trend_empty')}</p>
      ) : (
        <>
          <div className={styles.chart}>
            <div className={styles.yAxis} aria-hidden="true">
              <span>{formatTokens(scale)}</span>
              <span>{formatTokens(scale / 2)}</span>
              <span>0</span>
            </div>
            <div className={styles.plot}>
              {bars.map((point) => {
                const inputPct = Math.min(100, (point.inputTokens / scale) * 100);
                const outputPct = Math.min(100, (point.outputTokens / scale) * 100);
                return (
                  <div
                    key={point.hour}
                    className={styles.bar}
                    title={`${formatDateTimeValue(point.hour, language)} · ${t('usage.stat_input')}: ${formatTokens(point.inputTokens)} · ${t('usage.segment_output')}: ${formatTokens(point.outputTokens)}`}
                  >
                    <span className={styles.barOutput} style={{ height: `${outputPct}%` }} />
                    <span className={styles.barInput} style={{ height: `${inputPct}%` }} />
                  </div>
                );
              })}
            </div>
          </div>
          <div className={styles.xAxis} aria-hidden="true">
            <span>{first ? formatDateTimeValue(first, language) : DASH}</span>
            <span>{last ? formatDateTimeValue(last, language) : DASH}</span>
          </div>
        </>
      )}
    </section>
  );
}

function TokenBreakdown({
  totals,
  cacheHit,
}: {
  totals: UsageHistoryTotals;
  cacheHit: number | null;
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

function ModelTable({ rows }: { rows: readonly UsageHistoryModelRow[] }) {
  const { t } = useTranslation();
  const unknown = t('dashboard.provider_unknown');
  return (
    <section className={styles.card}>
      <header className={styles.cardHeader}>
        <div>
          <h2>{t('usage.models_title')}</h2>
          <p>{t('usage.models_description')}</p>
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
                <th className={styles.left}>{t('usage.col_model')}</th>
                <th>{t('usage.col_requests')}</th>
                <th>{t('usage.col_input')}</th>
                <th>{t('usage.col_output')}</th>
                <th>{t('usage.col_total')}</th>
                <th>{t('usage.col_cost')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={`${row.provider}\u0000${row.model}`}>
                  <td className={styles.left}>
                    <strong>{row.model}</strong>
                    <small>{providerLabel(row.provider, unknown)}</small>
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
      <p className={styles.disclaimer}>{t('usage.cost_disclaimer')}</p>
    </section>
  );
}

export function UsagePage() {
  const { t, i18n } = useTranslation();
  const { connected, usage, loading, error, refresh, connectionStatus } = useUsageOverview();
  const [tab, setTab] = useState<UsageTab>('overview');
  const [range, setRange] = useState<UsageRange>('24h');
  const [modelFilter, setModelFilter] = useState('');
  const [providerFilter, setProviderFilter] = useState('');

  useHeaderRefresh(refresh, connected);

  const timeline = useMemo(() => filterTimelineByRange(usage.timeline, range), [range, usage.timeline]);
  const filters = useMemo(() => uniqueFilterValues(usage.byModel), [usage.byModel]);
  const rows = useMemo(
    () => filterModelRows(usage.byModel, modelFilter, providerFilter),
    [modelFilter, providerFilter, usage.byModel]
  );
  const kpis = useMemo(() => buildKpis(usage.totals, timeline), [timeline, usage.totals]);
  const activeWindow = useMemo(() => {
    if (timeline.length === 0) return DASH;
    const first = formatDateTimeValue(timeline[0].hour, i18n.language) || DASH;
    const last = formatDateTimeValue(timeline[timeline.length - 1].hour, i18n.language) || DASH;
    return first === last ? first : `${first} → ${last}`;
  }, [i18n.language, timeline]);

  return (
    <div className={styles.page}>
      <header className={styles.pageHeader}>
        <div>
          <h1>{t('usage.hero_title')}</h1>
          <p>{t('usage.hero_meta', { window: activeWindow })}</p>
        </div>
        <div className={styles.headerActions}>
          <span className={`${styles.statusPill} ${usage.enabled ? styles.statusOn : ''}`}>
            <i /> {usage.enabled ? t('usage.status_collecting') : t('usage.status_idle')}
          </span>
          <span className={styles.recordCount}>{t('usage.records', { count: usage.byModel.length })}</span>
          <button type="button" className={styles.iconButton} onClick={() => void refresh()} disabled={!connected || loading} aria-label={t('config_management.reload')}>
            <IconRefreshCw size={14} className={loading ? styles.spinning : undefined} />
          </button>
        </div>
      </header>

      <div className={styles.tabBar} role="tablist">
        {(['overview', 'models'] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            className={tab === value ? styles.tabActive : styles.tab}
            onClick={() => setTab(value)}
          >
            {t(value === 'overview' ? 'usage.tab_overview' : 'usage.tab_models')}
          </button>
        ))}
      </div>

      <div className={styles.filters}>
        <label>{t('usage.filter_range')}
          <select value={range} onChange={(event) => setRange(event.target.value as UsageRange)}>
            <option value="24h">{t('usage.range_24h')}</option>
            <option value="7d">{t('usage.range_7d')}</option>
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

      {error && <p className={styles.errorNote} role="alert">{t('usage.error_note')}</p>}
      {connected && !usage.enabled && !loading && <p className={styles.empty}>{t('usage.disabled_note')}</p>}
      {connectionStatus !== 'connected' && <p className={styles.empty}>{t('common.disconnected')}</p>}

      <section className={styles.kpiStrip}>
        {kpis.map((kpi) => (
          <div key={kpi.key} className={styles.kpi}>
            <span>{t(kpi.labelKey)}</span>
            <strong className={styles[kpi.tone]}>{kpi.value}</strong>
          </div>
        ))}
      </section>

      {tab === 'overview' ? (
        <div className={styles.dashboardGrid}>
          <TokenTrend timeline={timeline} language={i18n.language} />
          <TokenBreakdown totals={usage.totals} cacheHit={cacheHitRate(usage.totals)} />
        </div>
      ) : (
        <ModelTable rows={rows} />
      )}
    </div>
  );
}
