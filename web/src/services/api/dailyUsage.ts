import { apiClient } from './client';
import type { DailyUsageResponse } from '@/features/dashboard/types';

const DAILY_USAGE_TIMEOUT_MS = 15 * 1000;

export const dailyUsageApi = {
  getDailyUsage: () =>
    apiClient.get<DailyUsageResponse>('/daily-usage', {
      timeout: DAILY_USAGE_TIMEOUT_MS,
    }),
};
