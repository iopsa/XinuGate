// Pure helpers for the rebuilt Usage Overview (Omniroute-style layout over
// GET /v0/management/usage-analytics). Kept free of React so the KPI,
// heatmap, chart-series and live-delta logic can be unit-tested without
// rendering the page.
//
// Conventions decided here (not measurements — see the Tahap 3 report):
// - Model Usage Over Time shows the TOP 8 models by period tokens and folds
//   the tail into "other". With 41 models all-time a full per-model chart
//   is unreadable; 8 keeps the legend bounded, mirroring the old family
//   chart's top-6 + "other" pattern (raised to 8 because model short names
//   are compact). Donuts slice the same way (top 8 + "other").
// - Fallback Rate is deliberately NOT computed anywhere in this file:
//   XinuGate has no call_logs per upstream attempt, so the number cannot
//   be honest. The CompactStatGrid simply has no fallback item.
// - Service tier is always "standard" (server convention); fast/flex are 0.

import { canonicalProviderId, CHART_FAMILY_COLORS, CHART_OTHER_COLOR } from './usageView';
import type {
  UsageAnalytics,
  UsageAnalyticsApiKeyRow,
  UsageAnalyticsSummary,
  UsageStreamEvent,
} from '@/services/api/usage';

export type AnalyticsRange = '1d' | '7d' | '30d' | '90d' | 'ytd' | 'all' | 'custom';

export const ANALYTICS_RANGES: AnalyticsRange[] = ['1d', '7d', '30d', '90d', 'ytd', 'all'];

export const TOKEN_DISPLAY_MODE_KEY = 'xinugate:analytics-token-display-mode';

// The legacy /usage-history hook only knows 24h/7d/30d/all; the retained
// family chart + Breakdown tab run on the mapped period while the Overview
// sections use the analytics range.
export const LEGACY_PERIOD_FOR_RANGE: Record<AnalyticsRange, '24h' | '7d' | '30d' | 'all'> = {
  '1d': '24h',
  '7d': '7d',
  '30d': '30d',
  '90d': 'all',
  ytd: 'all',
  all: 'all',
  custom: 'all',
};

export const MODEL_SERIES_MAX = 8;
export const DONUT_MAX_SEGMENTS = 8;

const MONTHS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const round1 = (value: number): number => Math.round(value * 10) / 10;
export const round2 = (value: number): number => Math.round(value * 100) / 100;

export function shortModelName(model: string): string {
  const index = model.lastIndexOf('/');
  return index >= 0 ? model.slice(index + 1) : model;
}

export function formatCostPrecise(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '$0.00';
  if (value < 0.01) return `$${value.toFixed(6)}`;
  return `$${value.toFixed(2)}`;
}

// ---------------------------------------------------------------------------
// Ranges and windows (mirrors resolveAnalyticsWindow server-side).
// ---------------------------------------------------------------------------

export interface AnalyticsWindow {
  startMs: number;
  endMs: number;
}

function localMidnightMs(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function resolveAnalyticsWindow(
  range: AnalyticsRange,
  custom: { startDate?: string; endDate?: string },
  nowMs: number = Date.now()
): AnalyticsWindow {
  const now = new Date(nowMs);
  const endMs = nowMs;
  if (range === 'ytd') {
    return { startMs: new Date(now.getFullYear(), 0, 1).getTime(), endMs };
  }
  if (range === 'all') {
    return { startMs: nowMs - 365 * 24 * 3600 * 1000, endMs };
  }
  if (range === 'custom') {
    const start = custom.startDate ? Date.parse(custom.startDate) : Number.NaN;
    const end = custom.endDate ? Date.parse(custom.endDate) : Number.NaN;
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
      return { startMs: start, endMs: end };
    }
    // Invalid custom dates: fall back to 30d rather than an empty page.
    return resolveAnalyticsWindow('30d', {}, nowMs);
  }
  const days = { '1d': 1, '7d': 7, '30d': 30, '90d': 90 }[range];
  const truncatedHourUtc = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    now.getUTCHours()
  );
  return { startMs: truncatedHourUtc - days * 24 * 3600 * 1000, endMs };
}

