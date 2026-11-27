// KPI strip, evidence notice and CompactStatGrid for the rebuilt Usage
// Overview (Omniroute §4.0/§4.2/§4.3). The strip is the six Omniroute
// cards; the retained XinuGate Success Rate lives in the Performance
// section of the stat grid (it is not an Omniroute KPI). Fallback Rate is
// deliberately absent — see analyticsView.ts.

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { buildAnalyticsKpis, buildCompactStats, formatCostPrecise } from './analyticsView';
import { formatCost, formatTokenCount } from './usageView';
import type { UsageAnalytics } from '@/services/api/usage';
import styles from './usage.module.scss';

export function EvidenceNotice({ data }: { data: UsageAnalytics }) {
  const { t } = useTranslation();
  const { estimated, unknownEvidence } = data.summary;
  if (!estimated && !unknownEvidence) return null;
  return (
    <p className={styles.evidenceNote} role="note">
      {estimated ? t('usage.analytics_evidence_estimated') : null}
      {estimated && unknownEvidence ? ' ' : null}
      {unknownEvidence ? t('usage.analytics_evidence_unknown') : null}
    </p>
  );
}

export function AnalyticsKpiStrip({ data, exact }: { data: UsageAnalytics; exact: boolean }) {
  const { t } = useTranslation();
  const kpis = useMemo(
    () => buildAnalyticsKpis(data.summary, (value) => formatTokenCount(value, exact), formatCost),
    [data.summary, exact]
  );
  return (
    <section className={styles.kpiStrip}>
      {kpis.map((kpi) => (
        <div key={kpi.key} className={styles.kpi}>
          <span>{t(kpi.labelKey)}</span>
          <strong className={styles[kpi.tone]} title={kpi.empty ? undefined : kpi.title}>
            {kpi.empty
              ? t('usage.analytics_kpi_no_data')
              : `${kpi.value}${kpi.partial ? ` ${t('usage.analytics_kpi_partial')}` : ''}`}
          </strong>
          {kpi.sub !== undefined && (
            <span>{t('usage.analytics_kpi_requests', { count: Number(kpi.sub) })}</span>
          )}
        </div>
      ))}
    </section>
  );
}

export function CompactStatGrid({ data, exact }: { data: UsageAnalytics; exact: boolean }) {
  const { t } = useTranslation();
  const stats = useMemo(() => buildCompactStats(data), [data]);
  const fmt = (value: number) => formatTokenCount(value, exact);

  const infra: { labelKey: string; value: string; title?: string }[] = [
    { labelKey: 'usage.analytics_stat_accounts', value: stats.accounts.toLocaleString() },
    { labelKey: 'usage.analytics_stat_providers', value: stats.providers.toLocaleString() },
    { labelKey: 'usage.analytics_stat_api_keys', value: stats.apiKeys.toLocaleString() },
    { labelKey: 'usage.analytics_stat_models', value: stats.models.toLocaleString() },
  ];
  const perf: { labelKey: string; value: string; title?: string }[] = [
    {
      labelKey: 'usage.analytics_stat_avg_tokens',
      value: fmt(stats.avgTokensPerReq),
      title: stats.avgTokensPerReq.toLocaleString(),
    },
    {
      labelKey: 'usage.analytics_stat_cost_per_req',
      value: formatCost(stats.costPerReq),
      title: formatCostPrecise(stats.costPerReq),
    },
    { labelKey: 'usage.analytics_stat_io_ratio', value: stats.ioRatio },
    { labelKey: 'usage.analytics_stat_fast_requests', value: stats.fastRequests.toLocaleString() },
    {
      labelKey: 'usage.analytics_stat_success_rate',
      value: stats.successRate === null ? '—' : `${stats.successRate.toFixed(1)}%`,
    },
  ];
  const highlights: { labelKey: string; value: string; wide?: boolean }[] = [
    { labelKey: 'usage.analytics_stat_top_model', value: stats.topModel, wide: true },
    { labelKey: 'usage.analytics_stat_top_provider', value: stats.topProvider, wide: true },
    { labelKey: 'usage.analytics_stat_busiest_day', value: stats.busiestDay },
    { labelKey: 'usage.analytics_stat_diversity', value: `${stats.diversityPct.toFixed(1)}%` },
  ];

  return (
    <section className={styles.card}>
      <div className={styles.statGrid}>
        <div className={styles.statSection}>
          <h3>{t('usage.analytics_stat_infrastructure')}</h3>
          {infra.map((item) => (
            <div key={item.labelKey} className={styles.statItem}>
              <span>{t(item.labelKey)}</span>
              <strong title={item.title}>{item.value}</strong>
            </div>
          ))}
        </div>
        <div className={styles.statSection}>
          <h3>{t('usage.analytics_stat_performance')}</h3>
          {perf.map((item) => (
            <div key={item.labelKey} className={styles.statItem}>
              <span>{t(item.labelKey)}</span>
              <strong title={item.title}>{item.value}</strong>
            </div>
          ))}
        </div>
        <div className={styles.statSection}>
          <h3>{t('usage.analytics_stat_highlights')}</h3>
          {highlights.map((item) => (
            <div
              key={item.labelKey}
              className={`${styles.statItem} ${item.wide ? styles.statItemWide : ''}`}
            >
              <span>{t(item.labelKey)}</span>
              <strong title={item.value}>{item.value}</strong>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
