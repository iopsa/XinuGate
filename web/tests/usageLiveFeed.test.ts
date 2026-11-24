import { describe, expect, test } from 'bun:test';
import { apiClient } from '@/services/api/client';
import { usageHistoryApi } from '@/services/api/usage';

const originalGet = apiClient.get;

describe('usage history live feed', () => {
  test('normalizes recent requests and active providers from the API', async () => {
    apiClient.get = (async () => ({
      enabled: true,
      totals: {},
      by_model: [],
      timeline: [],
      recent_requests: [
        {
          timestamp: '2026-11-24T12:00:00Z',
          model: 'big-pickle',
          provider: 'nous',
          promptTokens: 5125,
          completionTokens: 23,
          cachedTokens: 10,
          status: 'success',
        },
      ],
      active_requests: [{ provider: 'nous', count: 2 }],
    })) as typeof apiClient.get;

    try {
      const usage = await usageHistoryApi.get();
      expect(usage.recentRequests).toEqual([
        {
          timestamp: '2026-11-24T12:00:00Z',
          model: 'big-pickle',
          provider: 'nous',
          promptTokens: 5125,
          completionTokens: 23,
          cachedTokens: 10,
          status: 'success',
        },
      ]);
      expect(usage.activeRequests).toEqual([{ provider: 'nous', count: 2 }]);
    } finally {
      apiClient.get = originalGet;
    }
  });

  test('missing live fields normalize to empty arrays', async () => {
    apiClient.get = (async () => ({ enabled: false })) as typeof apiClient.get;
    try {
      const usage = await usageHistoryApi.get();
      expect(usage.recentRequests).toEqual([]);
      expect(usage.activeRequests).toEqual([]);
    } finally {
      apiClient.get = originalGet;
    }
  });
});
