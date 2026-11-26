import { describe, expect, test } from 'bun:test';
import type { UsageHistory } from '../src/services/api/usage';
import {
  applyUsageDelta,
  canonicalProviderId,
  parseUsageStreamEvent,
  reapplyUsageDeltas,
} from '../src/features/usage/usageView';
import type { UsageStreamEvent } from '../src/services/api/usage';

function baseUsage(overrides: Partial<UsageHistory> = {}): UsageHistory {
  return {
    enabled: true,
    period: '24h',
    granularity: 'hourly',
    retentionDays: 90,
    seq: 10,
    totals: {
      requests: 100,
      failed: 2,
      inputTokens: 1000,
      outputTokens: 500,
      cachedTokens: 400,
      totalTokens: 1500,
      costUsd: 0.5,
    },
    byModel: [
      {
        provider: 'openai-compatible-nous',
        model: 'nous/deepseek-v3.2',
        requests: 100,
        failed: 2,
        inputTokens: 1000,
        outputTokens: 500,
        cachedTokens: 400,
        totalTokens: 1500,
        costUsd: 0.5,
      },
    ],
    timeline: [
      {
        hour: 1795572000, // 2026-11-25 02:00 UTC
        requests: 100,
        failed: 2,
        totalTokens: 1500,
        inputTokens: 1000,
        outputTokens: 500,
        costUsd: 0.5,
        families: [{ family: 'deepseek', tokens: 1500, costUsd: 0.5 }],
      },
    ],
    ...overrides,
  };
}

function makeEvent(overrides: Partial<UsageStreamEvent> = {}): UsageStreamEvent {
  return {
    type: 'event',
    seq: 11,
    timestamp: 1795572000 + 1800, // same hour, 02:30 UTC
    provider: 'nous',
    model: 'nous/deepseek-v3.2',
    family: 'deepseek',
    requests: 1,
    failed: 0,
    inputTokens: 250,
    outputTokens: 125,
    cachedTokens: 100,
    totalTokens: 375,
    costUsd: 0.1,
    ...overrides,
  };
}

describe('canonicalProviderId', () => {
  test('strips one openai-compatible- prefix and lowercases', () => {
    expect(canonicalProviderId('openai-compatible-nous')).toBe('nous');
    expect(canonicalProviderId('OpenAI-Compatible-Nous')).toBe('nous');
    expect(canonicalProviderId('openai-compatible-openai-compatible-x')).toBe('openai-compatible-x');
    expect(canonicalProviderId('antigravity')).toBe('antigravity');
  });
});

describe('parseUsageStreamEvent', () => {
  test('accepts a well-formed event', () => {
    const event = parseUsageStreamEvent({
      type: 'event',
      seq: 11,
      timestamp: 1795573800,
      provider: 'nous',
      model: 'nous/deepseek-v3.2',
      family: 'deepseek',
      requests: 1,
      failed: 0,
      input_tokens: 250,
      output_tokens: 125,
      cached_tokens: 100,
      total_tokens: 375,
      cost_usd: 0.1,
    });
    expect(event).toEqual(makeEvent());
  });

  test('rejects snapshots, malformed payloads and wrong types', () => {
    expect(parseUsageStreamEvent({ type: 'snapshot', seq: 11, totals: {} })).toBeNull();
    expect(parseUsageStreamEvent(null)).toBeNull();
    expect(parseUsageStreamEvent('data: {}')).toBeNull();
    expect(parseUsageStreamEvent({ type: 'event', seq: '11' })).toBeNull();
    expect(parseUsageStreamEvent({ ...makeEvent(), provider: '' })).toBeNull();
    expect(parseUsageStreamEvent({ ...makeEvent(), cost_usd: Number.NaN })).toBeNull();
  });

  test('defaults a missing family to other', () => {
    const raw = {
      type: 'event',
      seq: 11,
      timestamp: 1795573800,
      provider: 'nous',
      model: 'nous/deepseek-v3.2',
      requests: 1,
      failed: 0,
      input_tokens: 250,
      output_tokens: 125,
      cached_tokens: 100,
      total_tokens: 375,
      cost_usd: 0.1,
    };
    expect(parseUsageStreamEvent(raw)?.family).toBe('other');
  });
});

