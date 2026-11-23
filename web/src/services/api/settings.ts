import { apiClient } from './client';

// Response of GET /v0/management/settings. All URLs passed to apiClient are
// relative to the management API base already configured in the api client.
export type SettingsSnapshot = {
  settings: Record<string, string>;
  env: Record<string, string>;
  env_only: string[];
  encrypted: boolean;
};

export type ImportSettingsResult = { ok: boolean; imported?: number };

export const settingsApi = {
  getSettings: () => apiClient.get<SettingsSnapshot>('/settings'),

  putSetting: (key: string, value: string) =>
    apiClient.put('/settings/' + encodeURIComponent(key), { key, value }),

  exportSettings: () => apiClient.get<Record<string, string>>('/settings/export'),

  importSettings: (values: Record<string, string>) =>
    apiClient.post<ImportSettingsResult>('/settings/import', values),
};
