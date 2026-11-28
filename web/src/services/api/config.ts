

import { apiClient } from './client';
import type { Config } from '@/types';
import { useAuthStore } from '@/stores/useAuthStore';
import { computeApiUrlV8 } from '@/utils/connection';
import { normalizeConfigResponse } from './transformers';

export const configApi = {

  // opts.loginValidation marks the login page's key-validation call so the
  // server logs exactly one "login succeeded" line for it. Ordinary
  // dashboard config reads pass no header and stay skip-logged.
  async getConfig(opts?: { loginValidation?: boolean }): Promise<Config> {
    const raw = await apiClient.get(
      '/config',
      opts?.loginValidation ? { headers: { 'X-XG-Login-Validation': '1' } } : undefined,
    );
    return normalizeConfigResponse(raw);
  },


  updateRequestLog: (enabled: boolean) => {
    const base = computeApiUrlV8(useAuthStore.getState().apiBase);
    const path = base ? `${base}/config/observability/logs/request-log` : '/request-log';
    return apiClient.put(path, enabled);
  },
};
