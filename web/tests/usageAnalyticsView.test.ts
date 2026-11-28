import { describe, expect, test } from 'bun:test';
import type { UsageAnalytics, UsageStreamEvent } from '@/services/api/usage';
import {
  applyAnalyticsDelta,
  buildAnalyticsKpis,
  buildCompactStats,
  buildHeatmap,
  customRangePresets,
  customRangeQueryDates,
  datetimeLocalToRFC3339,
  filterApiKeyRows,
  formatCostPrecise,
  heatLevel,
  rankModelSeries,
  resolveAnalyticsWindow,
  shannonDiversity,
  shouldSkipStaleSnapshot,
  sliceDonut,
  sortBy,
  stackModelSeries,
} from '@/features/usage/analyticsView';
import { formatCost } from '@/features/usage/usageView';

const fmt = (value: number) => String(value);

function fixtureAnalytics(): UsageAnalytics {
  return {
    enabled: true,
    range: '30d',
    retentionDays: 365,
    summary: {
      totalRequests: 100,
      failedRequests: 5,
      promptTokens: 9000,
      completionTokens: 1000,
      totalTokens: 10000,
      totalCost: 2.5,
      uniqueModels: 1,
      uniqueAccounts: 1,
      uniqueApiKeys: 1,
      estimated: false,
      unknownEvidence: false,
      totalCachedInputTokens: 3000,
      totalCachedInputTokensComplete: true,
      firstRequest: '',
      lastRequest: '',
      fastRequests: 0,
      standardRequests: 100,
      flexRequests: 0,
      fastCost: 0,
      standardCost: 2.5,
      flexCost: 0,
      flexSavings: 0,
      flexUsageSavingsTokens: 0,
      fastRequestSharePct: 0,
    },
    dailyTrend: [
      { date: '2026-11-26', requests: 40, promptTokens: 4000, completionTokens: 400, cost: 1 },
      { date: '2026-11-27', requests: 60, promptTokens: 5000, completionTokens: 600, cost: 1.5 },
    ],
    dailyByModel: [
      { date: '2026-11-26', tokens: { 'hy4-flash:free': 4400 } },
      { date: '2026-11-27', tokens: { 'hy4-flash:free': 5600 } },
    ],
    modelNames: ['hy4-flash:free'],
    byModel: [
      {
        model: 'tencent/hy4-flash:free',
        provider: 'openai-compatible-nous',
        requests: 100,
        promptTokens: 9000,
        completionTokens: 1000,
        totalTokens: 10000,
        cachedTokens: 3000,
        cost: 2.5,
        pct: 100,
      },
    ],
    byAccount: [{ account: 'main', totalTokens: 10000, requests: 100, cost: 2.5 }],
    byProvider: [
      {
        provider: 'openai-compatible-nous',
        requests: 100,
        promptTokens: 9000,
        completionTokens: 1000,
        totalTokens: 10000,
        cost: 2.5,
      },
    ],
    byApiKey: [
      {
        apiKey: 'sk-…aaaa',
        apiKeyId: 'fp-key-a',
        apiKeyName: 'sk-…aaaa',
        requests: 100,
        promptTokens: 9000,
        completionTokens: 1000,
        totalTokens: 10000,
        cost: 2.5,
      },
    ],
    byServiceTier: [
      {
        serviceTier: 'standard',
        requests: 100,
        totalTokens: 10000,
        cost: 2.5,
        savings: 0,
        usageSavingsTokens: 0,
      },
    ],
    activityMap: { '2026-11-26': 4400, '2026-11-27': 5600 },
    // 26 Nov 2026 is a Thursday, 27 Nov a Friday.
    weeklyPattern: [
      { day: 'Sun', avgTokens: 0, totalTokens: 0 },
      { day: 'Mon', avgTokens: 0, totalTokens: 0 },
      { day: 'Tue', avgTokens: 0, totalTokens: 0 },
      { day: 'Wed', avgTokens: 0, totalTokens: 0 },
      { day: 'Thu', avgTokens: 4400, totalTokens: 4400 },
      { day: 'Fri', avgTokens: 5600, totalTokens: 5600 },
      { day: 'Sat', avgTokens: 0, totalTokens: 0 },
    ],
  };
}

