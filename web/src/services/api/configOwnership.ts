import { apiClient } from './client';
import { useAuthStore } from '@/stores/useAuthStore';
import { computeApiUrlV8 } from '@/utils/connection';
import {
  FALLBACK_OWNERSHIP,
  type ConfigOwnership,
} from '@/features/config/hybrid';

// Field ownership is metadata, not a secret: it exposes key names and YAML
// paths only. The v8 endpoint is preferred; older gateways fall back to the
// mirrored map so the hybrid editor still knows which fields to lock.
export const configOwnershipApi = {
  async getOwnership(): Promise<ConfigOwnership> {
    try {
      const base = computeApiUrlV8(useAuthStore.getState().apiBase);
      if (base) {
        const response = await apiClient.getRaw(`${base}/config-ownership`);
        const data = response.data as Partial<ConfigOwnership> | undefined;
        if (data && Array.isArray(data.sqlite) && Array.isArray(data.env_only)) {
          return {
            sqlite: data.sqlite,
            env_only: data.env_only,
            hidden: Array.isArray(data.hidden) ? data.hidden : [],
            tabs: Array.isArray(data.tabs) ? data.tabs : [],
            fields: Array.isArray(data.fields) ? data.fields : [],
          };
        }
      }
    } catch {
      // Older backends do not expose the endpoint; use the mirrored map.
    }
    return FALLBACK_OWNERSHIP;
  },
};
