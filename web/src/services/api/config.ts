

import { apiClient } from './client';
import type { Config } from '@/types';
import { useAuthStore } from '@/stores/useAuthStore';
import { computeApiUrlV8 } from '@/utils/connection';
import { normalizeConfigResponse } from './transformers';

export const configApi = {

  async getConfig(): Promise<Config> {
    const raw = await apiClient.get('/config');
    return normalizeConfigResponse(raw);
  },


  updateRequestLog: (enabled: boolean) => {
    const base = computeApiUrlV8(useAuthStore.getState().apiBase);
    const path = base ? `${base}/config/observability/logs/request-log` : '/request-log';
    return apiClient.put(path, enabled);
  },
};
