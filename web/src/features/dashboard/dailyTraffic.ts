import type {
  DailyUsageBucket,
  DailyUsageProvider,
  DailyUsageResponse,
  ProviderTraffic,
  TrafficWindow,
} from './types';
import type { RecentRequestBucket } from '@/utils/recentRequests';
import type { UsageStreamEvent } from '@/services/api/usage';

export const DAILY_WINDOW_MINUTES = 24 * 60;

const DAILY_BUCKET_COUNT = 24;

function dailyBucketToRecent(bucket: DailyUsageBucket): RecentRequestBucket {
  const nextHour = (bucket.hour + 1) % DAILY_BUCKET_COUNT;
  const endLabel = `${String(nextHour).padStart(2, '0')}:00`;
  return {
    time: `${bucket.label}-${endLabel}`,
    success: bucket.success,
    failed: bucket.failed,
  };
}

function emptyRecentBuckets(): RecentRequestBucket[] {
  return Array.from({ length: DAILY_BUCKET_COUNT }, (_, hour) => {
    const nextHour = (hour + 1) % DAILY_BUCKET_COUNT;
    return {
      time: `${String(hour).padStart(2, '0')}:00-${String(nextHour).padStart(2, '0')}:00`,
      success: 0,
      failed: 0,
    };
  });
}

function summarizeBuckets(
  buckets: RecentRequestBucket[],
): Pick<TrafficWindow, 'totalSuccess' | 'totalFailure' | 'total' | 'successRate' | 'peakTotal' | 'peakIndex'> {
  let totalSuccess = 0;
  let totalFailure = 0;
  let peakTotal = 0;
  let peakIndex = -1;

  buckets.forEach((bucket, index) => {
    const bucketTotal = bucket.success + bucket.failed;
    totalSuccess += bucket.success;
    totalFailure += bucket.failed;
    if (bucketTotal > peakTotal) {
      peakTotal = bucketTotal;
      peakIndex = index;
    }
  });

  const total = totalSuccess + totalFailure;
  return {
    totalSuccess,
    totalFailure,
    total,
    successRate: total > 0 ? (totalSuccess / total) * 100 : null,
    peakTotal,
    peakIndex,
  };
}

/**
 * Converts one WIB calendar day from /daily-usage into the TrafficWindow
 * shape the dashboard already renders: 24 hourly columns, success stacked
 * under failure, with the same totals and peak the rolling window had.
 */
export function dailyUsageToTrafficWindow(daily: DailyUsageResponse): TrafficWindow {
  const buckets = daily.buckets.map(dailyBucketToRecent);
  return {
    buckets,
    ...summarizeBuckets(buckets),
    windowMinutes: DAILY_WINDOW_MINUTES,
    source: 'daily',
  };
}

// Provider ids arrive in two different shapes from the two sources this
// merge joins: the daily-usage endpoint reports the raw usage_history
// provider column (`openai-compatible-nous`), while the live credential
// counts are keyed by the /api-key-usage provider id (the lowercased compat
// name, `nous`). Matching on the raw strings would list the same provider
// twice (one row with requests but no credentials, one with credentials but
// no requests), and both rows render as "Nous". Canonicalize both sides to
// the short lowercase name so they join into a single row.
const OPENAI_COMPAT_PREFIX = 'openai-compatible-';

function canonicalProviderId(id: string): string {
  const lower = id.trim().toLowerCase();
  return lower.startsWith(OPENAI_COMPAT_PREFIX)
    ? lower.slice(OPENAI_COMPAT_PREFIX.length)
    : lower;
}

/**
 * Merges the per-provider daily buckets with the live credential counts.
 * Providers are the union of both sides: a provider with credentials but no
 * requests today still shows (24 zero buckets), and a provider with requests
 * but no live credential entry shows with zero credentials.
 */