describe('datetimeLocalToRFC3339', () => {
  test('converts to RFC3339 with the local offset', () => {
    const out = datetimeLocalToRFC3339('2026-11-20T08:00');
    expect(out).toMatch(/^2026-11-20T08:00:00[+-]\d{2}:\d{2}$/);
    // The instant is the local wall-clock time, not UTC.
    const parsed = new Date(out);
    expect(parsed.getFullYear()).toBe(2026);
    expect(parsed.getMonth()).toBe(10);
    expect(parsed.getDate()).toBe(20);
    expect(parsed.getHours()).toBe(8);
  });

  test('rejects garbage', () => {
    expect(datetimeLocalToRFC3339('kemarin')).toBe('');
    expect(datetimeLocalToRFC3339('')).toBe('');
  });
});

describe('customRangeQueryDates', () => {
  test('whole-day midnight bounds become date-only, end exclusive', () => {
    expect(
      customRangeQueryDates({ start: '2026-11-26T00:00', end: '2026-11-28T00:00' })
    ).toEqual({ startDate: '2026-11-26', endDate: '2026-11-27' });
  });

  test('single-day midnight selection maps to that one day', () => {
    expect(
      customRangeQueryDates({ start: '2026-11-27T00:00', end: '2026-11-28T00:00' })
    ).toEqual({ startDate: '2026-11-27', endDate: '2026-11-27' });
  });

  test('non-midnight bounds stay RFC3339', () => {
    const { startDate, endDate } = customRangeQueryDates({
      start: '2026-11-26T00:00',
      end: '2026-11-27T08:30',
    });
    expect(startDate).toMatch(/^2026-11-26T00:00:00[+-]\d{2}:\d{2}$/);
    expect(endDate).toMatch(/^2026-11-27T08:30:00[+-]\d{2}:\d{2}$/);
  });

  test('month boundary: end midnight rolls back to the previous month', () => {
    expect(
      customRangeQueryDates({ start: '2026-10-31T00:00', end: '2026-11-01T00:00' })
    ).toEqual({ startDate: '2026-10-31', endDate: '2026-10-31' });
  });
});

describe('customRangePresets', () => {
  test('today starts at local midnight', () => {
    const now = new Date(2026, 10, 27, 19, 30);
    const presets = customRangePresets(now);
    const today = presets.find((preset) => preset.key === 'today');
    expect(today?.start).toBe('2026-11-27T00:00');
    expect(today?.end).toBe('2026-11-27T19:30');
    const last3d = presets.find((preset) => preset.key === 'last_3d');
    expect(last3d?.start).toBe('2026-11-24T19:30');
  });
});

describe('resolveAnalyticsWindow', () => {
  const now = new Date(2026, 10, 27, 19, 42).getTime();

  test('30d starts at the truncated UTC hour 30 days ago', () => {
    const win = resolveAnalyticsWindow('30d', {}, now);
    const d = new Date(now);
    const truncated = Date.UTC(
      d.getUTCFullYear(),
      d.getUTCMonth(),
      d.getUTCDate(),
      d.getUTCHours()
    );
    expect(win.startMs).toBe(truncated - 30 * 24 * 3600 * 1000);
    expect(win.endMs).toBe(now);
  });

  test('ytd starts on Jan 1 local', () => {
    const win = resolveAnalyticsWindow('ytd', {}, now);
    expect(win.startMs).toBe(new Date(2026, 0, 1).getTime());
  });

  test('custom uses the given dates, invalid falls back to 30d', () => {
    const win = resolveAnalyticsWindow(
      'custom',
      { startDate: '2026-11-24T00:00:00+07:00', endDate: '2026-11-26T00:00:00+07:00' },
      now
    );
    expect(win.startMs).toBe(Date.parse('2026-11-24T00:00:00+07:00'));
    expect(win.endMs).toBe(Date.parse('2026-11-26T00:00:00+07:00'));
    const fallback = resolveAnalyticsWindow('custom', { startDate: 'nope', endDate: '' }, now);
    expect(fallback).toEqual(resolveAnalyticsWindow('30d', {}, now));
  });
});

