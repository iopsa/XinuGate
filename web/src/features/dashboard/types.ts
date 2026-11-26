import type { RecentRequestBucket } from '@/utils/recentRequests';


export const TRAFFIC_BUCKET_MINUTES = 10;

// Where the traffic numbers came from. 'daily' is the persistent WIB
// calendar-day aggregate (/daily-usage); 'live' is the rolling in-memory
// window (/api-key-usage), kept as a fallback when daily data is unavailable.
export type TrafficSource = 'daily' | 'live';

export interface DailyUsageBucket {
  hour: number;
  label: string;
  success: number;
  failed: number;
}

export interface DailyUsageProvider {
  id: string;
  success: number;
  failed: number;
  total: number;
  buckets: DailyUsageBucket[];
}

export interface DailyUsageResponse {
  enabled: boolean;
  date: string;
  timezone: string;
  total_success: number;
  total_failed: number;
  total: number;
  buckets: DailyUsageBucket[];
  providers: DailyUsageProvider[];
}

export interface TrafficWindow {
  buckets: RecentRequestBucket[];
  totalSuccess: number;
  totalFailure: number;
  total: number;

  successRate: number | null;

  peakTotal: number;

  peakIndex: number;

  windowMinutes: number;

  source: TrafficSource;
}


export interface ProviderTraffic {
  id: string;
  credentials: number;
  success: number;
  failure: number;
  total: number;
  successRate: number | null;
  buckets: RecentRequestBucket[];
}


export interface CredentialHealth {
  total: number;
  active: number;
  disabled: number;
  unavailable: number;

  byType: Array<{ type: string; count: number }>;
}


export interface DashboardCounts {
  managementKeys: number | null;
  providerKeys: number | null;
  credentials: number | null;
  models: number | null;
}
