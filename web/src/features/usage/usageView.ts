// Pure helpers for the usage dashboard. Kept free of React so the filtering,
// KPI and chart inputs can be unit-tested without rendering the page.

import type {
  UsageHistoryTimePoint,
  UsageHistoryTotals,
  UsageHistoryModelRow,
} from '@/services/api/usage';

export type UsageRange = '24h' | '7d' | 'all';
export type UsageTab = 'overview' | 'models';

export type UsageKpi = {
  key: string;
  labelKey: string;
  value: string;
  tone: 'default' | 'success' | 'warning' | 'accent' | 'muted';
};

export type TokenSegment = {
  key: string;
  labelKey: string;
  value: number;
  share: number;
};

export function filterTimelineByRange(
  timeline: readonly UsageHistoryTimePoint[],
  range: UsageRange,
  now: number = Date.now()
): UsageHistoryTimePoint[] {
  if (range === 'all' || timeline.length === 0) return [...timeline];
  const windowMs = range === '24h' ? 24 * 60 * 60 * 1000 : 7 * 24 * 60 * 60 * 1000;
  const cutoff = Math.floor(now / 3_600_000) * 3_600_000 - windowMs;
  return timeline.filter((point) => point.hour >= cutoff / 1000);
}

export function filterModelRows(
  rows: readonly UsageHistoryModelRow[],
  model: string,
  provider: string
): UsageHistoryModelRow[] {
  const needleModel = model.trim().toLowerCase();
  const needleProvider = provider.trim().toLowerCase();
  return rows.filter(
    (row) =>
      (!needleModel || row.model.toLowerCase().includes(needleModel)) &&
      (!needleProvider || row.provider.toLowerCase().includes(needleProvider))
  );
}

export function uniqueFilterValues(rows: readonly UsageHistoryModelRow[]): {
  models: string[];
  providers: string[];
} {
  return {
    models: [...new Set(rows.map((row) => row.model))].sort((a, b) => a.localeCompare(b)),
    providers: [...new Set(rows.map((row) => row.provider))].sort((a, b) => a.localeCompare(b)),
  };
}

const compact = (value: number): string => {
  if (!Number.isFinite(value)) return '0';
  if (value < 100_000) return Math.round(value).toLocaleString();
  if (value < 1_000_000) return `${(value / 1000).toFixed(1)}K`;
  if (value < 1_000_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  return `${(value / 1_000_000_000).toFixed(2)}B`;
};

export function requestRate(timeline: readonly UsageHistoryTimePoint[]): number {
  if (timeline.length === 0) return 0;
  const first = timeline[0].hour;
  const last = timeline[timeline.length - 1].hour;
  const hours = Math.max(1, Math.floor((last - first) / 3600) + 1);
  const requests = timeline.reduce((sum, point) => sum + point.requests, 0);
  return requests / hours;
}

// input_tokens already includes cached tokens in the usage store, so the
// cache hit rate is cached / input - not cached / (input + cached).
export function cacheHitRate(totals: UsageHistoryTotals): number | null {
  if (totals.inputTokens <= 0) return null;
  return (totals.cachedTokens / totals.inputTokens) * 100;
}

// Long ranges can contain hundreds of hourly points. Rendering every bar
// overflows the chart card, so fold neighbouring hours into fixed buckets.
export function downsampleTimeline(
  timeline: readonly UsageHistoryTimePoint[],
  maxBars = 96
): UsageHistoryTimePoint[] {
  if (timeline.length <= maxBars) return [...timeline];
  const groupSize = Math.ceil(timeline.length / maxBars);
  const result: UsageHistoryTimePoint[] = [];
  for (let index = 0; index < timeline.length; index += groupSize) {
    const group = timeline.slice(index, index + groupSize);
    result.push({
      hour: group[0].hour,
      requests: group.reduce((sum, point) => sum + point.requests, 0),
      failed: group.reduce((sum, point) => sum + point.failed, 0),
      inputTokens: group.reduce((sum, point) => sum + point.inputTokens, 0),
      outputTokens: group.reduce((sum, point) => sum + point.outputTokens, 0),
      totalTokens: group.reduce((sum, point) => sum + point.totalTokens, 0),
      costUsd: group.reduce((sum, point) => sum + point.costUsd, 0),
    });
  }
  return result;
}

export function buildKpis(
  totals: UsageHistoryTotals,
  timeline: readonly UsageHistoryTimePoint[]
): UsageKpi[] {
  const success = totals.requests > 0 ? ((totals.requests - totals.failed) / totals.requests) * 100 : null;
  const cache = cacheHitRate(totals);
  return [
    { key: 'requests', labelKey: 'usage.kpi_requests', value: compact(totals.requests), tone: 'default' },
    { key: 'rate', labelKey: 'usage.kpi_rate', value: requestRate(timeline).toFixed(2), tone: 'accent' },
    { key: 'tokens', labelKey: 'usage.kpi_tokens', value: compact(totals.totalTokens), tone: 'accent' },
    {
      key: 'success',
      labelKey: 'usage.kpi_success',
      value: success === null ? '—' : `${success.toFixed(1)}%`,
      tone: 'success',
    },
    {
      key: 'cache',
      labelKey: 'usage.kpi_cache',
      value: cache === null ? '—' : `${cache.toFixed(1)}%`,
      tone: 'warning',
    },
    {
      key: 'cost',
      labelKey: 'usage.kpi_cost',
      value: totals.costUsd > 0 ? `$${totals.costUsd.toFixed(2)}` : '$0.00',
      tone: 'default',
    },
  ];
}

export function buildTokenSegments(totals: UsageHistoryTotals): TokenSegment[] {
  const cached = Math.max(0, totals.cachedTokens);
  const uncached = Math.max(0, totals.inputTokens - cached);
  const output = Math.max(0, totals.outputTokens);
  const sum = cached + uncached + output;
  const share = (value: number) => (sum > 0 ? (value / sum) * 100 : 0);
  return [
    { key: 'uncached', labelKey: 'usage.segment_uncached', value: uncached, share: share(uncached) },
    { key: 'cached', labelKey: 'usage.segment_cached', value: cached, share: share(cached) },
    { key: 'output', labelKey: 'usage.segment_output', value: output, share: share(output) },
  ];
}

const SCALE_STEPS = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 7.5, 10] as const;

export function trendScale(timeline: readonly UsageHistoryTimePoint[]): number {
  const max = timeline.reduce((highest, point) => Math.max(highest, point.inputTokens + point.outputTokens), 0);
  if (max <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(max));
  const normalized = max / magnitude;
  const step = SCALE_STEPS.find((candidate) => candidate >= normalized) ?? 10;
  return step * magnitude;
}