describe('buildAnalyticsKpis', () => {
  test('input is prompt minus cached when coverage is complete', () => {
    const kpis = buildAnalyticsKpis(fixtureAnalytics().summary, fmt, formatCost);
    const input = kpis.find((kpi) => kpi.key === 'input');
    expect(input?.value).toBe('6000');
    expect(input?.empty).toBe(false);
    const cached = kpis.find((kpi) => kpi.key === 'cached');
    expect(cached?.partial).toBe(false);
    const total = kpis.find((kpi) => kpi.key === 'total');
    expect(total?.sub).toBe('100');
  });

  test('input is empty (No data) when cached exceeds prompt', () => {
    const summary = fixtureAnalytics().summary;
    summary.totalCachedInputTokens = 99999;
    const kpis = buildAnalyticsKpis(summary, fmt, formatCost);
    const input = kpis.find((kpi) => kpi.key === 'input');
    expect(input?.empty).toBe(true);
    const cached = kpis.find((kpi) => kpi.key === 'cached');
    expect(cached?.partial).toBe(true);
  });
});

describe('shannonDiversity', () => {
  test('0 with one provider, 100 with two equal providers', () => {
    expect(shannonDiversity([100])).toBe(0);
    expect(shannonDiversity([])).toBe(0);
    expect(shannonDiversity([50, 50])).toBe(100);
    expect(shannonDiversity([75, 25])).toBe(81.1);
  });
});

describe('buildCompactStats', () => {
  test('derives infra, performance and highlights', () => {
    const stats = buildCompactStats(fixtureAnalytics());
    expect(stats.accounts).toBe(1);
    expect(stats.providers).toBe(1);
    expect(stats.models).toBe(1);
    expect(stats.avgTokensPerReq).toBe(100);
    expect(stats.costPerReq).toBe(0.025);
    expect(stats.ioRatio).toBe('9.0x');
    expect(stats.fastRequests).toBe(0);
    expect(stats.successRate).toBe(95);
    expect(stats.topModel).toBe('tencent/hy4-flash:free');
    expect(stats.topProvider).toBe('openai-compatible-nous');
    // Busiest Day is the weekday with the largest avgTokens (Fri, 5600).
    expect(stats.busiestDay).toBe('Fri');
    expect(stats.diversityPct).toBe(0);
  });

  test('success rate is null and I/O ratio is a dash with no requests', () => {
    const data = fixtureAnalytics();
    data.summary.totalRequests = 0;
    data.summary.failedRequests = 0;
    data.summary.completionTokens = 0;
    const stats = buildCompactStats(data);
    expect(stats.successRate).toBeNull();
    expect(stats.ioRatio).toBe('—');
    expect(stats.avgTokensPerReq).toBe(0);
  });
});

describe('buildHeatmap', () => {
  test('365 days, active days and most active day', () => {
    const heatmap = buildHeatmap(
      { '2026-11-26': 4400, '2026-11-27': 5600 },
      new Date(2026, 10, 27, 19, 0).getTime()
    );
    expect(heatmap.weeks.length).toBe(53);
    expect(heatmap.weeks.flat().filter((cell) => cell !== null).length).toBe(365);
    expect(heatmap.activeDays).toBe(2);
    expect(heatmap.totalTokens).toBe(10000);
    expect(heatmap.mostActive7d?.date).toBe('2026-11-27');
    expect(heatmap.weekly.length).toBe(7);
    expect(heatmap.weekly[6].date).toBe('2026-11-27');
  });

  test('levels are 0 for empty days and 4 for the max day', () => {
    expect(heatLevel(0, 100)).toBe(0);
    expect(heatLevel(10, 100)).toBe(1);
    expect(heatLevel(100, 100)).toBe(4);
  });
});

