/** Adapts XinuGate's usage-history endpoint to the xroute analytics shapes. */

import { usageHistoryApi, type UsageHistory } from '@/services/api/usage';
import type { ChartBucket, DashboardData, RequestDetailItem, StatsData, UsageItem } from './types';
import { modelFamilyName } from './format';

export interface UsagePayload {
  enabled: boolean;
  stats: StatsData;
  chart: ChartBucket[];
  dashboard: DashboardData;
  details: RequestDetailItem[];
  detailsTotal: number;
}

function windowStart(period: string, now: number): number {
  if (period === 'today') {
    const date = new Date(now);
    date.setHours(0, 0, 0, 0);
    return date.getTime();
  }
  if (period === 'all') return 0;
  const match = /^(\d{1,5})([dh])$/.exec(period.trim().toLowerCase());
  const amount = match ? Number(match[1]) : 7;
  const unit = match?.[2] === 'h' ? 3600_000 : 86_400_000;
  return now - amount * unit;
}

const emptyItem = (): UsageItem => ({
  requests: 0,
  promptTokens: 0,
  completionTokens: 0,
  cachedTokens: 0,
  cost: 0,
});

const accumulate = (item: UsageItem, values: Partial<UsageItem>): void => {
  item.requests += values.requests ?? 0;
  item.promptTokens += values.promptTokens ?? 0;
  item.completionTokens += values.completionTokens ?? 0;
  item.cachedTokens += values.cachedTokens ?? 0;
  item.cost += values.cost ?? 0;
};

/** Pure adapter kept separate from I/O so it can be unit-tested. */
export function buildUsagePayload(history: UsageHistory, period: string): UsagePayload {
  const now = Date.now();
  const start = windowStart(period, now);
  const points = history.timeline.filter((point) => point.hour * 1000 >= start);
  const totals = points.reduce(
    (acc, point) => {
      acc.requests += point.requests;
      acc.failed += point.failed;
      acc.promptTokens += point.inputTokens;
      acc.completionTokens += point.outputTokens;
      acc.cachedTokens += 0;
      acc.cost += point.costUsd;
      return acc;
    },
    { requests: 0, failed: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0 }
  );

  const byProvider: Record<string, UsageItem> = {};
  const byModel: Record<string, UsageItem> = {};
  for (const row of history.byModel) {
    const provider = row.provider || 'unknown';
    const values: Partial<UsageItem> = {
      requests: row.requests,
      promptTokens: row.inputTokens,
      completionTokens: row.outputTokens,
      cachedTokens: row.cachedTokens,
      cost: row.costUsd,
    };
    byProvider[provider] ??= emptyItem();
    accumulate(byProvider[provider], values);
    const key = `${row.model} (${provider})`;
    byModel[key] ??= { ...emptyItem(), rawModel: row.model, provider };
    accumulate(byModel[key], values);
  }

  const stats: StatsData = {
    totalRequests: totals.requests,
    totalPromptTokens: totals.promptTokens,
    totalCompletionTokens: totals.completionTokens,
    totalCachedTokens: totals.cachedTokens || history.totals.cachedTokens,
    totalCost: totals.cost,
    byProvider,
    byModel,
    byAccount: {},
    byApiKey: {},
    byEndpoint: {},
    activeRequests: [],
    recentRequests: [],
    pending: 0,
  };

  const familyTotals: Record<string, number> = {};
  for (const row of history.byModel) {
    const family = modelFamilyName(row.model);
    familyTotals[family] = (familyTotals[family] ?? 0) + row.totalTokens;
  }
  const familySum = Object.values(familyTotals).reduce((sum, value) => sum + value, 0);
  const chart: ChartBucket[] = points.map((point) => {
    const byModel: Record<string, number> = {};
    if (familySum > 0 && point.totalTokens > 0) {
      for (const [family, value] of Object.entries(familyTotals)) {
        const share = Math.round((value / familySum) * point.totalTokens);
        if (share > 0) byModel[family] = share;
      }
    }
    const date = new Date(point.hour * 1000);
    const label = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
    return { label, tokens: point.totalTokens, cost: point.costUsd, byModel };
  });

  const dailyMap = new Map<string, { requests: number; tokens: number; cost: number }>();
  for (const point of points) {
    const date = new Date(point.hour * 1000).toISOString().slice(0, 10);
    const bucket = dailyMap.get(date) ?? { requests: 0, tokens: 0, cost: 0 };
    bucket.requests += point.requests;
    bucket.tokens += point.totalTokens;
    bucket.cost += point.costUsd;
    dailyMap.set(date, bucket);
  }
  const daily = [...dailyMap.entries()]
    .map(([date, value]) => ({ date, ...value }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const peak = daily.reduce(
    (best, day) => (day.tokens > best.tokens ? day : best),
    { date: '', tokens: 0, requests: 0, cost: 0 }
  );

  let streak = 0;
  const cursor = new Date();
  cursor.setHours(0, 0, 0, 0);
  const dates = new Set(daily.map((day) => day.date));
  if (!dates.has(cursor.toISOString().slice(0, 10))) cursor.setDate(cursor.getDate() - 1);
  while (dates.has(cursor.toISOString().slice(0, 10))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }

  const modelRows = Object.entries(byModel).map(([key, item]) => ({
    key,
    value: item.promptTokens + item.completionTokens,
  }));
  modelRows.sort((a, b) => b.value - a.value);
  const topModel = modelRows[0];
  const promptTotal = history.totals.inputTokens;
  const dashboard: DashboardData = {
    lifetime: {
      totalRequests: history.totals.requests,
      totalTokens: history.totals.totalTokens,
      peakTokens: peak.tokens,
      peakDate: peak.date,
      currentStreak: streak,
      longestStreak: streak,
      topModel: topModel
        ? {
            model: topModel.value > 0 ? (byModel[topModel.key].rawModel ?? topModel.key) : '—',
            provider: byModel[topModel.key].provider,
            tokens: topModel.value,
          }
        : null,
      cacheHitRate:
        promptTotal > 0 ? Math.round((history.totals.cachedTokens / promptTotal) * 1000) / 10 : null,
    },
    daily,
    nodes: [],
    models: [],
  };

  return { enabled: history.enabled, stats, chart, dashboard, details: [], detailsTotal: 0 };
}

export async function loadUsagePayload(period: string): Promise<UsagePayload> {
  const history = await usageHistoryApi.get();
  return buildUsagePayload(history, period);
}
