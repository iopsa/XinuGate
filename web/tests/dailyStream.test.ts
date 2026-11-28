import { describe, expect, test } from 'bun:test';
import {
  applyDailyDelta,
  reapplyDailyDeltas,
  wibDateString,
  wibHourOfDay,
} from '../src/features/dashboard/dailyTraffic';
import type { DailyUsageResponse } from '../src/features/dashboard/types';
import type { UsageStreamEvent } from '../src/services/api/usage';

// 2026-11-25 00:00 WIB (17:00 UTC 2026-11-24).
const DAY_START = 1795539600;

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
    total_success: 100,
    total_failed: 5,
    total: 105,
    buckets,
    providers: [],
    ...overrides,
  };
}

function providerFixture(
  id: string,
  hour: number,
  success: number,
  failed: number,
): DailyUsageResponse['providers'][number] {
  const buckets = Array.from({ length: 24 }, (_, h) => ({
    hour: h,
    label: `${String(h).padStart(2, '0')}:00`,
    success: 0,
    failed: 0,
  }));
  buckets[hour] = { ...buckets[hour], success, failed };
  return { id, success, failed, total: success + failed, buckets };
}

function eventFixture(overrides: Partial<UsageStreamEvent> = {}): UsageStreamEvent {
  return {
    type: 'event',
    seq: 1,
    timestamp: DAY_START + 23 * 3600 + 1800, // 23:30 WIB
    provider: 'nous',
    model: 'tencent/hy4-flash:free',
    family: 'hy4',
    requests: 1,
    failed: 0,
    inputTokens: 31,
    outputTokens: 16,
    cachedTokens: 0,
    totalTokens: 47,
    costUsd: 0,
    ...overrides,
  };
}

describe('wibDateString / wibHourOfDay', () => {
  test('midnight WIB is the day boundary, not midnight UTC', () => {
    expect(wibDateString(DAY_START)).toBe('2026-11-25');
    expect(wibDateString(DAY_START - 1)).toBe('2026-11-24');
    expect(wibDateString(DAY_START + 86399)).toBe('2026-11-25');
    expect(wibDateString(DAY_START + 86400)).toBe('2026-11-26');
  });

  test('hour of day is the WIB hour', () => {
    expect(wibHourOfDay(DAY_START)).toBe(0);
    expect(wibHourOfDay(DAY_START + 3599)).toBe(0);
    expect(wibHourOfDay(DAY_START + 3600)).toBe(1);
    expect(wibHourOfDay(DAY_START + 23 * 3600)).toBe(23);
    expect(wibHourOfDay(DAY_START + 86399)).toBe(23);
  });
});