describe('rankModelSeries', () => {
  test('top 8 plus other folds the tail', () => {
    const data = fixtureAnalytics();
    const tokens: Record<string, number> = {};
    for (let i = 0; i < 10; i++) tokens[`model-${i}`] = (10 - i) * 100;
    data.dailyByModel = [{ date: '2026-11-27', tokens }];
    const { series, otherTotal } = rankModelSeries(data);
    expect(series.length).toBe(9);
    expect(series[0].name).toBe('model-0');
    expect(series[8].name).toBe('other');
    expect(otherTotal).toBe(300);
    const stacked = stackModelSeries(data, series);
    expect(stacked[0].total).toBe(5500);
    expect(stacked[0].values[8]).toBe(300);
  });
});

describe('sliceDonut', () => {
  test('top 8 plus other', () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ label: `k${i}`, value: 10 - i }));
    const segments = sliceDonut(
      rows,
      (row) => row.label,
      (row) => row.value
    );
    expect(segments.length).toBe(9);
    expect(segments[8].label).toBe('Other');
    expect(segments[8].value).toBe(3);
  });

  test('rows sharing a label merge into one slice', () => {
    // Three Nous auth entries all render "Nous" — one slice, values summed.
    const rows = [
      { label: 'Nous', value: 5 },
      { label: 'Nous', value: 1 },
      { label: 'Nous', value: 1 },
      { label: 'opencodeFree', value: 4 },
    ];
    const segments = sliceDonut(
      rows,
      (row) => row.label,
      (row) => row.value
    );
    expect(segments.length).toBe(2);
    expect(segments[0].label).toBe('Nous');
    expect(segments[0].value).toBe(7);
    expect(segments[1].label).toBe('opencodeFree');
  });
});

describe('sortBy and filterApiKeyRows', () => {
  test('numeric desc and string asc', () => {
    expect(
      sortBy([{ n: 1 }, { n: 3 }, { n: 2 }], (row) => row.n, 'desc').map((row) => row.n)
    ).toEqual([3, 2, 1]);
    expect(sortBy([{ s: 'b' }, { s: 'a' }], (row) => row.s, 'asc').map((row) => row.s)).toEqual([
      'a',
      'b',
    ]);
  });

  test('api key search matches id and name', () => {
    const rows = fixtureAnalytics().byApiKey;
    expect(filterApiKeyRows(rows, 'fp-key-a').length).toBe(1);
    expect(filterApiKeyRows(rows, 'AAAA').length).toBe(1);
    expect(filterApiKeyRows(rows, 'zzz').length).toBe(0);
  });
});

describe('formatCostPrecise', () => {
  test('zero and small values', () => {
    expect(formatCostPrecise(0)).toBe('$0.00');
    expect(formatCostPrecise(0.001234)).toBe('$0.001234');
    expect(formatCostPrecise(2.5)).toBe('$2.50');
  });
});

describe('shouldSkipStaleSnapshot', () => {
  test('skips a lower snapshot while events are pending', () => {
    expect(shouldSkipStaleSnapshot(101, 100, 1, 0)).toBe(true);
  });
  test('accepts when no events are pending', () => {
    expect(shouldSkipStaleSnapshot(101, 100, 0, 0)).toBe(false);
  });
  test('accepts a snapshot that is equal or newer', () => {
    expect(shouldSkipStaleSnapshot(100, 100, 1, 0)).toBe(false);
    expect(shouldSkipStaleSnapshot(100, 101, 1, 0)).toBe(false);
  });
  test('accepts after the skip bound is hit', () => {
    expect(shouldSkipStaleSnapshot(101, 100, 1, 2)).toBe(false);
    expect(shouldSkipStaleSnapshot(101, 100, 1, 1)).toBe(true);
  });
});

