import { useCallback, useEffect, useState } from 'react';
import { useInterval } from '@/hooks/useInterval';
import { usageHistoryApi, type UsageHistory } from '@/services/api';
import { useAuthStore } from '@/stores';

const LIVE_REFRESH_MS = 5000;

const EMPTY_USAGE: UsageHistory = {
  enabled: false,
  totals: {
    requests: 0,
    failed: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    totalTokens: 0,
    costUsd: 0,
  },
  byModel: [],
  timeline: [],
  recentRequests: [],
  activeRequests: [],
};

export function useUsageOverview() {
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const connected = connectionStatus === 'connected';

  const [usage, setUsage] = useState<UsageHistory>(EMPTY_USAGE);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);

  const load = useCallback(
    async (options: { silent?: boolean } = {}) => {
      if (!connected) return;
      if (!options.silent) setLoading(true);
      setError(false);
      try {
        const result = await usageHistoryApi.get();
        setUsage(result);
      } catch {
        if (!options.silent) setUsage(EMPTY_USAGE);
        setError(true);
      } finally {
        if (!options.silent) setLoading(false);
      }
    },
    [connected]
  );

  const clear = useCallback(async () => {
    if (!connected) return;
    await usageHistoryApi.clear();
    await load();
  }, [connected, load]);

  useEffect(() => {
    if (!connected) {
      setUsage(EMPTY_USAGE);
      return;
    }
    void load();
  }, [connected, load]);

  // Live usage totals/timeline while requests keep arriving.
  useInterval(
    () => {
      void load({ silent: true }).catch(() => {});
    },
    connected ? LIVE_REFRESH_MS : null
  );

  const refresh = useCallback(async () => {
    await load();
  }, [load]);

  return {
    connectionStatus,
    connected,
    usage,
    loading,
    error,
    refresh,
    clear,
  };
}