export function localDayString(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function toDatetimeLocal(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}T${hours}:${minutes}`;
}

// Converts a datetime-local input value ("2026-11-20T08:00") to RFC3339
// with the browser's local offset ("2026-11-20T08:00:00+07:00"). The
// server accepts YYYY-MM-DD or RFC3339 only; a bare datetime-local value
// is neither, so it must be converted before sending.
export function datetimeLocalToRFC3339(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!match) return '';
  const [, year, month, day, hours, minutes, seconds] = match;
  const date = new Date(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hours),
    Number(minutes),
    Number(seconds ?? 0)
  );
  if (Number.isNaN(date.getTime())) return '';
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const offset = `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
  return `${year}-${month}-${day}T${hours}:${minutes}:${String(seconds ?? '00').padStart(2, '0')}${offset}`;
}

// Converts a custom range (datetime-local strings) to the ?startDate=/
// ?endDate= query values. When both bounds are exactly browser-local
// midnight, the range is a whole-day selection (e.g. the Yesterday
// preset): send date-only values — endDate is the last included day, so
// the exclusive midnight end maps to the day before it — and let the
// backend's date-only path (end day inclusive) interpret it in
// server-local days. An RFC3339 midnight would be midnight in the
// browser's zone, which is 07:00 WIB and pulls an extra local day into
// the window. Any other range keeps RFC3339.
export function customRangeQueryDates(custom: { start: string; end: string }): {
  startDate: string;
  endDate: string;
} {
  const midnight = /^(\d{4})-(\d{2})-(\d{2})T00:00(?::00)?$/;
  const startMatch = midnight.exec(custom.start.trim());
  const endMatch = midnight.exec(custom.end.trim());
  if (startMatch && endMatch) {
    const startDate = `${startMatch[1]}-${startMatch[2]}-${startMatch[3]}`;
    const endDay = new Date(Number(endMatch[1]), Number(endMatch[2]) - 1, Number(endMatch[3]));
    endDay.setDate(endDay.getDate() - 1);
    const endDate = localDayString(endDay);
    if (endDate >= startDate) return { startDate, endDate };
    // Degenerate same-day midnights: fall through to RFC3339, which the
    // existing validation rejects instead of inventing a range.
  }
  return {
    startDate: datetimeLocalToRFC3339(custom.start),
    endDate: datetimeLocalToRFC3339(custom.end),
  };
}

export function formatCustomLabel(startRFC3339: string, endRFC3339: string): string {
  const format = (value: string): string => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    return `${MONTHS_SHORT[date.getMonth()]} ${date.getDate()}, ${hours}:${minutes}`;
  };
  return `${format(startRFC3339)} — ${format(endRFC3339)}`;
}

export interface CustomPreset {
  key: string;
  start: string;
  end: string;
}

// Quick presets for the Custom popover (local time, datetime-local strings).
// "This Week" starts on Monday.
export function customRangePresets(now: Date = new Date()): CustomPreset[] {
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterdayStart = new Date(todayStart);
  yesterdayStart.setDate(yesterdayStart.getDate() - 1);
  const monday = new Date(todayStart);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const last3d = new Date(now.getTime() - 3 * 24 * 3600 * 1000);
  const last14d = new Date(now.getTime() - 14 * 24 * 3600 * 1000);
  return [
    { key: 'today', start: toDatetimeLocal(todayStart), end: toDatetimeLocal(now) },
    { key: 'yesterday', start: toDatetimeLocal(yesterdayStart), end: toDatetimeLocal(todayStart) },
    { key: 'this_week', start: toDatetimeLocal(monday), end: toDatetimeLocal(now) },
    { key: 'this_month', start: toDatetimeLocal(monthStart), end: toDatetimeLocal(now) },
    { key: 'last_3d', start: toDatetimeLocal(last3d), end: toDatetimeLocal(now) },
    { key: 'last_14d', start: toDatetimeLocal(last14d), end: toDatetimeLocal(now) },
  ];
}

// ---------------------------------------------------------------------------
// KPI strip (6 cards, Omniroute §4.2).
// ---------------------------------------------------------------------------

export interface AnalyticsKpi {
  key: string;
  labelKey: string;
  value: string;
  title: string;
  tone: 'default' | 'accent' | 'warning' | 'output';
  sub?: string;
  partial?: boolean;
  // True when the value cannot be computed honestly (incomplete cache
  // coverage): the UI shows "No data" instead of a made-up 0.
  empty?: boolean;
}