export function mergeDailyProviders(
  daily: DailyUsageResponse,
  credentialCounts: Map<string, number>,
): ProviderTraffic[] {
  const dailyById = new Map<string, DailyUsageProvider>();
  daily.providers.forEach((provider) => {
    dailyById.set(canonicalProviderId(provider.id), provider);
  });
  const credentialsById = new Map<string, number>();
  credentialCounts.forEach((count, id) => {
    const key = canonicalProviderId(id);
    credentialsById.set(key, (credentialsById.get(key) ?? 0) + count);
  });
  const ids = new Set<string>([...dailyById.keys(), ...credentialsById.keys()]);

  return Array.from(ids)
    .map((id) => {
      const provider = dailyById.get(id);
      // A provider with credentials but no requests today still gets 24
      // zero buckets so its sparkline and row render like the others.
      const buckets = provider ? provider.buckets.map(dailyBucketToRecent) : emptyRecentBuckets();
      const summary = summarizeBuckets(buckets);
      return {
        id,
        credentials: credentialsById.get(id) ?? 0,
        success: summary.totalSuccess,
        failure: summary.totalFailure,
        total: summary.total,
        successRate: summary.successRate,
        buckets,
      } satisfies ProviderTraffic;
    })
    .sort(
      (a, b) => b.total - a.total || b.credentials - a.credentials || a.id.localeCompare(b.id),
    );
}

// ---------------------------------------------------------------------------
// Live stream merge (SSE deltas from GET /usage-stream, applied to the WIB
// calendar day). Mirrors the Usage page merge (usageView.ts) but over the
// daily shape: totals, the matching WIB hour bucket and the matching
// provider row. The daily endpoint carries no token/cost fields and the
// dashboard displays none, so the merge moves exactly the counters the
// daily model holds (requests / failed / success).
// ---------------------------------------------------------------------------

// WIB is UTC+7 with no daylight saving, so a fixed offset is exact — the
// same zone the backend uses for the daily day boundary.
const WIB_OFFSET_SECONDS = 7 * 3600;

export function wibDateString(timestamp: number): string {
  return new Date((timestamp + WIB_OFFSET_SECONDS) * 1000).toISOString().slice(0, 10);
}

export function wibHourOfDay(timestamp: number): number {
  return Math.floor((((timestamp + WIB_OFFSET_SECONDS) % 86400) + 86400) % 86400 / 3600);
}

// WIB clock for one Unix timestamp (UTC seconds): "HH.MM". Same fixed
// +7 offset as wibDateString — WIB has no daylight saving.
export function wibTimeString(timestamp: number): string {
  return new Date((timestamp + WIB_OFFSET_SECONDS) * 1000)
    .toISOString()
    .slice(11, 16)
    .replace(':', '.');
}

// Rolling recent-requests list for the Live Requests panel (display-only,
// newest first). It is fed from the same parsed SSE events as the aggregate
// merge, but it must also capture events that arrive before the first daily
// poll, which the aggregate path drops because there is no baseline yet.
export const MAX_RECENT_REQUESTS = 30;

export function appendRecentRequest(
  current: UsageStreamEvent[],
  event: UsageStreamEvent,
): UsageStreamEvent[] {
  const eventDate = wibDateString(event.timestamp);
  const listDate = current.length > 0 ? wibDateString(current[0].timestamp) : eventDate;
  // A stale event from an earlier WIB day never replaces today's list.
  if (eventDate < listDate) return current;
  // A new WIB day starts the list over with this event.
  const base = eventDate === listDate ? current : [];
  if (base.some((entry) => entry.seq === event.seq)) return current;
  return [event, ...base].slice(0, MAX_RECENT_REQUESTS);
}

function emptyDailyBuckets(): DailyUsageBucket[] {
  return Array.from({ length: DAILY_BUCKET_COUNT }, (_, hour) => ({
    hour,
    label: `${String(hour).padStart(2, '0')}:00`,
    success: 0,
    failed: 0,
    input_tokens: 0,
    output_tokens: 0,
    total_tokens: 0,
    cost_usd: 0,
  }));
}

