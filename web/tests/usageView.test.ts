import { describe, expect, test } from 'bun:test';
import type {
  UsageHistoryModelRow,
  UsageHistoryTimePoint,
  UsageHistoryTotals,
} from '@/services/api/usage';
import {
  breakdownToCsv,
  breakdownToJson,
  buildKpis,
  buildTokenSegments,
  cacheHitRate,
  chartAreaPath,
  chartPointLabel,
  chartYTicks,
  filterBreakdownRows,
  filterModelRows,
  groupRowsByProvider,
  isCurrentBucket,
  paginateRows,
  pickChartXTicks,
  rankChartFamilies,
  resolveChartSeries,
  sortBreakdownRows,
  stackChartBuckets,
  toBreakdownRows,
  uniqueFilterValues,
  type BreakdownRow,
} from '@/features/usage/usageView';

const hour = 1_790_000_000;
const timeline: UsageHistoryTimePoint[] = [
  {
    hour,
    requests: 10,
    failed: 1,
    totalTokens: 100,
    inputTokens: 70,
    outputTokens: 30,
    costUsd: 0.5,
    families: [
      { family: 'hy4', tokens: 70, costUsd: 0.3 },
      { family: 'qwen4', tokens: 30, costUsd: 0.2 },
    ],
  },
  {
    hour: hour + 3600,
    requests: 20,
    failed: 2,
    totalTokens: 200,
    inputTokens: 140,
    outputTokens: 60,
    costUsd: 1.5,
    families: [
      { family: 'hy4', tokens: 120, costUsd: 0.9 },
      { family: 'gemini', tokens: 80, costUsd: 0.6 },
    ],
  },
];
const totals: UsageHistoryTotals = {
  requests: 30,
  failed: 3,
  inputTokens: 210,
  outputTokens: 90,
  cachedTokens: 60,
  totalTokens: 300,
  costUsd: 2,
};
const rows: UsageHistoryModelRow[] = [
  { provider: 'openai-compatibility', model: 'model-a', requests: 5, failed: 0, inputTokens: 10, outputTokens: 5, cachedTokens: 2, totalTokens: 15, costUsd: 0 },
  { provider: 'claude', model: 'model-b', requests: 3, failed: 1, inputTokens: 8, outputTokens: 4, cachedTokens: 1, totalTokens: 12, costUsd: 1 },
  { provider: 'claude', model: 'model-c', requests: 2, failed: 0, inputTokens: 6, outputTokens: 3, cachedTokens: 0, totalTokens: 9, costUsd: 0.5 },
];

