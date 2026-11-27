// Pure helpers for the usage dashboard. Kept free of React so the filtering,
// KPI, chart and breakdown logic can be unit-tested without rendering the page.

import { axisMax } from '@/features/dashboard/utils';
import type {
  UsageHistory,
  UsageHistoryModelRow,
  UsageHistoryTimePoint,
  UsageHistoryTotals,
  UsageStreamEvent,
} from '@/services/api/usage';

export type UsageRange = '24h' | '7d' | '30d' | 'all';
export type UsageTab = 'overview' | 'breakdown';

export type UsageKpi = {
  key: string;
  labelKey: string;
  value: string;
  tone: 'default' | 'success' | 'warning' | 'accent' | 'muted' | 'output';
};

export type TokenSegment = {
  key: string;
  labelKey: string;
  value: number;
  share: number;
};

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

export const compact = (value: number): string => {
  if (!Number.isFinite(value)) return '0';
  if (value < 100_000) return Math.round(value).toLocaleString();
  if (value < 1_000_000) return `${(value / 1000).toFixed(1)}K`;
  if (value < 1_000_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  return `${(value / 1_000_000_000).toFixed(2)}B`;
};

export const formatTokens = (value: number): string => compact(value);

// Token numbers in two display modes, switched by the Compact/Exact toggle
// on the Usage page (Omniroute's `fmtCompact` / `fmtFull`). Exact is the
// full number with thousands separators; compact is the existing short
// form (1.2K / 3.45M). Costs are not affected: they always use formatCost.
export const formatTokenCount = (value: number, exact: boolean): string =>
  exact ? (Number.isFinite(value) ? Math.round(value).toLocaleString() : '0') : compact(value);

export const formatCost = (value: number): string => {
  if (!Number.isFinite(value) || value <= 0) return '$0.00';
  if (value < 0.01) return '<$0.01';
  if (value < 1000) return `$${value.toFixed(2)}`;
  return `$${compact(value)}`;
};

// input_tokens already includes cached tokens in the usage store, so the
// cache hit rate is cached / input - not cached / (input + cached).
export function cacheHitRate(totals: UsageHistoryTotals): number | null {
  if (totals.inputTokens <= 0) return null;
  return (totals.cachedTokens / totals.inputTokens) * 100;
}

// Six KPI cards mirroring 9router's Overview: requests, success rate, input,
// cached and output tokens, estimated cost. No request-rate card (9router has
// none) and no merged "total tokens" card.
export function buildKpis(totals: UsageHistoryTotals): UsageKpi[] {
  const success =
    totals.requests > 0 ? ((totals.requests - totals.failed) / totals.requests) * 100 : null;
  return [
    {
      key: 'requests',
      labelKey: 'usage.kpi_requests',
      value: compact(totals.requests),
      tone: 'default',
    },
    {
      key: 'success',
      labelKey: 'usage.kpi_success',
      value: success === null ? '—' : `${success.toFixed(1)}%`,
      tone: 'success',
    },
    {
      key: 'input',
      labelKey: 'usage.kpi_input',
      value: compact(totals.inputTokens),
      tone: 'accent',
    },
    {
      key: 'cached',
      labelKey: 'usage.kpi_cached',
      value: compact(totals.cachedTokens),
      tone: 'warning',
    },
    {
      key: 'output',
      labelKey: 'usage.kpi_output',
      value: compact(totals.outputTokens),
      tone: 'output',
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
    {
      key: 'uncached',
      labelKey: 'usage.segment_uncached',
      value: uncached,
      share: share(uncached),
    },
    { key: 'cached', labelKey: 'usage.segment_cached', value: cached, share: share(cached) },
    { key: 'output', labelKey: 'usage.segment_output', value: output, share: share(output) },
  ];
}

// ---------------------------------------------------------------------------
// Trend chart (stacked area, SVG, no chart library — same approach as
// 9router's UsageChart). Timeline points arrive from the server already
// bucketed for the selected period (hourly for 24h, one UTC day otherwise),
// so the chart never holds more than the retention horizon (~90 points).
// ---------------------------------------------------------------------------

export type ChartMode = 'tokens' | 'costs';

export interface ChartFamily {
  family: string;
  color: string;
  total: number;
}

export interface ChartStackPoint {
  hour: number;
  label: string;
  total: number;
  tokens: number;
  cost: number;
  values: number[];
  cumulative: number[];
}

export const CHART_FAMILY_COLORS = [
  '#6366f1',
  '#f59e0b',
  '#10b981',
  '#ef4444',
  '#8b5cf6',
  '#06b6d4',
  '#f43f5e',
  '#84cc16',
];
export const CHART_OTHER_COLOR = '#64748b';
export const CHART_MAX_SERIES = 6;

// Bucket labels are UTC: hourly buckets are "HH:00", daily buckets are
// "Jan 2", matching the server-side UTC bucket boundaries.
export function chartPointLabel(hour: number, granularity: 'hourly' | 'daily'): string {
  const date = new Date(hour * 1000);
  if (granularity === 'hourly') return `${String(date.getUTCHours()).padStart(2, '0')}:00`;
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

// Rank families by period total, keep the top six and fold the tail into
// "other" so the legend stays bounded (mirrors 9router's UsageChart).
export function rankChartFamilies(
  points: readonly UsageHistoryTimePoint[],
  mode: ChartMode
): ChartFamily[] {
  const totals = new Map<string, number>();
  for (const point of points) {
    for (const family of point.families ?? []) {
      const value = mode === 'tokens' ? family.tokens : family.costUsd;
      if (value > 0) totals.set(family.family, (totals.get(family.family) ?? 0) + value);
    }
  }
  const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1]);
  const kept = ranked.slice(0, CHART_MAX_SERIES);
  const tail = ranked.slice(CHART_MAX_SERIES);
  const series: ChartFamily[] = kept.map(([family, total], index) => ({
    family,
    total,
    color: CHART_FAMILY_COLORS[index % CHART_FAMILY_COLORS.length],
  }));
  if (tail.length > 0) {
    series.push({
      family: 'other',
      total: tail.reduce((sum, [, total]) => sum + total, 0),
      color: CHART_OTHER_COLOR,
    });
  }
  return series;
}

export function stackChartBuckets(
  points: readonly UsageHistoryTimePoint[],
  series: readonly ChartFamily[],
  mode: ChartMode,
  granularity: 'hourly' | 'daily'
): ChartStackPoint[] {
  const kept = series.filter((entry) => entry.family !== 'other').map((entry) => entry.family);
  return points.map((point) => {
    const values = series.map((entry) => {
      if (entry.family === 'other') {
        return (point.families ?? [])
          .filter((family) => !kept.includes(family.family))
          .reduce((sum, family) => sum + (mode === 'tokens' ? family.tokens : family.costUsd), 0);
      }
      const found = (point.families ?? []).find((family) => family.family === entry.family);
      return found ? (mode === 'tokens' ? found.tokens : found.costUsd) : 0;
    });
    const cumulative: number[] = [];
    let acc = 0;
    for (const value of values) {
      acc += value;
      cumulative.push(acc);
    }
    return {
      hour: point.hour,
      label: chartPointLabel(point.hour, granularity),
      total: acc,
      tokens: (point.families ?? []).reduce((sum, family) => sum + family.tokens, 0),
      cost: (point.families ?? []).reduce((sum, family) => sum + family.costUsd, 0),
      values,
      cumulative,
    };
  });
}

// One area path per series, bounded by its own cumulative band, so the areas
// stack without overlapping (mirrors 9router's areaPath). `maxValue` pins the
// Y scale (the chart's axis max) so the areas line up with the gridlines;
// without it the scale is the largest stacked total, as before.
export function chartAreaPath(
  stack: readonly ChartStackPoint[],
  band: number,
  width: number,
  height: number,
  maxValue?: number
): string {
  if (stack.length === 0) return '';
  const maxTotal = Math.max(1, maxValue ?? Math.max(...stack.map((point) => point.total)));
  const round = (value: number) => Math.round(value * 100) / 100;
  const xAt = (index: number) =>
    stack.length > 1 ? (index * width) / (stack.length - 1) : width / 2;
  const yAt = (value: number) => height - (value / maxTotal) * height;
  const top = stack
    .map((point, index) => `${round(xAt(index))},${round(yAt(point.cumulative[band] ?? 0))}`)
    .join(' L ');
  const bottom = stack
    .map((_, index) => {
      const reverse = stack.length - 1 - index;
      const lower = band === 0 ? 0 : (stack[reverse].cumulative[band - 1] ?? 0);
      return `${round(xAt(reverse))},${round(yAt(lower))}`;
    })
    .join(' L ');
  return `M ${top} L ${bottom} Z`;
}

// Resolves which families to draw for a chart mode. In Costs mode with no
// priced families (all live models are free) the cost-ranked series is empty,
// so fall back to the token-ranked series: the chart then draws a flat zero
// line instead of the empty state, and `allFree` tells the caller to explain
// why the line is flat.
export function resolveChartSeries(
  points: readonly UsageHistoryTimePoint[],
  mode: ChartMode
): { series: ChartFamily[]; hasTokens: boolean; allFree: boolean } {
  const hasTokens = points.some((point) =>
    (point.families ?? []).some((family) => family.tokens > 0)
  );
  const hasCost = points.some((point) =>
    (point.families ?? []).some((family) => family.costUsd > 0)
  );
  const ranked = rankChartFamilies(points, mode);
  const series =
    mode === 'costs' && ranked.length === 0 ? rankChartFamilies(points, 'tokens') : ranked;
  return { series, hasTokens, allFree: mode === 'costs' && hasTokens && !hasCost };
}

// Y-axis ticks mirroring the Dashboard's ThroughputChart: five ticks from 0
// to a nice-ceiling max (axisMax), so the gridlines and labels always line
// up with the area scale.
export function chartYTicks(
  maxTotal: number,
  intervals = 4
): { yMax: number; ticks: { ratio: number; value: number }[] } {
  const yMax = axisMax(maxTotal, intervals);
  const ticks = Array.from({ length: intervals + 1 }, (_, index) => {
    const ratio = 1 - index / intervals;
    return { ratio, value: Math.round(yMax * ratio) };
  });
  return { yMax, ticks };
}

// Up to five evenly spaced X-tick indices (first and last always included),
// so long periods stay readable without crowding the axis.
export function pickChartXTicks(count: number, maxTicks = 5): number[] {
  if (count <= 0) return [];
  if (count <= maxTicks) return Array.from({ length: count }, (_, index) => index);
  const positions = Array.from({ length: maxTicks }, (_, index) =>
    Math.round((index * (count - 1)) / (maxTicks - 1))
  );
  return [...new Set(positions)];
}

// Whether a timeline bucket is the one still in progress (the current hour
// for hourly buckets, today for daily buckets). The last bucket is almost
// always partial; its values keep growing until the bucket closes.
export function isCurrentBucket(
  hour: number,
  granularity: 'hourly' | 'daily',
  nowSeconds: number = Math.floor(Date.now() / 1000)
): boolean {
  if (granularity === 'hourly') return hour === Math.floor(nowSeconds / 3600) * 3600;
  return hour === Math.floor(nowSeconds / 86400) * 86400;
}

export const BREAKDOWN_PAGE_SIZE = 15;

// One page of breakdown rows. `start`/`end` are 1-based row numbers for the
// "Showing X–Y of Z rows" label (0 when there are no rows at all).
export function paginateRows<T>(
  rows: readonly T[],
  page: number,
  pageSize: number = BREAKDOWN_PAGE_SIZE
): { pageRows: T[]; pageCount: number; safePage: number; start: number; end: number } {
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const safePage = Math.min(Math.max(1, page), pageCount);
  const startIndex = (safePage - 1) * pageSize;
  const endIndex = Math.min(rows.length, startIndex + pageSize);
  return {
    pageRows: rows.slice(startIndex, endIndex),
    pageCount,
    safePage,
    start: rows.length === 0 ? 0 : startIndex + 1,
    end: endIndex,
  };
}

// ---------------------------------------------------------------------------
// Breakdown table (by model / by provider) with sorting, search and export.
// ---------------------------------------------------------------------------

export interface BreakdownRow {
  name: string;
  provider: string;
  requests: number;
  failed: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  costUsd: number;
  modelCount: number;
}

export function toBreakdownRows(rows: readonly UsageHistoryModelRow[]): BreakdownRow[] {
  return rows.map((row) => ({
    name: row.model,
    provider: row.provider,
    requests: row.requests,
    failed: row.failed,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    cachedTokens: row.cachedTokens,
    totalTokens: row.totalTokens,
    costUsd: row.costUsd,
    modelCount: 1,
  }));
}

export function groupRowsByProvider(rows: readonly UsageHistoryModelRow[]): BreakdownRow[] {
  const byProvider = new Map<string, BreakdownRow>();
  for (const row of rows) {
    let agg = byProvider.get(row.provider);
    if (!agg) {
      agg = {
        name: row.provider,
        provider: row.provider,
        requests: 0,
        failed: 0,
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        totalTokens: 0,
        costUsd: 0,
        modelCount: 0,
      };
      byProvider.set(row.provider, agg);
    }
    agg.requests += row.requests;
    agg.failed += row.failed;
    agg.inputTokens += row.inputTokens;
    agg.outputTokens += row.outputTokens;
    agg.cachedTokens += row.cachedTokens;
    agg.totalTokens += row.totalTokens;
    agg.costUsd += row.costUsd;
    agg.modelCount += 1;
  }
  return [...byProvider.values()];
}

export type BreakdownSortKey =
  'name' | 'requests' | 'inputTokens' | 'outputTokens' | 'totalTokens' | 'costUsd';
export type BreakdownSort = { key: BreakdownSortKey; dir: 'asc' | 'desc' };

export function sortBreakdownRows(
  rows: readonly BreakdownRow[],
  sort: BreakdownSort
): BreakdownRow[] {
  const sorted = [...rows];
  sorted.sort((a, b) => {
    const left = a[sort.key];
    const right = b[sort.key];
    if (typeof left === 'string' && typeof right === 'string') {
      return sort.dir === 'asc' ? left.localeCompare(right) : right.localeCompare(left);
    }
    const diff = (left as number) - (right as number);
    return sort.dir === 'asc' ? diff : -diff;
  });
  return sorted;
}

export function filterBreakdownRows(rows: readonly BreakdownRow[], query: string): BreakdownRow[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...rows];
  return rows.filter(
    (row) => row.name.toLowerCase().includes(needle) || row.provider.toLowerCase().includes(needle)
  );
}