export function buildAnalyticsKpis(
  summary: UsageAnalyticsSummary,
  formatTokens: (value: number) => string,
  formatCost: (value: number) => string
): AnalyticsKpi[] {
  // Input (uncached) is only honest when the cache coverage is complete
  // and cached <= total; otherwise Omniroute shows "No data", never a
  // made-up 0. The server always reports complete=true today (buckets
  // and log rows always populate the cached column), so this is a guard
  // for a future incomplete source, not a live branch.
  const cacheComplete =
    summary.totalCachedInputTokensComplete &&
    summary.totalCachedInputTokens <= summary.promptTokens;
  const uncached = summary.promptTokens - summary.totalCachedInputTokens;
  return [
    {
      key: 'total',
      labelKey: 'usage.analytics_kpi_total_tokens',
      value: formatTokens(summary.totalTokens),
      title: formatTokens(summary.totalTokens),
      tone: 'default',
      sub: `${summary.totalRequests}`,
    },
    {
      key: 'total_input',
      labelKey: 'usage.analytics_kpi_total_input',
      value: formatTokens(summary.promptTokens),
      title: formatTokens(summary.promptTokens),
      tone: 'accent',
    },
    {
      key: 'input',
      labelKey: 'usage.analytics_kpi_input',
      value: cacheComplete ? formatTokens(uncached) : '',
      title: cacheComplete ? formatTokens(uncached) : '',
      tone: 'default',
      empty: !cacheComplete,
    },
    {
      key: 'cached',
      labelKey: 'usage.analytics_kpi_cached',
      value: formatTokens(summary.totalCachedInputTokens),
      title: formatTokens(summary.totalCachedInputTokens),
      tone: 'warning',
      partial: !cacheComplete,
    },
    {
      key: 'output',
      labelKey: 'usage.analytics_kpi_output',
      value: formatTokens(summary.completionTokens),
      title: formatTokens(summary.completionTokens),
      tone: 'output',
    },
    {
      key: 'cost',
      labelKey: 'usage.analytics_kpi_cost',
      value: formatCost(summary.totalCost),
      title: formatCostPrecise(summary.totalCost),
      tone: 'default',
    },
  ];
}

// ---------------------------------------------------------------------------
// CompactStatGrid (Omniroute §4.3, client-side from the same payload).
// ---------------------------------------------------------------------------

export interface CompactStats {
  accounts: number;
  providers: number;
  apiKeys: number;
  models: number;
  avgTokensPerReq: number;
  costPerReq: number;
  ioRatio: string;
  fastRequests: number;
  successRate: number | null;
  topModel: string;
  topProvider: string;
  busiestDay: string;
  diversityPct: number;
}

// Normalised Shannon entropy over provider REQUEST shares, 1 decimal.
// 0 when there is at most one provider (nothing to be diverse about).
export function shannonDiversity(requestsByProvider: readonly number[]): number {
  const total = requestsByProvider.reduce((sum, value) => sum + value, 0);
  const shares = requestsByProvider.filter((value) => value > 0);
  if (total <= 0 || shares.length <= 1) return 0;
  let entropy = 0;
  for (const value of shares) {
    const p = value / total;
    entropy -= p * Math.log2(p);
  }
  return round1((entropy / Math.log2(shares.length)) * 100);
}

export function buildCompactStats(data: UsageAnalytics): CompactStats {
  const s = data.summary;
  const busiest = data.weeklyPattern.reduce(
    (best, row) => (row.avgTokens > best.avgTokens ? row : best),
    { day: '', avgTokens: 0, totalTokens: 0 }
  );
  return {
    accounts: s.uniqueAccounts,
    providers: data.byProvider.length,
    apiKeys: s.uniqueApiKeys,
    models: s.uniqueModels,
    avgTokensPerReq: s.totalRequests > 0 ? Math.round(s.totalTokens / s.totalRequests) : 0,
    costPerReq: s.totalRequests > 0 ? s.totalCost / s.totalRequests : 0,
    ioRatio: s.completionTokens > 0 ? `${(s.promptTokens / s.completionTokens).toFixed(1)}x` : '—',
    fastRequests: s.fastRequests,
    successRate:
      s.totalRequests > 0 ? ((s.totalRequests - s.failedRequests) / s.totalRequests) * 100 : null,
    topModel: data.byModel[0]?.model ?? '—',
    topProvider: data.byProvider[0]?.provider ?? '—',
    busiestDay: busiest.avgTokens > 0 ? busiest.day : '—',
    diversityPct: shannonDiversity(data.byProvider.map((row) => row.requests)),
  };
}