describe('usage view helpers', () => {
  test('model and provider filters are case-insensitive and combinable', () => {
    expect(filterModelRows(rows, 'MODEL', '').map((row) => row.model)).toEqual(['model-a', 'model-b', 'model-c']);
    expect(filterModelRows(rows, '', 'CLAUDE').map((row) => row.model)).toEqual(['model-b', 'model-c']);
    expect(filterModelRows(rows, 'model-a', 'claude')).toEqual([]);
    expect(uniqueFilterValues(rows)).toEqual({
      models: ['model-a', 'model-b', 'model-c'],
      providers: ['claude', 'openai-compatibility'],
    });
  });

  test('KPIs are the six 9router cards: requests, success, input, cached, output, cost', () => {
    const kpis = buildKpis(totals);
    expect(kpis.map((kpi) => kpi.key)).toEqual(['requests', 'success', 'input', 'cached', 'output', 'cost']);
    expect(kpis.find((kpi) => kpi.key === 'requests')?.value).toBe('30');
    expect(kpis.find((kpi) => kpi.key === 'success')?.value).toBe('90.0%');
    expect(kpis.find((kpi) => kpi.key === 'input')?.value).toBe('210');
    expect(kpis.find((kpi) => kpi.key === 'cached')?.value).toBe('60');
    expect(kpis.find((kpi) => kpi.key === 'output')?.value).toBe('90');
    expect(kpis.find((kpi) => kpi.key === 'cost')?.value).toBe('$2.00');
    expect(cacheHitRate({ ...totals, inputTokens: 0, cachedTokens: 0 })).toBeNull();
  });

  test('token segments split input into cached/uncached plus output with rounded shares', () => {
    const segments = buildTokenSegments(totals);
    expect(segments.map((segment) => segment.key)).toEqual(['uncached', 'cached', 'output']);
    expect(segments.find((segment) => segment.key === 'uncached')?.value).toBe(150);
    expect(segments.reduce((sum, segment) => sum + segment.share, 0)).toBeCloseTo(100, 5);
  });

  test('chart labels are UTC hour for hourly buckets and short dates for daily buckets', () => {
    // 1790000000 = 2026-09-21 14:13:20 UTC
    expect(chartPointLabel(1_790_000_000, 'hourly')).toBe('14:00');
    expect(chartPointLabel(1_790_000_000, 'daily')).toBe('Sep 21');
    expect(chartPointLabel(1_790_000_000 + 86400, 'daily')).toBe('Sep 22');
  });

  test('chart families rank top six and fold the tail into other', () => {
    const many: UsageHistoryTimePoint[] = Array.from({ length: 8 }, (_, i) => ({
      hour,
      requests: 1,
      failed: 0,
      totalTokens: (i + 1) * 10,
      inputTokens: (i + 1) * 10,
      outputTokens: 0,
      costUsd: 0,
      families: [{ family: `fam${i}`, tokens: (i + 1) * 10, costUsd: 0 }],
    }));
    const ranked = rankChartFamilies(many, 'tokens');
    expect(ranked.map((entry) => entry.family)).toEqual(['fam7', 'fam6', 'fam5', 'fam4', 'fam3', 'fam2', 'other']);
    expect(ranked.find((entry) => entry.family === 'other')?.total).toBe(30);

    const byCost = rankChartFamilies(timeline, 'costs');
    expect(byCost.map((entry) => entry.family)).toEqual(['hy4', 'gemini', 'qwen4']);
    expect(byCost.find((entry) => entry.family === 'hy4')?.total).toBeCloseTo(1.2, 5);
  });

  test('chart stacking accumulates per-family values bottom-up in the active mode', () => {
    const series = rankChartFamilies(timeline, 'tokens');
    expect(series.map((entry) => entry.family)).toEqual(['hy4', 'gemini', 'qwen4']);
    const stack = stackChartBuckets(timeline, series, 'tokens', 'hourly');
    expect(stack).toHaveLength(2);
    expect(stack[0]).toMatchObject({ label: '14:00', total: 100, tokens: 100, cost: 0.5 });
    expect(stack[0].values).toEqual([70, 0, 30]);
    expect(stack[0].cumulative).toEqual([70, 70, 100]);
    expect(stack[1].values).toEqual([120, 80, 0]);
    expect(stack[1].cumulative).toEqual([120, 200, 200]);

    const costStack = stackChartBuckets(timeline, rankChartFamilies(timeline, 'costs'), 'costs', 'hourly');
    expect(costStack[0].values).toEqual([0.3, 0, 0.2]);
    expect(costStack[0].total).toBeCloseTo(0.5, 5);
  });

  test('chart area path is a closed polygon per band and empty for no data', () => {
    expect(chartAreaPath([], 0, 640, 200)).toBe('');
    const series = rankChartFamilies(timeline, 'tokens');
    const stack = stackChartBuckets(timeline, series, 'tokens', 'hourly');
    const path = chartAreaPath(stack, 0, 640, 200);
    expect(path.startsWith('M ')).toBe(true);
    expect(path.endsWith(' Z')).toBe(true);
    expect(path).toContain(' L ');
    // Band 0 spans from the baseline (y=200) up to the first family's height.
    expect(path).toContain(',200');
  });

  test('provider grouping sums rows and counts models', () => {
    const grouped = groupRowsByProvider(rows);
    // Grouping preserves first-seen order; the page sorts afterwards.
    expect(grouped.map((row) => row.name)).toEqual(['openai-compatibility', 'claude']);
    const claude = grouped.find((row) => row.name === 'claude');
    expect(claude).toMatchObject({ requests: 5, failed: 1, totalTokens: 21, modelCount: 2 });
    expect(claude?.costUsd).toBeCloseTo(1.5, 5);
    expect(toBreakdownRows(rows)).toHaveLength(3);
    expect(toBreakdownRows(rows)[0]).toMatchObject({ name: 'model-a', modelCount: 1 });
  });

  test('breakdown sorting works per column in both directions', () => {
    const grouped = toBreakdownRows(rows);
    expect(sortBreakdownRows(grouped, { key: 'totalTokens', dir: 'desc' }).map((row) => row.name)).toEqual([
      'model-a',
      'model-b',
      'model-c',
    ]);
    expect(sortBreakdownRows(grouped, { key: 'totalTokens', dir: 'asc' }).map((row) => row.name)).toEqual([
      'model-c',
      'model-b',
      'model-a',
    ]);
    expect(sortBreakdownRows(grouped, { key: 'name', dir: 'asc' }).map((row) => row.name)).toEqual([
      'model-a',
      'model-b',
      'model-c',
    ]);
    expect(sortBreakdownRows(grouped, { key: 'costUsd', dir: 'desc' }).map((row) => row.name)).toEqual([
      'model-b',
      'model-c',
      'model-a',
    ]);
  });

  test('breakdown search matches name or provider, case-insensitive', () => {
    const grouped = toBreakdownRows(rows);
    expect(filterBreakdownRows(grouped, 'MODEL-B').map((row) => row.name)).toEqual(['model-b']);
    expect(filterBreakdownRows(grouped, 'claude').map((row) => row.name)).toEqual(['model-b', 'model-c']);
    expect(filterBreakdownRows(grouped, '  ').map((row) => row.name)).toEqual(['model-a', 'model-b', 'model-c']);
    expect(filterBreakdownRows(grouped, 'zzz')).toEqual([]);
  });

  test('export formats the visible rows as CSV and JSON', () => {
    const grouped: BreakdownRow[] = toBreakdownRows(rows);
    const csv = breakdownToCsv(grouped, 'model');
    expect(csv.split('\n')[0]).toBe('Model,Provider,Requests,Failed,Input,Output,Cached,Total,Cost USD');
    expect(csv).toContain('model-a,openai-compatibility,5,0,10,5,2,15,0');
    expect(csv).toContain('model-b,claude,3,1,8,4,1,12,1');

    const quoted = breakdownToCsv(
      [{ ...grouped[0], name: 'we,ird "model"' }],
      'model'
    );
    expect(quoted).toContain('"we,ird ""model""",openai-compatibility');

    const providerCsv = breakdownToCsv(groupRowsByProvider(rows), 'provider');
    expect(providerCsv.split('\n')[0]).toBe('Provider,Models,Requests,Failed,Input,Output,Cached,Total,Cost USD');
    expect(providerCsv).toContain('claude,2,5,1,14,7,1,21,1.5');

    const parsed = JSON.parse(breakdownToJson(grouped));
    expect(parsed).toHaveLength(3);
    expect(parsed[0].name).toBe('model-a');
  });

  test('output KPI uses its own green tone, distinct from input blue', () => {
    const kpis = buildKpis(totals);
    expect(kpis.find((kpi) => kpi.key === 'input')?.tone).toBe('accent');
    expect(kpis.find((kpi) => kpi.key === 'output')?.tone).toBe('output');
  });

  test('Costs mode with all-free models falls back to the token ranking as a flat zero line', () => {
    const freeTimeline: UsageHistoryTimePoint[] = [
      {
        hour,
        requests: 10,
        failed: 0,
        totalTokens: 100,
        inputTokens: 70,
        outputTokens: 30,
        costUsd: 0,
        families: [{ family: 'nous', tokens: 100, costUsd: 0 }],
      },
      {
        hour: hour + 3600,
        requests: 5,
        failed: 0,
        totalTokens: 50,
        inputTokens: 40,
        outputTokens: 10,
        costUsd: 0,
        families: [{ family: 'nous', tokens: 50, costUsd: 0 }],
      },
    ];
    const costs = resolveChartSeries(freeTimeline, 'costs');
    expect(costs.hasTokens).toBe(true);
    expect(costs.allFree).toBe(true);
    expect(costs.series.map((entry) => entry.family)).toEqual(['nous']);
    expect(costs.series[0].total).toBe(150);

    const tokens = resolveChartSeries(freeTimeline, 'tokens');
    expect(tokens.allFree).toBe(false);
    expect(tokens.series.map((entry) => entry.family)).toEqual(['nous']);

    const priced = resolveChartSeries(timeline, 'costs');
    expect(priced.allFree).toBe(false);
    expect(priced.series.map((entry) => entry.family)).toEqual(['hy4', 'gemini', 'qwen4']);

    const empty = resolveChartSeries([], 'costs');
    expect(empty).toEqual({ series: [], hasTokens: false, allFree: false });
  });

  test('Y ticks are five evenly spaced values up to a nice-ceiling max', () => {
    const { yMax, ticks } = chartYTicks(901);
    expect(yMax).toBe(1000);
    expect(ticks.map((tick) => tick.value)).toEqual([1000, 750, 500, 250, 0]);
    expect(ticks.map((tick) => tick.ratio)).toEqual([1, 0.75, 0.5, 0.25, 0]);
    expect(chartYTicks(0).yMax).toBe(4);
    expect(chartYTicks(0).ticks.map((tick) => tick.value)).toEqual([4, 3, 2, 1, 0]);
  });

  test('X ticks are at most five, always including first and last buckets', () => {
    expect(pickChartXTicks(0)).toEqual([]);
    expect(pickChartXTicks(1)).toEqual([0]);
    expect(pickChartXTicks(3)).toEqual([0, 1, 2]);
    expect(pickChartXTicks(24)).toEqual([0, 6, 12, 17, 23]);
    expect(pickChartXTicks(40)).toEqual([0, 10, 20, 29, 39]);
  });

  test('the current bucket is the one still in progress', () => {
    // 1_790_000_000 = 2026-09-21 14:13:20 UTC
    const now = 1_790_000_000;
    const thisHour = Math.floor(now / 3600) * 3600;
    const today = Math.floor(now / 86400) * 86400;
    expect(isCurrentBucket(thisHour, 'hourly', now)).toBe(true);
    expect(isCurrentBucket(thisHour - 3600, 'hourly', now)).toBe(false);
    expect(isCurrentBucket(today, 'daily', now)).toBe(true);
    expect(isCurrentBucket(today - 86400, 'daily', now)).toBe(false);
  });

  test('breakdown pagination slices 15 rows per page and clamps out-of-range pages', () => {
    const many = Array.from({ length: 40 }, (_, index) => index);
    const first = paginateRows(many, 1);
    expect(first).toMatchObject({ pageCount: 3, safePage: 1, start: 1, end: 15 });
    expect(first.pageRows).toHaveLength(15);
    expect(first.pageRows[0]).toBe(0);
    const last = paginateRows(many, 3);
    expect(last).toMatchObject({ pageCount: 3, safePage: 3, start: 31, end: 40 });
    expect(last.pageRows).toHaveLength(10);
    expect(paginateRows(many, 99).safePage).toBe(3);
    expect(paginateRows(many, 0).safePage).toBe(1);
    expect(paginateRows([], 1)).toEqual({ pageRows: [], pageCount: 1, safePage: 1, start: 0, end: 0 });
  });

  test('chart area path honours an explicit Y max so areas align with the gridlines', () => {
    const series = rankChartFamilies(timeline, 'tokens');
    const stack = stackChartBuckets(timeline, series, 'tokens', 'hourly');
    const scaled = chartAreaPath(stack, 0, 640, 200, 400);
    expect(scaled.startsWith('M 0,165')).toBe(true);
    const unscaled = chartAreaPath(stack, 0, 640, 200);
    expect(unscaled.startsWith('M 0,130')).toBe(true);
  });
});