const csvCell = (value: string | number): string => {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export function breakdownToCsv(rows: readonly BreakdownRow[], view: 'model' | 'provider'): string {
  const header =
    view === 'model'
      ? [
          'Model',
          'Provider',
          'Requests',
          'Failed',
          'Input',
          'Output',
          'Cached',
          'Total',
          'Cost USD',
        ]
      : [
          'Provider',
          'Models',
          'Requests',
          'Failed',
          'Input',
          'Output',
          'Cached',
          'Total',
          'Cost USD',
        ];
  const lines = [header.map(csvCell).join(',')];
  for (const row of rows) {
    const cells =
      view === 'model'
        ? [
            row.name,
            row.provider,
            row.requests,
            row.failed,
            row.inputTokens,
            row.outputTokens,
            row.cachedTokens,
            row.totalTokens,
            row.costUsd,
          ]
        : [
            row.name,
            row.modelCount,
            row.requests,
            row.failed,
            row.inputTokens,
            row.outputTokens,
            row.cachedTokens,
            row.totalTokens,
            row.costUsd,
          ];
    lines.push(cells.map(csvCell).join(','));
  }
  return `${lines.join('\n')}\n`;
}

export function breakdownToJson(rows: readonly BreakdownRow[]): string {
  return `${JSON.stringify(rows, null, 2)}\n`;
}

// ---------------------------------------------------------------------------
// Live stream merge (SSE deltas from GET /usage-stream).
// ---------------------------------------------------------------------------

// Canonical provider id, mirroring the backend CanonicalProviderID and the
// dashboard's canonicalProviderId (dailyTraffic.ts): lowercase, one
// "openai-compatible-" prefix stripped. The poll rows keep the raw provider
// ("openai-compatible-nous") while stream events carry the canonical id
// ("nous"), so merges must compare canonical forms on both sides.
const OPENAI_COMPAT_PREFIX = 'openai-compatible-';

export function canonicalProviderId(id: string): string {
  const lower = id.trim().toLowerCase();
  return lower.startsWith(OPENAI_COMPAT_PREFIX) ? lower.slice(OPENAI_COMPAT_PREFIX.length) : lower;
}

// Validates one parsed SSE "data:" payload. Returns null for anything that
// is not a well-formed usage event (including snapshot frames, which the
// hook handles separately).
export function parseUsageStreamEvent(raw: unknown): UsageStreamEvent | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const value = raw as Record<string, unknown>;
  if (value.type !== 'event') return null;
  const num = (field: string): number | null => {
    const fieldValue = value[field];
    return typeof fieldValue === 'number' && Number.isFinite(fieldValue) ? fieldValue : null;
  };
  const seq = num('seq');
  const timestamp = num('timestamp');
  const requests = num('requests');
  const failed = num('failed');
  const inputTokens = num('input_tokens');
  const outputTokens = num('output_tokens');
  const cachedTokens = num('cached_tokens');
  const totalTokens = num('total_tokens');
  const costUsd = num('cost_usd');
  const provider = typeof value.provider === 'string' ? value.provider : '';
  const model = typeof value.model === 'string' ? value.model : '';
  const family = typeof value.family === 'string' && value.family !== '' ? value.family : 'other';
  if (
    seq === null ||
    timestamp === null ||
    requests === null ||
    failed === null ||
    inputTokens === null ||
    outputTokens === null ||
    cachedTokens === null ||
    totalTokens === null ||
    costUsd === null ||
    provider === '' ||
    model === ''
  ) {
    return null;
  }
  return {
    type: 'event',
    seq,
    timestamp,
    provider,
    model,
    family,
    requests,
    failed,
    inputTokens,
    outputTokens,
    cachedTokens,
    totalTokens,
    costUsd,
  };
}