// ---------------------------------------------------------------------------
// Heatmap (Omniroute §4.4): 365 local days from activityMap.
// ---------------------------------------------------------------------------

export interface HeatmapCell {
  date: string;
  tokens: number;
  level: number;
}

export interface HeatmapData {
  weeks: (HeatmapCell | null)[][];
  activeDays: number;
  totalTokens: number;
  maxTokens: number;
  mostActive7d: HeatmapCell | null;
  weekly: { date: string; weekday: string; tokens: number; ratio: number }[];
}

export function heatLevel(tokens: number, maxTokens: number): number {
  if (tokens <= 0 || maxTokens <= 0) return 0;
  const ratio = tokens / maxTokens;
  if (ratio < 0.25) return 1;
  if (ratio < 0.5) return 2;
  if (ratio < 0.75) return 3;
  return 4;
}

export function buildHeatmap(
  activityMap: Record<string, number>,
  nowMs: number = Date.now()
): HeatmapData {
  const today = new Date(localMidnightMs(new Date(nowMs)));
  const start = new Date(today);
  start.setDate(start.getDate() - 364);
  const firstSunday = new Date(start);
  firstSunday.setDate(firstSunday.getDate() - firstSunday.getDay());

  let activeDays = 0;
  let totalTokens = 0;
  let maxTokens = 0;
  for (const [date, tokens] of Object.entries(activityMap)) {
    if (date < localDayString(start) || date > localDayString(today)) continue;
    totalTokens += tokens;
    if (tokens > 0) activeDays += 1;
    if (tokens > maxTokens) maxTokens = tokens;
  }

  const weeks: (HeatmapCell | null)[][] = [];
  for (let col = 0; col < 53; col++) {
    const week: (HeatmapCell | null)[] = [];
    for (let row = 0; row < 7; row++) {
      const date = new Date(firstSunday);
      date.setDate(date.getDate() + col * 7 + row);
      if (date < start || date > today) {
        week.push(null);
      } else {
        const key = localDayString(date);
        const tokens = activityMap[key] ?? 0;
        week.push({ date: key, tokens, level: heatLevel(tokens, maxTokens) });
      }
    }
    weeks.push(week);
  }

  const last7: HeatmapCell[] = [];
  for (let i = 6; i >= 0; i--) {
    const date = new Date(today);
    date.setDate(date.getDate() - i);
    const key = localDayString(date);
    const tokens = activityMap[key] ?? 0;
    last7.push({ date: key, tokens, level: heatLevel(tokens, maxTokens) });
  }
  const mostActive7d = last7.reduce<HeatmapCell | null>(
    (best, cell) => (best === null || cell.tokens > best.tokens ? cell : best),
    null
  );
  const weeklyMax = Math.max(0, ...last7.map((cell) => cell.tokens));
  return {
    weeks,
    activeDays,
    totalTokens,
    maxTokens,
    mostActive7d: mostActive7d !== null && mostActive7d.tokens > 0 ? mostActive7d : null,
    weekly: last7.map((cell) => ({
      date: cell.date,
      weekday: WEEKDAYS_SHORT[new Date(`${cell.date}T12:00:00`).getDay()],
      tokens: cell.tokens,
      ratio: weeklyMax > 0 ? cell.tokens / weeklyMax : 0,
    })),
  };
}

// ---------------------------------------------------------------------------
// Model Usage Over Time series (Omniroute §4.7): top N short names + other.
// Ranked by the dailyByModel sums themselves, so the ranking can never
// disagree with the chart data (and short-name collisions fold the same
// way the server folds them).
// ---------------------------------------------------------------------------

export interface ModelSeries {
  name: string;
  total: number;
  color: string;
}

