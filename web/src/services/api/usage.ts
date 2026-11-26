import { apiClient } from './client';
import { computeApiUrl } from '@/utils/connection';

const USAGE_HISTORY_TIMEOUT_MS = 15 * 1000;

export interface UsageHistoryModelRow {
  provider: string;
  model: string;
  requests: number;
  failed: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  costUsd: number;
}

export interface UsageHistoryFamily {
  family: string;
  tokens: number;
  costUsd: number;
}

export interface UsageHistoryTimePoint {
  hour: number;
  requests: number;
  failed: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  families: UsageHistoryFamily[];
}

export interface UsageHistoryTotals {
  requests: number;
  failed: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  costUsd: number;
}

export interface UsageHistory {
  enabled: boolean;
  period: string;
  granularity: 'hourly' | 'daily';
  retentionDays: number;
  // Sequence number of the last live usage event folded into this snapshot
  // (0 when the server never published one). Stream deltas with seq above
  // this watermark are not in the snapshot yet and must be applied on top.
  seq: number;
  totals: UsageHistoryTotals;
  byModel: UsageHistoryModelRow[];
  timeline: UsageHistoryTimePoint[];
}

// One completed request pushed by GET /usage-stream. Carries only the
// counters the aggregates store — no credentials, no request/response
// content, no client key material.
export interface UsageStreamEvent {
  type: 'event';
  seq: number;
  timestamp: number;
  provider: string;
  model: string;
  family: string;
  requests: number;
  failed: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  costUsd: number;
}

interface RawUsageTotals {
  requests?: number;
  failed?: number;
  input_tokens?: number;
  output_tokens?: number;
  cached_tokens?: number;
  total_tokens?: number;
  cost_usd?: number;
}

interface RawUsageModelRow extends RawUsageTotals {
  provider?: string;
  model?: string;
}

interface RawUsageFamily {
  family?: string;
  tokens?: number;
  cost_usd?: number;
}

interface RawUsageTimePoint {
  hour?: number;
  requests?: number;
  failed?: number;
  total_tokens?: number;
  input_tokens?: number;
  output_tokens?: number;
  cost_usd?: number;
  families?: RawUsageFamily[] | null;
}

interface RawUsageHistory {
  enabled?: boolean;
  period?: string;
  granularity?: string;
  retention_days?: number;
  seq?: number;
  totals?: RawUsageTotals;
  by_model?: RawUsageModelRow[] | null;
  timeline?: RawUsageTimePoint[] | null;
}

const num = (value: number | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

function normalizeTotals(raw: RawUsageTotals | undefined): UsageHistoryTotals {
  return {
    requests: num(raw?.requests),
    failed: num(raw?.failed),
    inputTokens: num(raw?.input_tokens),
    outputTokens: num(raw?.output_tokens),
    cachedTokens: num(raw?.cached_tokens),
    totalTokens: num(raw?.total_tokens),
    costUsd: num(raw?.cost_usd),
  };
}

export function normalizeUsageHistory(raw: RawUsageHistory): UsageHistory {
  const byModel = (raw.by_model ?? []).map((row) => ({
    provider: row.provider ?? 'unknown',
    model: row.model ?? 'unknown',
    requests: num(row.requests),
    failed: num(row.failed),
    inputTokens: num(row.input_tokens),
    outputTokens: num(row.output_tokens),
    cachedTokens: num(row.cached_tokens),
    totalTokens: num(row.total_tokens),
    costUsd: num(row.cost_usd),
  }));

  const timeline = (raw.timeline ?? []).map((point) => ({
    hour: num(point.hour),
    requests: num(point.requests),
    failed: num(point.failed),
    totalTokens: num(point.total_tokens),
    inputTokens: num(point.input_tokens),
    outputTokens: num(point.output_tokens),
    costUsd: num(point.cost_usd),
    families: (point.families ?? []).map((family) => ({
      family: family.family ?? 'other',
      tokens: num(family.tokens),
      costUsd: num(family.cost_usd),
    })),
  }));

  return {
    enabled: raw.enabled === true,
    period: typeof raw.period === 'string' && raw.period !== '' ? raw.period : 'all',
    granularity: raw.granularity === 'hourly' ? 'hourly' : 'daily',
    retentionDays: num(raw.retention_days),
    seq: num(raw.seq),
    totals: normalizeTotals(raw.totals),
    byModel,
    timeline,
  };
}

export const usageStreamApi = {
  getStreamUrl: (apiBase: string, period?: string): string => {
    const base = computeApiUrl(apiBase);
    const query = period ? `?period=${encodeURIComponent(period)}` : '';
    const url = new URL(`${base}/usage-stream${query}`, window.location.href);
    return url.toString();
  },
};

export const usageHistoryApi = {
  async get(period?: string): Promise<UsageHistory> {
    const query = period ? `?period=${encodeURIComponent(period)}` : '';
    const raw = await apiClient.get<RawUsageHistory>(`/usage-history${query}`, {
      timeout: USAGE_HISTORY_TIMEOUT_MS,
    });
    return normalizeUsageHistory(raw ?? {});
  },
  clear: () => apiClient.delete('/usage-history'),
};