function bucketHourFor(timestamp: number, granularity: 'hourly' | 'daily'): number {
  if (granularity === 'hourly') return Math.floor(timestamp / 3600) * 3600;
  return Math.floor(timestamp / 86400) * 86400;
}

function makeTimelinePoint(bucketHour: number, event: UsageStreamEvent): UsageHistoryTimePoint {
  return {
    hour: bucketHour,
    requests: event.requests,
    failed: event.failed,
    totalTokens: event.totalTokens,
    inputTokens: event.inputTokens,
    outputTokens: event.outputTokens,
    costUsd: event.costUsd,
    families:
      event.totalTokens > 0
        ? [{ family: event.family, tokens: event.totalTokens, costUsd: event.costUsd }]
        : [],
  };
}

function addFamilyToPoint(
  point: UsageHistoryTimePoint,
  family: string,
  tokens: number,
  cost: number
): UsageHistoryTimePoint {
  const families = [...(point.families ?? [])];
  const index = families.findIndex((entry) => entry.family === family);
  if (index >= 0) {
    families[index] = {
      ...families[index],
      tokens: families[index].tokens + tokens,
      costUsd: families[index].costUsd + cost,
    };
  } else if (tokens > 0) {
    families.push({ family, tokens, costUsd: cost });
  }
  return { ...point, families };
}