export function rankModelSeries(data: UsageAnalytics): {
  series: ModelSeries[];
  otherTotal: number;
} {
  const totals = new Map<string, number>();
  for (const day of data.dailyByModel) {
    for (const [name, tokens] of Object.entries(day.tokens)) {
      totals.set(name, (totals.get(name) ?? 0) + tokens);
    }
  }
  const ranked = [...totals.entries()].filter(([, total]) => total > 0).sort((a, b) => b[1] - a[1]);
  const kept = ranked.slice(0, MODEL_SERIES_MAX);
  const tail = ranked.slice(MODEL_SERIES_MAX);
  const series: ModelSeries[] = kept.map(([name, total], index) => ({
    name,
    total,
    color: CHART_FAMILY_COLORS[index % CHART_FAMILY_COLORS.length],
  }));
  const otherTotal = tail.reduce((sum, [, total]) => sum + total, 0);
  if (tail.length > 0) {
    series.push({ name: 'other', total: otherTotal, color: CHART_OTHER_COLOR });
  }
  return { series, otherTotal };
}

// Daily stacked values for the series above: one entry per day with the
// token count per series (the "other" entry sums every unlisted model).
export function stackModelSeries(
  data: UsageAnalytics,
  series: readonly ModelSeries[]
): { date: string; values: number[]; total: number }[] {
  const kept = series.filter((entry) => entry.name !== 'other').map((entry) => entry.name);
  return data.dailyByModel.map((day) => {
    const values = series.map((entry) => {
      if (entry.name === 'other') {
        return Object.entries(day.tokens)
          .filter(([name]) => !kept.includes(name))
          .reduce((sum, [, tokens]) => sum + tokens, 0);
      }
      return day.tokens[entry.name] ?? 0;
    });
    return { date: day.date, values, total: values.reduce((sum, value) => sum + value, 0) };
  });
}

// ---------------------------------------------------------------------------
// Donuts (Omniroute §4.5/§4.8): top N segments + an "other" slice.
// ---------------------------------------------------------------------------

export interface DonutSegment {
  label: string;
  value: number;
  color: string;
}

export function sliceDonut<T>(
  rows: readonly T[],
  getLabel: (row: T) => string,
  getValue: (row: T) => number,
  max: number = DONUT_MAX_SEGMENTS
): DonutSegment[] {
  // Rows sharing a display label are merged first (values summed). The
  // endpoint groups by_account by auth entry, so several entries can
  // share one display name (e.g. three Nous auths all render "Nous");
  // without merging the donut would show duplicate same-name slices.
  const byLabel = new Map<string, number>();
  for (const row of rows) {
    byLabel.set(getLabel(row), (byLabel.get(getLabel(row)) ?? 0) + getValue(row));
  }
  const merged = [...byLabel.entries()].map(([label, value]) => ({ label, value }));
  const sorted = merged.sort((a, b) => b.value - a.value);
  const kept = sorted.slice(0, max);
  const tail = sorted.slice(max);
  const segments: DonutSegment[] = kept.map((row, index) => ({
    label: row.label,
    value: row.value,
    color: CHART_FAMILY_COLORS[index % CHART_FAMILY_COLORS.length],
  }));
  const otherValue = tail.reduce((sum, row) => sum + row.value, 0);
  if (tail.length > 0 && otherValue > 0) {
    segments.push({ label: 'Other', value: otherValue, color: CHART_OTHER_COLOR });
  }
  return segments;
}

// ---------------------------------------------------------------------------
// Table helpers.
// ---------------------------------------------------------------------------

export type SortDir = 'asc' | 'desc';

export function sortBy<T>(
  rows: readonly T[],
  getValue: (row: T) => string | number,
  dir: SortDir
): T[] {
  const sorted = [...rows];
  sorted.sort((a, b) => {
    const left = getValue(a);
    const right = getValue(b);
    if (typeof left === 'string' && typeof right === 'string') {
      return dir === 'asc' ? left.localeCompare(right) : right.localeCompare(left);
    }
    const diff = (left as number) - (right as number);
    return dir === 'asc' ? diff : -diff;
  });
  return sorted;
}

export function filterApiKeyRows(
  rows: readonly UsageAnalyticsApiKeyRow[],
  query: string
): UsageAnalyticsApiKeyRow[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...rows];
  return rows.filter(
    (row) =>
      row.apiKey.toLowerCase().includes(needle) ||
      row.apiKeyId.toLowerCase().includes(needle) ||
      row.apiKeyName.toLowerCase().includes(needle)
  );
}