// Applies one live stream event to a daily (WIB calendar day) snapshot,
// returning a new object. Totals, the matching WIB hour bucket and the
// matching provider row (by canonical id, created when absent) all move.
// An event for a different WIB day is refused — the caller re-fetches
// instead, so a midnight-crossing event can never corrupt the displayed day.
export function applyDailyDelta(
  daily: DailyUsageResponse,
  event: UsageStreamEvent,
): DailyUsageResponse {
  if (wibDateString(event.timestamp) !== daily.date) return daily;
  const success = Math.max(0, event.requests - event.failed);
  const hour = wibHourOfDay(event.timestamp);

  const buckets = daily.buckets.map((bucket) =>
    bucket.hour === hour
      ? {
          ...bucket,
          success: bucket.success + success,
          failed: bucket.failed + event.failed,
          input_tokens: (bucket.input_tokens ?? 0) + event.inputTokens,
          output_tokens: (bucket.output_tokens ?? 0) + event.outputTokens,
          total_tokens: (bucket.total_tokens ?? 0) + event.totalTokens,
          cost_usd: (bucket.cost_usd ?? 0) + event.costUsd,
        }
      : { ...bucket },
  );

  const providers = daily.providers.map((provider) => ({
    ...provider,
    buckets: provider.buckets.map((bucket) => ({ ...bucket })),
  }));
  const providerIndex = providers.findIndex(
    (provider) => canonicalProviderId(provider.id) === event.provider,
  );
  if (providerIndex >= 0) {
    const provider = providers[providerIndex];
    providers[providerIndex] = {
      ...provider,
      success: provider.success + success,
      failed: provider.failed + event.failed,
      total: provider.total + event.requests,
      input_tokens: (provider.input_tokens ?? 0) + event.inputTokens,
      output_tokens: (provider.output_tokens ?? 0) + event.outputTokens,
      total_tokens: (provider.total_tokens ?? 0) + event.totalTokens,
      cost_usd: (provider.cost_usd ?? 0) + event.costUsd,
      buckets: provider.buckets.map((bucket) =>
        bucket.hour === hour
          ? {
              ...bucket,
              success: bucket.success + success,
              failed: bucket.failed + event.failed,
              input_tokens: (bucket.input_tokens ?? 0) + event.inputTokens,
              output_tokens: (bucket.output_tokens ?? 0) + event.outputTokens,
              total_tokens: (bucket.total_tokens ?? 0) + event.totalTokens,
              cost_usd: (bucket.cost_usd ?? 0) + event.costUsd,
            }
          : bucket,
      ),
    };
  } else {
    const providerBuckets = emptyDailyBuckets();
    providerBuckets[hour] = {
      ...providerBuckets[hour],
      success,
      failed: event.failed,
      input_tokens: event.inputTokens,
      output_tokens: event.outputTokens,
      total_tokens: event.totalTokens,
      cost_usd: event.costUsd,
    };
    providers.push({
      id: event.provider,
      success,
      failed: event.failed,
      total: event.requests,
      input_tokens: event.inputTokens,
      output_tokens: event.outputTokens,
      total_tokens: event.totalTokens,
      cost_usd: event.costUsd,
      buckets: providerBuckets,
    });
  }

  return {
    ...daily,
    total_success: daily.total_success + success,
    total_failed: daily.total_failed + event.failed,
    total: daily.total + event.requests,
    total_input_tokens: (daily.total_input_tokens ?? 0) + event.inputTokens,
    total_output_tokens: (daily.total_output_tokens ?? 0) + event.outputTokens,
    total_tokens: (daily.total_tokens ?? 0) + event.totalTokens,
    total_cost_usd: (daily.total_cost_usd ?? 0) + event.costUsd,
    buckets,
    providers,
  };
}

// Re-applies buffered stream deltas on top of a fresh daily poll, in seq
// order. Only events newer than the poll watermark and from the displayed
// WIB day are applied — the rest are already inside the snapshot, so
// applying them again would double count.
export function reapplyDailyDeltas(
  daily: DailyUsageResponse,
  events: readonly UsageStreamEvent[],
  watermarkSeq: number,
): DailyUsageResponse {
  const pending = [...events]
    .filter((event) => event.seq > watermarkSeq && wibDateString(event.timestamp) === daily.date)
    .sort((a, b) => a.seq - b.seq);
  let next = daily;
  for (const event of pending) {
    next = applyDailyDelta(next, event);
  }
  return next;
}