// Applies one live stream event to a UsageHistory snapshot, returning a new
// object. Totals and the by-model row always move; the timeline point moves
// only when the event belongs to the current (last) bucket or opens a newer
// one — a late event for an older bucket still counts in the totals, it just
// does not rewrite chart history.
export function applyUsageDelta(usage: UsageHistory, event: UsageStreamEvent): UsageHistory {
  const totals: UsageHistoryTotals = {
    requests: usage.totals.requests + event.requests,
    failed: usage.totals.failed + event.failed,
    inputTokens: usage.totals.inputTokens + event.inputTokens,
    outputTokens: usage.totals.outputTokens + event.outputTokens,
    cachedTokens: usage.totals.cachedTokens + event.cachedTokens,
    totalTokens: usage.totals.totalTokens + event.totalTokens,
    costUsd: usage.totals.costUsd + event.costUsd,
  };

  const byModel = usage.byModel.map((row) => ({ ...row }));
  const rowIndex = byModel.findIndex(
    (row) => canonicalProviderId(row.provider) === event.provider && row.model === event.model
  );
  if (rowIndex >= 0) {
    const row = byModel[rowIndex];
    byModel[rowIndex] = {
      ...row,
      requests: row.requests + event.requests,
      failed: row.failed + event.failed,
      inputTokens: row.inputTokens + event.inputTokens,
      outputTokens: row.outputTokens + event.outputTokens,
      cachedTokens: row.cachedTokens + event.cachedTokens,
      totalTokens: row.totalTokens + event.totalTokens,
      costUsd: row.costUsd + event.costUsd,
    };
  } else {
    byModel.push({
      provider: event.provider,
      model: event.model,
      requests: event.requests,
      failed: event.failed,
      inputTokens: event.inputTokens,
      outputTokens: event.outputTokens,
      cachedTokens: event.cachedTokens,
      totalTokens: event.totalTokens,
      costUsd: event.costUsd,
    });
  }

  const bucketHour = bucketHourFor(event.timestamp, usage.granularity);
  let timeline = usage.timeline.map((point) => ({
    ...point,
    families: [...(point.families ?? [])],
  }));
  const last = timeline[timeline.length - 1];
  if (!last) {
    timeline = [makeTimelinePoint(bucketHour, event)];
  } else if (last.hour === bucketHour) {
    timeline[timeline.length - 1] = addFamilyToPoint(
      {
        ...last,
        requests: last.requests + event.requests,
        failed: last.failed + event.failed,
        totalTokens: last.totalTokens + event.totalTokens,
        inputTokens: last.inputTokens + event.inputTokens,
        outputTokens: last.outputTokens + event.outputTokens,
        costUsd: last.costUsd + event.costUsd,
      },
      event.family,
      event.totalTokens,
      event.costUsd
    );
  } else if (bucketHour > last.hour) {
    timeline = [...timeline, makeTimelinePoint(bucketHour, event)];
  }

  return { ...usage, totals, byModel, timeline };
}

// Re-applies buffered stream deltas on top of a fresh poll/snapshot, in seq
// order. Only events newer than the snapshot watermark are applied — the
// rest are already inside the snapshot, so applying them again would double
// count.
export function reapplyUsageDeltas(
  usage: UsageHistory,
  events: readonly UsageStreamEvent[],
  watermarkSeq: number
): UsageHistory {
  const pending = [...events]
    .filter((event) => event.seq > watermarkSeq)
    .sort((a, b) => a.seq - b.seq);
  let next = usage;
  for (const event of pending) {
    next = applyUsageDelta(next, event);
  }
  return next;
}