// Only rows with a fingerprint can be filtered server-side (the endpoint
// matches apiKeyIds against request-log api_key_id). Rows without one are
// still shown in the tables, but never offered as filter options.
export function filterableApiKeyRows(
  rows: readonly UsageAnalyticsApiKeyRow[]
): UsageAnalyticsApiKeyRow[] {
  return rows.filter((row) => row.apiKeyId.trim() !== '');
}

// ---------------------------------------------------------------------------
// Live delta: fold one SSE usage event into an analytics payload.
// ---------------------------------------------------------------------------

// At most this many stale snapshots in a row are skipped while SSE events
// are pending. The bound guarantees a sliding window can never freeze the
// view: after it is hit the next snapshot is accepted whatever it says.
export const STALE_SNAPSHOT_MAX_SKIPS = 2;

// Decides whether a poll snapshot must be skipped because it predates SSE
// events already folded into the live view. The endpoint caches snapshots
// server-side for 60s, so a poll can return totals lower than the folded
// state; applying it would make the numbers visibly drop and then jump
// back on the next poll. Total requests only grow inside one fixed
// window, so a lower total with pending events means a stale snapshot.
export function shouldSkipStaleSnapshot(
  prevTotalRequests: number,
  nextTotalRequests: number,
  pendingEvents: number,
  skipped: number,
  maxSkips: number = STALE_SNAPSHOT_MAX_SKIPS
): boolean {
  return pendingEvents > 0 && skipped < maxSkips && nextTotalRequests < prevTotalRequests;
}

