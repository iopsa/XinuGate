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

// ---------------------------------------------------------------------------
// Usage analytics (GET /v0/management/usage-analytics), the Omniroute-style
// Overview endpoint: one aggregated payload per range instead of the
// bucket timeline above. Field names are snake_case on the wire and
// camelCase here; every field is defensively defaulted so a missing or
// partial payload renders as empty rather than crashing the page.
// ---------------------------------------------------------------------------

export interface UsageAnalyticsSummary {
  totalRequests: number;
  failedRequests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  totalCost: number;
  uniqueModels: number;
  uniqueAccounts: number;
  uniqueApiKeys: number;
  estimated: boolean;
  unknownEvidence: boolean;
  totalCachedInputTokens: number;
  totalCachedInputTokensComplete: boolean;
  firstRequest: string;
  lastRequest: string;
  fastRequests: number;
  standardRequests: number;
  flexRequests: number;
  fastCost: number;
  standardCost: number;
  flexCost: number;
  flexSavings: number;
  flexUsageSavingsTokens: number;
  fastRequestSharePct: number;
}

export interface UsageAnalyticsDailyPoint {
  date: string;
  requests: number;
  promptTokens: number;
  completionTokens: number;
  cost: number;
}

export interface UsageAnalyticsDailyModel {
  date: string;
  tokens: Record<string, number>;
}

export interface UsageAnalyticsModelRow {
  model: string;
  provider: string;
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedTokens: number;
  cost: number;
  pct: number;
}

export interface UsageAnalyticsAccountRow {
  account: string;
  totalTokens: number;
  requests: number;
  cost: number;
}

export interface UsageAnalyticsProviderRow {
  provider: string;
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cost: number;
}

export interface UsageAnalyticsApiKeyRow {
  apiKey: string;
  apiKeyId: string;
  apiKeyName: string;
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cost: number;
}

export interface UsageAnalyticsTierRow {
  serviceTier: string;
  requests: number;
  totalTokens: number;
  cost: number;
  savings: number;
  usageSavingsTokens: number;
}

export interface UsageAnalyticsWeekdayRow {
  day: string;
  avgTokens: number;
  totalTokens: number;
}

export interface UsageAnalytics {
  enabled: boolean;
  range: string;
  retentionDays: number;
  summary: UsageAnalyticsSummary;
  dailyTrend: UsageAnalyticsDailyPoint[];
  dailyByModel: UsageAnalyticsDailyModel[];
  modelNames: string[];
  byModel: UsageAnalyticsModelRow[];
  byAccount: UsageAnalyticsAccountRow[];
  byProvider: UsageAnalyticsProviderRow[];
  byApiKey: UsageAnalyticsApiKeyRow[];
  byServiceTier: UsageAnalyticsTierRow[];
  activityMap: Record<string, number>;
  weeklyPattern: UsageAnalyticsWeekdayRow[];
}

