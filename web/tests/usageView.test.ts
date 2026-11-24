import { describe, expect, test } from 'bun:test';
import type {
  UsageHistoryModelRow,
  UsageHistoryTimePoint,
  UsageHistoryTotals,
} from '@/services/api/usage';
import {
  buildKpis,
  buildTokenSegments,
  cacheHitRate,
  downsampleTimeline,
  filterModelRows,
  filterTimelineByRange,
  requestRate,
  trendScale,
  uniqueFilterValues,
} from '@/features/usage/usageView';

const hour = 1_790_000_000;
const timeline: UsageHistoryTimePoint[] = [
  { hour, requests: 10, failed: 1, totalTokens: 100, inputTokens: 70, outputTokens: 30, costUsd: 0.5 },
  { hour: hour + 3600, requests: 20, failed: 2, totalTokens: 200, inputTokens: 140, outputTokens: 60, costUsd: 1.5 },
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
];

describe('usage view helpers', () => {
  test('time range filter keeps only points inside the window', () => {
    const now = (hour + 7200) * 1000;
    expect(filterTimelineByRange(timeline, '24h', now).length).toBe(2);
    expect(filterTimelineByRange(timeline, '7d', now).length).toBe(2);
    expect(filterTimelineByRange(timeline, 'all', now).length).toBe(2);
    expect(filterTimelineByRange(timeline, '24h', (hour + 90000) * 1000).length).toBe(1);
  });

  test('model and provider filters are case-insensitive and combinable', () => {
    expect(filterModelRows(rows, 'MODEL', '').map((row) => row.model)).toEqual(['model-a', 'model-b']);
    expect(filterModelRows(rows, '', 'CLAUDE').map((row) => row.model)).toEqual(['model-b']);
    expect(filterModelRows(rows, 'model-a', 'claude')).toEqual([]);
    expect(uniqueFilterValues(rows)).toEqual({
      models: ['model-a', 'model-b'],
      providers: ['claude', 'openai-compatibility'],
    });
  });

  test('KPIs derive success, cache hit, rate and cost from available data', () => {
    const kpis = buildKpis(totals, timeline);
    expect(kpis.map((kpi) => kpi.key)).toEqual(['requests', 'rate', 'tokens', 'success', 'cache', 'cost']);
    expect(kpis.find((kpi) => kpi.key === 'success')?.value).toBe('90.0%');
    expect(kpis.find((kpi) => kpi.key === 'cache')?.value).toBe('28.6%');
    expect(kpis.find((kpi) => kpi.key === 'cost')?.value).toBe('$2.00');
    expect(kpis.find((kpi) => kpi.key === 'rate')?.value).toBe('15.00');
    expect(requestRate(timeline)).toBe(15);
    expect(cacheHitRate({ ...totals, inputTokens: 0, cachedTokens: 0 })).toBeNull();
  });

  test('token segments split input into cached/uncached plus output with rounded shares', () => {
    const segments = buildTokenSegments(totals);
    expect(segments.map((segment) => segment.key)).toEqual(['uncached', 'cached', 'output']);
    expect(segments.find((segment) => segment.key === 'uncached')?.value).toBe(150);
    expect(segments.reduce((sum, segment) => sum + segment.share, 0)).toBeCloseTo(100, 5);
  });

  test('trend scale uses a nice ceiling instead of doubling the axis', () => {
    expect(trendScale([])).toBe(1);
    expect(trendScale(timeline)).toBe(200);
    expect(trendScale([{ ...timeline[0], inputTokens: 999, outputTokens: 1 }])).toBe(1000);
    expect(trendScale([{ ...timeline[0], inputTokens: 107_240_000, outputTokens: 0 }])).toBe(120_000_000);
  });

  test('long timelines are downsampled into bounded aggregated buckets', () => {
    const long = Array.from({ length: 300 }, (_, index) => ({
      hour: hour + index * 3600,
      requests: 1,
      failed: index % 3 === 0 ? 1 : 0,
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
      costUsd: 0.1,
    }));
    const bars = downsampleTimeline(long, 96);
    expect(bars.length).toBeLessThanOrEqual(96);
    expect(bars[0].hour).toBe(hour);
    expect(bars.reduce((sum, point) => sum + point.requests, 0)).toBe(300);
    expect(bars.reduce((sum, point) => sum + point.failed, 0)).toBe(100);
    expect(bars.reduce((sum, point) => sum + point.costUsd, 0)).toBeCloseTo(30, 5);
    expect(downsampleTimeline(timeline, 96).length).toBe(2);
  });
});