// Applies one completed-request event to an analytics snapshot. Only the
// bucket-derived sections move (summary, byModel, byProvider, tier,
// dailyTrend, dailyByModel, activityMap, weeklyPattern); byAccount and
// byApiKey cannot move — stream events carry no account/key — and refresh
// on the next 30s poll instead. Events outside the current window are
// dropped (a live completion can only belong to a window that includes
// "now", but a custom range in the past must not absorb it).
export function applyAnalyticsDelta(
  data: UsageAnalytics,
  event: UsageStreamEvent,
  window: AnalyticsWindow
): UsageAnalytics {
  const tsMs = event.timestamp * 1000;
  if (tsMs < window.startMs || tsMs >= window.endMs) return data;
  const day = localDayString(new Date(tsMs));
  const short = shortModelName(event.model);

  const summary: UsageAnalyticsSummary = {
    ...data.summary,
    totalRequests: data.summary.totalRequests + event.requests,
    failedRequests: data.summary.failedRequests + event.failed,
    promptTokens: data.summary.promptTokens + event.inputTokens,
    completionTokens: data.summary.completionTokens + event.outputTokens,
    totalTokens: data.summary.totalTokens + event.totalTokens,
    totalCost: data.summary.totalCost + event.costUsd,
    totalCachedInputTokens: data.summary.totalCachedInputTokens + event.cachedTokens,
    standardRequests: data.summary.standardRequests + event.requests,
    standardCost: data.summary.standardCost + event.costUsd,
  };

  const byModel = data.byModel.map((row) => ({ ...row }));
  const modelIndex = byModel.findIndex(
    (row) => canonicalProviderId(row.provider) === event.provider && row.model === event.model
  );
  if (modelIndex >= 0) {
    const row = byModel[modelIndex];
    byModel[modelIndex] = {
      ...row,
      requests: row.requests + event.requests,
      promptTokens: row.promptTokens + event.inputTokens,
      completionTokens: row.completionTokens + event.outputTokens,
      totalTokens: row.totalTokens + event.totalTokens,
      cachedTokens: row.cachedTokens + event.cachedTokens,
      cost: row.cost + event.costUsd,
    };
  } else {
    byModel.push({
      model: event.model,
      provider: event.provider,
      requests: event.requests,
      promptTokens: event.inputTokens,
      completionTokens: event.outputTokens,
      totalTokens: event.totalTokens,
      cachedTokens: event.cachedTokens,
      cost: event.costUsd,
      pct: 0,
    });
  }
  for (const row of byModel) {
    row.pct = summary.totalTokens > 0 ? round1((row.totalTokens / summary.totalTokens) * 100) : 0;
  }
  summary.uniqueModels = new Set(byModel.map((row) => row.model)).size;

  const byProvider = data.byProvider.map((row) => ({ ...row }));
  const providerIndex = byProvider.findIndex(
    (row) => canonicalProviderId(row.provider) === event.provider
  );
  if (providerIndex >= 0) {
    const row = byProvider[providerIndex];
    byProvider[providerIndex] = {
      ...row,
      requests: row.requests + event.requests,
      promptTokens: row.promptTokens + event.inputTokens,
      completionTokens: row.completionTokens + event.outputTokens,
      totalTokens: row.totalTokens + event.totalTokens,
      cost: row.cost + event.costUsd,
    };
  } else {
    byProvider.push({
      provider: event.provider,
      requests: event.requests,
      promptTokens: event.inputTokens,
      completionTokens: event.outputTokens,
      totalTokens: event.totalTokens,
      cost: event.costUsd,
    });
  }
  byProvider.sort((a, b) => b.totalTokens - a.totalTokens || a.provider.localeCompare(b.provider));

  const byServiceTier = data.byServiceTier.map((row) => ({ ...row }));
  const tierIndex = byServiceTier.findIndex((row) => row.serviceTier === 'standard');
  if (tierIndex >= 0) {
    byServiceTier[tierIndex] = {
      ...byServiceTier[tierIndex],
      requests: byServiceTier[tierIndex].requests + event.requests,
      totalTokens: byServiceTier[tierIndex].totalTokens + event.totalTokens,
      cost: byServiceTier[tierIndex].cost + event.costUsd,
    };
  } else {
    byServiceTier.push({
      serviceTier: 'standard',
      requests: event.requests,
      totalTokens: event.totalTokens,
      cost: event.costUsd,
      savings: 0,
      usageSavingsTokens: 0,
    });
  }

  const dailyTrend = data.dailyTrend.map((point) => ({ ...point }));
  const trendIndex = dailyTrend.findIndex((point) => point.date === day);
  if (trendIndex >= 0) {
    const point = dailyTrend[trendIndex];
    dailyTrend[trendIndex] = {
      ...point,
      requests: point.requests + event.requests,
      promptTokens: point.promptTokens + event.inputTokens,
      completionTokens: point.completionTokens + event.outputTokens,
      cost: point.cost + event.costUsd,
    };
  } else if (dailyTrend.length === 0 || day > dailyTrend[dailyTrend.length - 1].date) {
    dailyTrend.push({
      date: day,
      requests: event.requests,
      promptTokens: event.inputTokens,
      completionTokens: event.outputTokens,
      cost: event.costUsd,
    });
  }

  const dailyByModel = data.dailyByModel.map((entry) => ({
    date: entry.date,
    tokens: { ...entry.tokens },
  }));
  const dayIndex = dailyByModel.findIndex((entry) => entry.date === day);
  if (dayIndex >= 0) {
    dailyByModel[dayIndex].tokens[short] =
      (dailyByModel[dayIndex].tokens[short] ?? 0) + event.totalTokens;
  } else if (dailyByModel.length === 0 || day > dailyByModel[dailyByModel.length - 1].date) {
    dailyByModel.push({ date: day, tokens: { [short]: event.totalTokens } });
  }
  const modelNames = data.modelNames.includes(short)
    ? [...data.modelNames]
    : [...data.modelNames, short].sort((a, b) => a.localeCompare(b));

  const activityMap = {
    ...data.activityMap,
    [day]: (data.activityMap[day] ?? 0) + event.totalTokens,
  };

  const weeklyPattern = data.weeklyPattern.map((row) => ({ ...row }));
  const weekday = new Date(tsMs).getDay();
  if (weeklyPattern[weekday]) {
    const row = weeklyPattern[weekday];
    const newTotal = row.totalTokens + event.totalTokens;
    // avgTokens = total / distinct dates with data for that weekday. The
    // stored rows carry no date count, so it is recovered from the
    // previous total/avg; a brand-new weekday starts at 1 date. The next
    // poll (<=30s) re-syncs from the server, so any drift here is brief.
    const days = row.avgTokens > 0 ? Math.max(1, Math.round(row.totalTokens / row.avgTokens)) : 1;
    weeklyPattern[weekday] = { ...row, totalTokens: newTotal, avgTokens: round2(newTotal / days) };
  }

  return {
    ...data,
    summary,
    byModel,
    byProvider,
    byServiceTier,
    dailyTrend,
    dailyByModel,
    modelNames,
    activityMap,
    weeklyPattern,
  };
}
