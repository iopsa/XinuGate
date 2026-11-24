import { describe, expect, test } from 'bun:test';
import type { UsageHistory } from '@/services/api/usage';
import { buildUsagePayload } from '@/features/usage/xroute/api';

// Timestamps are one week old so the "today" window deterministically excludes them.
const oldHour = Math.floor((Date.now() - 7 * 86_400_000) / 3_600_000) * 3_600;

const history: UsageHistory = {
  enabled: true,
  totals: {
    requests: 30,
    failed: 3,
    inputTokens: 210,
    outputTokens: 90,
    cachedTokens: 60,
    totalTokens: 300,
    costUsd: 2,
  },
  byModel: [
    {
      provider: 'openai',
      model: 'gpt-4o',
      requests: 20,
      failed: 1,
      inputTokens: 150,
      outputTokens: 60,
      cachedTokens: 40,
      totalTokens: 210,
      costUsd: 1.5,
    },
    {
      provider: 'anthropic',
      model: 'claude-3-5-sonnet',
      requests: 10,
      failed: 2,
      inputTokens: 60,
      outputTokens: 30,
      cachedTokens: 20,
      totalTokens: 90,
      costUsd: 0.5,
    },
  ],
  timeline: [
    { hour: oldHour, requests: 10, failed: 1, totalTokens: 100, inputTokens: 70, outputTokens: 30, costUsd: 0.5 },
    { hour: oldHour + 3600, requests: 20, failed: 2, totalTokens: 200, inputTokens: 140, outputTokens: 60, costUsd: 1.5 },
  ],
};

describe('xroute usage adapter', () => {
  test('all-time window aggregates totals and both breakdown maps', () => {
    const payload = buildUsagePayload(history, 'all');
    expect(payload.stats.totalRequests).toBe(30);
    expect(payload.stats.totalPromptTokens).toBe(210);
    expect(payload.stats.totalCompletionTokens).toBe(90);
    expect(payload.stats.totalCost).toBe(2);
    expect(Object.keys(payload.stats.byProvider ?? {}).sort()).toEqual(['anthropic', 'openai']);
    expect(payload.stats.byProvider?.openai?.requests).toBe(20);
    expect(payload.stats.byModel?.['gpt-4o (openai)']?.cost).toBe(1.5);
  });

  test('today window excludes points outside the day', () => {
    const payload = buildUsagePayload(history, 'today');
    expect(payload.stats.totalRequests).toBe(0);
    expect(payload.chart).toHaveLength(0);
  });

  test('dashboard lifetime data comes from the full history, not the window', () => {
    const payload = buildUsagePayload(history, 'today');
    expect(payload.dashboard.lifetime.totalRequests).toBe(30);
    expect(payload.dashboard.lifetime.totalTokens).toBe(300);
    expect(payload.dashboard.lifetime.topModel?.model).toBe('gpt-4o');
    expect(payload.dashboard.lifetime.cacheHitRate).toBeCloseTo(28.6, 1);
  });

  test('chart points carry hourly labels and model-family splits', () => {
    const payload = buildUsagePayload(history, 'all');
    expect(payload.chart).toHaveLength(2);
    expect(payload.chart[0]?.label).toMatch(/^\d\d:\d\d$/);
    const familyTotal = Object.values(payload.chart[0]?.byModel ?? {}).reduce((sum, value) => sum + value, 0);
    expect(familyTotal).toBeGreaterThan(0);
  });
});
