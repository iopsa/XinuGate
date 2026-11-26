import { describe, expect, test } from 'bun:test';
import { dailyUsageToTrafficWindow, mergeDailyProviders } from '../src/features/dashboard/dailyTraffic';
import type { DailyUsageResponse } from '../src/features/dashboard/types';

function dailyFixture(overrides: Partial<DailyUsageResponse> = {}): DailyUsageResponse {
  const buckets = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    label: `${String(hour).padStart(2, '0')}:00`,
    success: 0,
    failed: 0,
  }));
  return {
    enabled: true,
    date: '2026-11-25',
    timezone: 'Asia/Jakarta',
    total_success: 0,
    total_failed: 0,
    total: 0,
    buckets,
    providers: [],
    ...overrides,
  };
}

describe('dailyUsageToTrafficWindow', () => {
  test('maps 24 hourly buckets to 24 columns with hour-range labels', () => {
    const daily = dailyFixture();
    daily.buckets[0] = { hour: 0, label: '00:00', success: 7, failed: 3 };
    daily.buckets[8] = { hour: 8, label: '08:00', success: 45, failed: 5 };
    daily.buckets[23] = { hour: 23, label: '23:00', success: 20, failed: 0 };

    const window = dailyUsageToTrafficWindow(daily);

    expect(window.source).toBe('daily');
    expect(window.windowMinutes).toBe(1440);
    expect(window.buckets).toHaveLength(24);
    expect(window.buckets[0]).toEqual({ time: '00:00-01:00', success: 7, failed: 3 });
    expect(window.buckets[8]).toEqual({ time: '08:00-09:00', success: 45, failed: 5 });
    expect(window.buckets[23]).toEqual({ time: '23:00-00:00', success: 20, failed: 0 });
    expect(window.buckets[1]).toEqual({ time: '01:00-02:00', success: 0, failed: 0 });
    expect(window.totalSuccess).toBe(72);
    expect(window.totalFailure).toBe(8);
    expect(window.total).toBe(80);
    expect(window.successRate).toBe(90);
    expect(window.peakTotal).toBe(50);
    expect(window.peakIndex).toBe(8);
  });

  test('an empty day is all zeros with a null success rate', () => {
    const window = dailyUsageToTrafficWindow(dailyFixture());

    expect(window.total).toBe(0);
    expect(window.successRate).toBeNull();
    expect(window.peakTotal).toBe(0);
    expect(window.peakIndex).toBe(-1);
    expect(window.buckets).toHaveLength(24);
    expect(window.buckets.every((bucket) => bucket.success === 0 && bucket.failed === 0)).toBe(true);
  });
});

describe('mergeDailyProviders', () => {
  test('unions daily providers with live credential counts and sorts by total', () => {
    const daily = dailyFixture({
      providers: [
        {
          id: 'openai-compatible-nous',
          success: 72,
          failed: 8,
          total: 80,
          buckets: dailyFixture().buckets.map((bucket, hour) => ({
            ...bucket,
            success: hour === 0 ? 72 : 0,
            failed: hour === 0 ? 8 : 0,
          })),
        },
        {
          id: 'opencodefree',
          success: 0,
          failed: 7,
          total: 7,
          buckets: dailyFixture().buckets.map((bucket, hour) => ({
            ...bucket,
            failed: hour === 15 ? 7 : 0,
          })),
        },
      ],
    });
    const credentials = new Map([
      ['nous', 6],
      ['opencodefree', 1],
      ['antigravity', 3],
    ]);

    const rows = mergeDailyProviders(daily, credentials);

    expect(rows.map((row) => row.id)).toEqual([
      'nous',
      'opencodefree',
      'antigravity',
    ]);
    expect(rows[0].credentials).toBe(6);
    expect(rows[0].total).toBe(80);
    expect(rows[0].successRate).toBe(90);
    expect(rows[0].buckets).toHaveLength(24);
    expect(rows[0].buckets[0]).toEqual({ time: '00:00-01:00', success: 72, failed: 8 });
    expect(rows[1].credentials).toBe(1);
    expect(rows[1].total).toBe(7);
    expect(rows[1].successRate).toBe(0);
    // No requests today, but credentials exist: still listed with zero buckets.
    expect(rows[2].credentials).toBe(3);
    expect(rows[2].total).toBe(0);
    expect(rows[2].successRate).toBeNull();
    expect(rows[2].buckets).toHaveLength(24);
  });

  test('a daily-only provider shows with zero credentials', () => {
    const daily = dailyFixture({
      providers: [
        {
          id: 'some-new-brand',
          success: 5,
          failed: 0,
          total: 5,
          buckets: dailyFixture().buckets.map((bucket, hour) => ({
            ...bucket,
            success: hour === 5 ? 5 : 0,
          })),
        },
      ],
    });

    const rows = mergeDailyProviders(daily, new Map());

    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe('some-new-brand');
    expect(rows[0].credentials).toBe(0);
    expect(rows[0].total).toBe(5);
  });

  test('merges daily openai-compatible-nous with credential nous into one row', () => {
    const daily = dailyFixture({
      providers: [
        {
          id: 'openai-compatible-nous',
          success: 900,
          failed: 1,
          total: 901,
          buckets: dailyFixture().buckets.map((bucket, hour) => ({
            ...bucket,
            success: hour === 18 ? 900 : 0,
            failed: hour === 18 ? 1 : 0,
          })),
        },
      ],
    });
    const credentials = new Map([['nous', 6]]);

    const rows = mergeDailyProviders(daily, credentials);

    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe('nous');
    expect(rows[0].credentials).toBe(6);
    expect(rows[0].success).toBe(900);
    expect(rows[0].failure).toBe(1);
    expect(rows[0].total).toBe(901);
    expect(rows[0].buckets).toHaveLength(24);
    expect(rows[0].buckets[18]).toEqual({ time: '18:00-19:00', success: 900, failed: 1 });
  });

  test('a credentials-only provider still renders with zero buckets', () => {
    const rows = mergeDailyProviders(dailyFixture(), new Map([['kimi', 2]]));

    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe('kimi');
    expect(rows[0].credentials).toBe(2);
    expect(rows[0].total).toBe(0);
    expect(rows[0].successRate).toBeNull();
    expect(rows[0].buckets).toHaveLength(24);
    expect(rows[0].buckets.every((bucket) => bucket.success === 0 && bucket.failed === 0)).toBe(true);
  });

  test('a requests-only prefixed provider renders with zero credentials', () => {
    const daily = dailyFixture({
      providers: [
        {
          id: 'openai-compatible-apinex',
          success: 3,
          failed: 0,
          total: 3,
          buckets: dailyFixture().buckets.map((bucket, hour) => ({
            ...bucket,
            success: hour === 9 ? 3 : 0,
          })),
        },
      ],
    });

    const rows = mergeDailyProviders(daily, new Map());

    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe('apinex');
    expect(rows[0].credentials).toBe(0);
    expect(rows[0].total).toBe(3);
  });

  test('a non-prefixed provider merges unchanged', () => {
    const daily = dailyFixture({
      providers: [
        {
          id: 'antigravity',
          success: 4,
          failed: 0,
          total: 4,
          buckets: dailyFixture().buckets.map((bucket, hour) => ({
            ...bucket,
            success: hour === 12 ? 4 : 0,
          })),
        },
      ],
    });

    const rows = mergeDailyProviders(daily, new Map([['antigravity', 3]]));

    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe('antigravity');
    expect(rows[0].credentials).toBe(3);
    expect(rows[0].total).toBe(4);
  });
});