describe('applyUsageDelta', () => {
  test('increments totals and the matching by-model row (canonical provider)', () => {
    const next = applyUsageDelta(baseUsage(), makeEvent());
    expect(next.totals.requests).toBe(101);
    expect(next.totals.failed).toBe(2);
    expect(next.totals.inputTokens).toBe(1250);
    expect(next.totals.outputTokens).toBe(625);
    expect(next.totals.cachedTokens).toBe(500);
    expect(next.totals.totalTokens).toBe(1875);
    expect(next.totals.costUsd).toBeCloseTo(0.6);
    expect(next.byModel).toHaveLength(1);
    expect(next.byModel[0].requests).toBe(101);
    expect(next.byModel[0].totalTokens).toBe(1875);
    // The original snapshot is untouched (pure function).
    expect(baseUsage().totals.requests).toBe(100);
  });

  test('counts a failed event in failed and requests', () => {
    const next = applyUsageDelta(baseUsage(), makeEvent({ failed: 1, outputTokens: 0, totalTokens: 250 }));
    expect(next.totals.requests).toBe(101);
    expect(next.totals.failed).toBe(3);
    expect(next.byModel[0].failed).toBe(3);
  });

  test('appends a new by-model row for an unseen model', () => {
    const next = applyUsageDelta(
      baseUsage(),
      makeEvent({ provider: 'nous', model: 'nous/qwen3-235b', family: 'qwen' })
    );
    expect(next.byModel).toHaveLength(2);
    const row = next.byModel[1];
    expect(row.provider).toBe('nous');
    expect(row.model).toBe('nous/qwen3-235b');
    expect(row.requests).toBe(1);
  });

  test('updates the current timeline bucket and its family', () => {
    const next = applyUsageDelta(baseUsage(), makeEvent());
    expect(next.timeline).toHaveLength(1);
    const point = next.timeline[0];
    expect(point.hour).toBe(1795572000);
    expect(point.requests).toBe(101);
    expect(point.totalTokens).toBe(1875);
    expect(point.families).toHaveLength(1);
    expect(point.families[0]).toEqual({ family: 'deepseek', tokens: 1875, costUsd: 0.6 });
  });

  test('appends a new timeline point when the hour rolls over', () => {
    const next = applyUsageDelta(baseUsage(), makeEvent({ timestamp: 1795575600 })); // 03:00 UTC
    expect(next.timeline).toHaveLength(2);
    expect(next.timeline[1].hour).toBe(1795575600);
    expect(next.timeline[1].requests).toBe(1);
    expect(next.timeline[1].families).toEqual([{ family: 'deepseek', tokens: 375, costUsd: 0.1 }]);
    // Totals still count the new request even though the bucket changed.
    expect(next.totals.requests).toBe(101);
  });

  test('leaves the chart alone for a late event but still counts its totals', () => {
    const next = applyUsageDelta(baseUsage(), makeEvent({ timestamp: 1795572000 - 3600 })); // 01:00 UTC
    expect(next.timeline).toHaveLength(1);
    expect(next.timeline[0].requests).toBe(100);
    expect(next.totals.requests).toBe(101);
  });

  test('folds a new family into the current bucket', () => {
    const next = applyUsageDelta(
      baseUsage(),
      makeEvent({ model: 'nous/qwen3-235b', family: 'qwen' })
    );
    expect(next.timeline[0].families).toHaveLength(2);
    expect(next.timeline[0].families[1]).toEqual({ family: 'qwen', tokens: 375, costUsd: 0.1 });
  });

  test('uses UTC-day buckets for daily granularity', () => {
    const daily = baseUsage({
      period: '7d',
      granularity: 'daily',
      timeline: [
        {
          hour: 1795564800, // 2026-11-25 00:00 UTC
          requests: 100,
          failed: 2,
          totalTokens: 1500,
          inputTokens: 1000,
          outputTokens: 500,
          costUsd: 0.5,
          families: [{ family: 'deepseek', tokens: 1500, costUsd: 0.5 }],
        },
      ],
    });
    const sameDay = applyUsageDelta(daily, makeEvent({ timestamp: 1795573800 }));
    expect(sameDay.timeline).toHaveLength(1);
    expect(sameDay.timeline[0].requests).toBe(101);
    const nextDay = applyUsageDelta(daily, makeEvent({ timestamp: 1795651200 })); // 2026-11-26 00:00 UTC
    expect(nextDay.timeline).toHaveLength(2);
    expect(nextDay.timeline[1].hour).toBe(1795651200);
  });
});

describe('reapplyUsageDeltas', () => {
  test('applies only events newer than the watermark, in seq order', () => {
    const usage = baseUsage();
    const events = [
      makeEvent({ seq: 9 }),
      makeEvent({ seq: 10 }),
      makeEvent({ seq: 12 }),
      makeEvent({ seq: 11 }),
    ];
    const next = reapplyUsageDeltas(usage, events, 10);
    // Only seq 11 and 12 apply, in that order: +2 requests.
    expect(next.totals.requests).toBe(102);
    expect(next.byModel[0].requests).toBe(102);
  });

  test('a poll snapshot that already contains a delta does not double count it', () => {
    // The client applied event seq 11 to the old snapshot (101 requests).
    const displayed = applyUsageDelta(baseUsage(), makeEvent({ seq: 11 }));
    expect(displayed.totals.requests).toBe(101);
    // The next poll returns a snapshot that already includes that request
    // (watermark seq 11) — re-applying the buffered delta must be a no-op.
    const pollResult = baseUsage({ seq: 11 });
    pollResult.totals.requests = 101;
    pollResult.byModel[0].requests = 101;
    const next = reapplyUsageDeltas(pollResult, [makeEvent({ seq: 11 })], pollResult.seq);
    expect(next.totals.requests).toBe(101);
    expect(next.byModel[0].requests).toBe(101);
  });

  test('an event published after the poll snapshot is applied on top', () => {
    const pollResult = baseUsage({ seq: 11 });
    const next = reapplyUsageDeltas(pollResult, [makeEvent({ seq: 12 })], pollResult.seq);
    expect(next.totals.requests).toBe(101);
  });
});
