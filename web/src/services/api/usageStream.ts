import { computeApiUrl } from '@/utils/connection';

export interface UsageStreamActiveRequest {
  model: string;
  provider: string;
  account: string;
  count: number;
}

export interface UsageStreamRecentRequest {
  timestamp: string;
  model: string;
  provider: string;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  status: string;
}

export interface UsageStreamSnapshot {
  activeRequests: UsageStreamActiveRequest[];
  recentRequests: UsageStreamRecentRequest[];
  errorProvider: string;
}

export const usageStreamApi = {
  getStreamUrl: (apiBase: string): string => {
    const base = computeApiUrl(apiBase);
    const url = new URL(`${base}/usage-stream`, window.location.href);
    return url.toString();
  },
};