describe('applyAnalyticsDelta', () => {
  const eventAt = (date: Date, extra: Partial<UsageStreamEvent> = {}): UsageStreamEvent => ({
    type: 'event',
    seq: 1,
    timestamp: Math.floor(date.getTime() / 1000),
    provider: 'nous',
    model: 'tencent/hy4-flash:free',
    family: 'hy4',
    requests: 1,
    failed: 0,
    inputTokens: 100,
    outputTokens: 10,
    cachedTokens: 40,
    totalTokens: 110,
    costUsd: 0,
    ...extra,
  });

  test('folds a live event into every bucket-derived section', () => {
    const data = fixtureAnalytics();
    const at = new Date(2026, 10, 27, 12, 0, 0);
    const window = {
      startMs: new Date(2026, 10, 26).getTime(),
      endMs: new Date(2026, 10, 28).getTime(),
    };
    const next = applyAnalyticsDelta(data, eventAt(at), window);
    expect(next.summary.totalRequests).toBe(101);
    expect(next.summary.totalTokens).toBe(10110);
    expect(next.summary.totalCachedInputTokens).toBe(3040);
    expect(next.summary.standardRequests).toBe(101);
    // Canonical provider match: row "openai-compatible-nous" vs event "nous".
    expect(next.byModel[0].totalTokens).toBe(10110);
    expect(next.byModel[0].pct).toBe(100);
    expect(next.byProvider[0].totalTokens).toBe(10110);
    expect(next.byServiceTier[0].totalTokens).toBe(10110);
    expect(next.dailyTrend[1].requests).toBe(61);
    expect(next.dailyByModel[1].tokens['hy4-flash:free']).toBe(5710);
    expect(next.activityMap['2026-11-27']).toBe(5710);
    // 27 Nov 2026 is a Friday (index 5): total 5600 -> 5710, avg over 1 date.
    expect(next.weeklyPattern[5].totalTokens).toBe(5710);
    expect(next.weeklyPattern[5].avgTokens).toBe(5710);
    // Dimensions the event cannot carry stay untouched.
    expect(next.byAccount).toEqual(data.byAccount);
    expect(next.byApiKey).toEqual(data.byApiKey);
    // The input is not mutated.
    expect(data.summary.totalRequests).toBe(100);
  });

  test('a failed event moves the failed counter', () => {
    const data = fixtureAnalytics();
    const at = new Date(2026, 10, 27, 12, 0, 0);
    const window = {
      startMs: new Date(2026, 10, 26).getTime(),
      endMs: new Date(2026, 10, 28).getTime(),
    };
    const next = applyAnalyticsDelta(data, eventAt(at, { failed: 1, requests: 1 }), window);
    expect(next.summary.failedRequests).toBe(6);
  });

  test('a new model grows byModel and modelNames', () => {
    const data = fixtureAnalytics();
    const at = new Date(2026, 10, 27, 12, 0, 0);
    const window = {
      startMs: new Date(2026, 10, 26).getTime(),
      endMs: new Date(2026, 10, 28).getTime(),
    };
    const next = applyAnalyticsDelta(
      data,
      eventAt(at, { model: 'qwen/qwen4-max:free', provider: 'nous' }),
      window
    );
    expect(next.byModel.length).toBe(2);
    expect(next.modelNames).toContain('qwen4-max:free');
    expect(next.summary.uniqueModels).toBe(2);
    expect(next.byModel[1].pct).toBe(1.1);
  });

  test('events outside the window are dropped', () => {
    const data = fixtureAnalytics();
    const at = new Date(2026, 10, 20, 12, 0, 0);
    const window = {
      startMs: new Date(2026, 10, 26).getTime(),
      endMs: new Date(2026, 10, 28).getTime(),
    };
    expect(applyAnalyticsDelta(data, eventAt(at), window)).toBe(data);
  });
});