export interface UsageProviderDateRow {
  date: string;
  provider: string;
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

interface RawUsageAnalyticsSummary {
  total_requests?: number;
  failed_requests?: number;
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  total_cost?: number;
  unique_models?: number;
  unique_accounts?: number;
  unique_api_keys?: number;
  estimated?: boolean;
  unknown_evidence?: boolean;
  total_cached_input_tokens?: number;
  total_cached_input_tokens_complete?: boolean;
  first_request?: string;
  last_request?: string;
  fast_requests?: number;
  standard_requests?: number;
  flex_requests?: number;
  fast_cost?: number;
  standard_cost?: number;
  flex_cost?: number;
  flex_savings?: number;
  flex_usage_savings_tokens?: number;
  fast_request_share_pct?: number;
}

interface RawUsageAnalytics {
  enabled?: boolean;
  range?: string;
  retention_days?: number;
  summary?: RawUsageAnalyticsSummary;
  daily_trend?:
    | {
        date?: string;
        requests?: number;
        prompt_tokens?: number;
        completion_tokens?: number;
        cost?: number;
      }[]
    | null;
  daily_by_model?: Record<string, unknown>[] | null;
  model_names?: string[] | null;
  by_model?:
    | {
        model?: string;
        provider?: string;
        requests?: number;
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        cached_tokens?: number;
        cost?: number;
        pct?: number;
      }[]
    | null;
  by_account?:
    | {
        account?: string;
        total_tokens?: number;
        requests?: number;
        cost?: number;
      }[]
    | null;
  by_provider?:
    | {
        provider?: string;
        requests?: number;
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        cost?: number;
      }[]
    | null;
  by_api_key?:
    | {
        api_key?: string;
        api_key_id?: string;
        api_key_name?: string;
        requests?: number;
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        cost?: number;
      }[]
    | null;
  by_service_tier?:
    | {
        service_tier?: string;
        requests?: number;
        total_tokens?: number;
        cost?: number;
        savings?: number;
        usage_savings_tokens?: number;
      }[]
    | null;
  activity_map?: Record<string, number> | null;
  weekly_pattern?: { day?: string; avg_tokens?: number; total_tokens?: number }[] | null;
}

const bool = (value: boolean | undefined): boolean => value === true;
const str = (value: string | undefined, fallback = ''): string =>
  typeof value === 'string' ? value : fallback;

function normalizeAnalyticsSummary(
  raw: RawUsageAnalyticsSummary | undefined
): UsageAnalyticsSummary {
  return {
    totalRequests: num(raw?.total_requests),
    failedRequests: num(raw?.failed_requests),
    promptTokens: num(raw?.prompt_tokens),
    completionTokens: num(raw?.completion_tokens),
    totalTokens: num(raw?.total_tokens),
    totalCost: num(raw?.total_cost),
    uniqueModels: num(raw?.unique_models),
    uniqueAccounts: num(raw?.unique_accounts),
    uniqueApiKeys: num(raw?.unique_api_keys),
    estimated: bool(raw?.estimated),
    unknownEvidence: bool(raw?.unknown_evidence),
    totalCachedInputTokens: num(raw?.total_cached_input_tokens),
    totalCachedInputTokensComplete: raw?.total_cached_input_tokens_complete !== false,
    firstRequest: str(raw?.first_request),
    lastRequest: str(raw?.last_request),
    fastRequests: num(raw?.fast_requests),
    standardRequests: num(raw?.standard_requests),
    flexRequests: num(raw?.flex_requests),
    fastCost: num(raw?.fast_cost),
    standardCost: num(raw?.standard_cost),
    flexCost: num(raw?.flex_cost),
    flexSavings: num(raw?.flex_savings),
    flexUsageSavingsTokens: num(raw?.flex_usage_savings_tokens),
    fastRequestSharePct: num(raw?.fast_request_share_pct),
  };
}

export function normalizeUsageAnalytics(raw: RawUsageAnalytics): UsageAnalytics {
  return {
    enabled: raw.enabled === true,
    range: str(raw.range, '30d'),
    retentionDays: num(raw.retention_days),
    summary: normalizeAnalyticsSummary(raw.summary),
    dailyTrend: (raw.daily_trend ?? []).map((point) => ({
      date: str(point.date),
      requests: num(point.requests),
      promptTokens: num(point.prompt_tokens),
      completionTokens: num(point.completion_tokens),
      cost: num(point.cost),
    })),
    dailyByModel: (raw.daily_by_model ?? []).map((entry) => {
      const tokens: Record<string, number> = {};
      for (const [key, value] of Object.entries(entry)) {
        if (key !== 'date' && typeof value === 'number' && Number.isFinite(value)) {
          tokens[key] = value;
        }
      }
      return { date: str(entry.date as string | undefined), tokens };
    }),
    modelNames: (raw.model_names ?? []).filter((name) => typeof name === 'string'),
    byModel: (raw.by_model ?? []).map((row) => ({
      model: str(row.model, 'unknown'),
      provider: str(row.provider, 'unknown'),
      requests: num(row.requests),
      promptTokens: num(row.prompt_tokens),
      completionTokens: num(row.completion_tokens),
      totalTokens: num(row.total_tokens),
      cachedTokens: num(row.cached_tokens),
      cost: num(row.cost),
      pct: num(row.pct),
    })),
    byAccount: (raw.by_account ?? []).map((row) => ({
      account: str(row.account, 'unknown'),
      totalTokens: num(row.total_tokens),
      requests: num(row.requests),
      cost: num(row.cost),
    })),
    byProvider: (raw.by_provider ?? []).map((row) => ({
      provider: str(row.provider, 'unknown'),
      requests: num(row.requests),
      promptTokens: num(row.prompt_tokens),
      completionTokens: num(row.completion_tokens),
      totalTokens: num(row.total_tokens),
      cost: num(row.cost),
    })),
    byApiKey: (raw.by_api_key ?? []).map((row) => ({
      apiKey: str(row.api_key, '(none)'),
      apiKeyId: str(row.api_key_id),
      apiKeyName: str(row.api_key_name),
      requests: num(row.requests),
      promptTokens: num(row.prompt_tokens),
      completionTokens: num(row.completion_tokens),
      totalTokens: num(row.total_tokens),
      cost: num(row.cost),
    })),
    byServiceTier: (raw.by_service_tier ?? []).map((row) => ({
      serviceTier: str(row.service_tier, 'standard'),
      requests: num(row.requests),
      totalTokens: num(row.total_tokens),
      cost: num(row.cost),
      savings: num(row.savings),
      usageSavingsTokens: num(row.usage_savings_tokens),
    })),
    activityMap: raw.activity_map ?? {},
    weeklyPattern: (raw.weekly_pattern ?? []).map((row) => ({
      day: str(row.day),
      avgTokens: num(row.avg_tokens),
      totalTokens: num(row.total_tokens),
    })),
  };
}

export interface UsageAnalyticsQuery {
  range: string;
  startDate?: string;
  endDate?: string;
  apiKeyIds?: string[];
}

export const usageAnalyticsApi = {
  async get(query: UsageAnalyticsQuery): Promise<UsageAnalytics> {
    const params = new URLSearchParams();
    params.set('range', query.range);
    if (query.range === 'custom') {
      if (query.startDate) params.set('startDate', query.startDate);
      if (query.endDate) params.set('endDate', query.endDate);
    }
    if (query.apiKeyIds && query.apiKeyIds.length > 0) {
      params.set('apiKeyIds', query.apiKeyIds.join(','));
    }
    const raw = await apiClient.get<RawUsageAnalytics>(`/usage-analytics?${params.toString()}`, {
      timeout: USAGE_HISTORY_TIMEOUT_MS,
    });
    return normalizeUsageAnalytics(raw ?? {});
  },
  async getProviderDate(query: {
    range?: string;
    date?: string;
    startDate?: string;
    endDate?: string;
  }): Promise<UsageProviderDateRow[]> {
    const params = new URLSearchParams();
    if (query.date) {
      params.set('date', query.date);
    } else if (query.range) {
      params.set('range', query.range);
      if (query.range === 'custom') {
        if (query.startDate) params.set('startDate', query.startDate);
        if (query.endDate) params.set('endDate', query.endDate);
      }
    }
    const raw = await apiClient.get<{
      rows?: {
        date?: string;
        provider?: string;
        requests?: number;
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
      }[];
    }>(`/usage-requests-by-provider-date?${params.toString()}`, {
      timeout: USAGE_HISTORY_TIMEOUT_MS,
    });
    return (raw?.rows ?? []).map((row) => ({
      date: str(row.date),
      provider: str(row.provider, 'unknown'),
      requests: num(row.requests),
      promptTokens: num(row.prompt_tokens),
      completionTokens: num(row.completion_tokens),
      totalTokens: num(row.total_tokens),
    }));
  },
};