describe('applyDailyDelta', () => {
  test('increments hero totals and the current-hour bucket', () => {
    const daily = dailyFixture();
    const next = applyDailyDelta(daily, eventFixture());

    expect(next.total_success).toBe(101);
    expect(next.total_failed).toBe(5);
    expect(next.total).toBe(106);
    expect(next.buckets[23]).toEqual({ hour: 23, label: '23:00', success: 1, failed: 0, input_tokens: 31, output_tokens: 16, total_tokens: 47, cost_usd: 0 });
    expect(next.buckets[8]).toEqual({ hour: 8, label: '08:00', success: 0, failed: 0 });
    expect(next.total_input_tokens).toBe(31);
    expect(next.total_output_tokens).toBe(16);
    expect(next.total_tokens).toBe(47);
    expect(next.total_cost_usd).toBe(0);
    // Input is not mutated.
    expect(daily.total).toBe(105);
    expect(daily.buckets[23].success).toBe(0);
  });

  test('a late event for an earlier hour today updates that hour bucket', () => {
    const daily = dailyFixture();
    const next = applyDailyDelta(
      daily,
      eventFixture({ timestamp: DAY_START + 8 * 3600 + 900, seq: 2 }),
    );

    expect(next.buckets[8]).toEqual({ hour: 8, label: '08:00', success: 1, failed: 0, input_tokens: 31, output_tokens: 16, total_tokens: 47, cost_usd: 0 });
    expect(next.buckets[23].success).toBe(0);
    expect(next.total).toBe(106);
  });

  test('matches a provider row by canonical id (raw daily id vs stream id)', () => {
    const daily = dailyFixture({
      providers: [providerFixture('openai-compatible-nous', 23, 10, 1)],
    });
    const next = applyDailyDelta(daily, eventFixture());

    expect(next.providers).toHaveLength(1);
    expect(next.providers[0].id).toBe('openai-compatible-nous');
    expect(next.providers[0].success).toBe(11);
    expect(next.providers[0].failed).toBe(1);
    expect(next.providers[0].total).toBe(12);
    expect(next.providers[0].buckets[23]).toEqual({
      hour: 23,
      label: '23:00',
      success: 11,
      failed: 1,
      input_tokens: 31, output_tokens: 16, total_tokens: 47, cost_usd: 0,
    });
    expect(next.providers[0].input_tokens).toBe(31);
    expect(next.providers[0].output_tokens).toBe(16);
    expect(next.providers[0].total_tokens).toBe(47);
    expect(next.providers[0].cost_usd).toBe(0);
  });

  test('creates a provider row when the snapshot has none for it', () => {
    const daily = dailyFixture();
    const next = applyDailyDelta(daily, eventFixture());

    expect(next.providers).toHaveLength(1);
    expect(next.providers[0].id).toBe('nous');
    expect(next.providers[0].success).toBe(1);
    expect(next.providers[0].failed).toBe(0);
    expect(next.providers[0].total).toBe(1);
    expect(next.providers[0].buckets).toHaveLength(24);
    expect(next.providers[0].buckets[23].success).toBe(1);
    expect(next.providers[0].buckets[0]).toEqual({
      hour: 0,
      label: '00:00',
      success: 0,
      failed: 0,
      input_tokens: 0,
      output_tokens: 0,
      total_tokens: 0,
      cost_usd: 0,
    });
  });

  test('a failed event adds to failed, not success', () => {
    const daily = dailyFixture({
      providers: [providerFixture('openai-compatible-nous', 23, 10, 1)],
    });
    const next = applyDailyDelta(daily, eventFixture({ failed: 1, seq: 3 }));

    expect(next.total_success).toBe(100);
    expect(next.total_failed).toBe(6);
    expect(next.total).toBe(106);
    expect(next.buckets[23]).toEqual({ hour: 23, label: '23:00', success: 0, failed: 1, input_tokens: 31, output_tokens: 16, total_tokens: 47, cost_usd: 0 });
    expect(next.providers[0].success).toBe(10);
    expect(next.providers[0].failed).toBe(2);
    expect(next.providers[0].total).toBe(12);
  });

  test('refuses an event from a different WIB day (midnight crossed)', () => {
    const daily = dailyFixture();
    const next = applyDailyDelta(
      daily,
      eventFixture({ timestamp: DAY_START - 3600, seq: 9 }),
    );

    expect(next).toBe(daily);
    expect(next.total).toBe(105);
  });
});

describe('reapplyDailyDeltas', () => {
  test('applies only events newer than the watermark, in seq order', () => {
    const daily = dailyFixture();
    const events = [
      eventFixture({ seq: 5, timestamp: DAY_START + 3600 }),
      eventFixture({ seq: 3, timestamp: DAY_START + 1800 }),
      eventFixture({ seq: 4, timestamp: DAY_START + 2700 }),
    ];
    const next = reapplyDailyDeltas(daily, events, 3);

    expect(next.total).toBe(107);
    expect(next.total_success).toBe(102);
    expect(next.buckets[0].success).toBe(1);
    expect(next.buckets[1].success).toBe(1);
  });

  test('skips events from another WIB day even when newer than the watermark', () => {
    const daily = dailyFixture();
    const events = [
      eventFixture({ seq: 6, timestamp: DAY_START - 60 }),
      eventFixture({ seq: 7, timestamp: DAY_START + 60 }),
    ];
    const next = reapplyDailyDeltas(daily, events, 5);

    expect(next.total).toBe(106);
    expect(next.buckets[0].success).toBe(1);
  });

  test('no double-count across a poll boundary', () => {
    // The poll snapshot already contains event seq 5 (total 11 in the
    // snapshot); the buffer holds seq 5 and seq 6. Only seq 6 is applied.
    const snapshot = dailyFixture({ total_success: 11, total_failed: 0, total: 11 });
    const buffered = [
      eventFixture({ seq: 5, timestamp: DAY_START + 300 }),
      eventFixture({ seq: 6, timestamp: DAY_START + 600 }),
    ];
    const next = reapplyDailyDeltas(snapshot, buffered, 5);

    expect(next.total).toBe(12);
    expect(next.total_success).toBe(12);
    expect(next.buckets[0].success).toBe(1);
  });
});
