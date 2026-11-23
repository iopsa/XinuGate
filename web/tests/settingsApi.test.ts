import { describe, expect, spyOn, test } from 'bun:test';
import { settingsApi } from '../src/services/api/settings';
import { apiClient } from '../src/services/api/client';

describe('settings API', () => {
  test('uses management-relative endpoints for read, write, export, and import', async () => {
    const get = spyOn(apiClient, 'get').mockResolvedValue({
      settings: {},
      env: {},
      env_only: [],
      encrypted: false,
    });
    const put = spyOn(apiClient, 'put').mockResolvedValue({ ok: true });
    const post = spyOn(apiClient, 'post').mockResolvedValue({ ok: true, imported: 1 });

    try {
      await settingsApi.getSettings();
      expect(get).toHaveBeenCalledWith('/settings');

      await settingsApi.putSetting('proxy url', 'http://example.test');
      expect(put).toHaveBeenCalledWith('/settings/proxy%20url', {
        key: 'proxy url',
        value: 'http://example.test',
      });

      await settingsApi.exportSettings();
      expect(get).toHaveBeenCalledWith('/settings/export');
      expect(get).toHaveBeenCalledTimes(2);

      await settingsApi.importSettings({ 'request-retry': '3' });
      expect(post).toHaveBeenCalledWith('/settings/import', { 'request-retry': '3' });
    } finally {
      get.mockRestore();
      put.mockRestore();
      post.mockRestore();
    }
  });
});
