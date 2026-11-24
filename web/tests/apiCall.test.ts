import { describe, expect, spyOn, test } from 'bun:test';
import { apiCallApi, getApiCallErrorMessage } from '../src/services/api/apiCall';
import { apiClient } from '../src/services/api/client';

const CLOUDFLARE_BLOCK_PAGE = `<!DOCTYPE html>
<html lang="en-US">
<head><title>Attention Required! | Cloudflare</title></head>
<body><h1>Sorry, you have been blocked</h1><p>You are unable to access nousresearch.com</p></body>
</html>`;

describe('apiCall API', () => {
  test('injects a default User-Agent so WAFs do not see the Go default client', async () => {
    const post = spyOn(apiClient, 'post').mockResolvedValue({
      status_code: 200,
      header: {},
      body: '{"ok":true}',
    });

    try {
      await apiCallApi.request({
        method: 'POST',
        url: 'https://inference-api.nousresearch.com/v1/chat/completions',
        header: { 'Content-Type': 'application/json', Authorization: 'Bearer test-key' },
        data: '{"model":"test"}',
      });

      expect(post).toHaveBeenCalledTimes(1);
      const [path, payload] = post.mock.calls[0] as [string, Record<string, unknown>];
      expect(path).toBe('/api-call');
      const header = payload.header as Record<string, string>;
      expect(header['User-Agent']).toBe('xinugate-openai-compat');
      expect(header.Authorization).toBe('Bearer test-key');
      expect(payload.data).toBe('{"model":"test"}');
    } finally {
      post.mockRestore();
    }
  });

  test('adds the default User-Agent even when no headers are provided', async () => {
    const post = spyOn(apiClient, 'post').mockResolvedValue({
      status_code: 200,
      header: {},
      body: '{}',
    });

    try {
      await apiCallApi.request({ method: 'GET', url: 'https://example.test/v1/models' });
      const [, payload] = post.mock.calls[0] as [string, Record<string, unknown>];
      const header = payload.header as Record<string, string>;
      expect(header['User-Agent']).toBe('xinugate-openai-compat');
    } finally {
      post.mockRestore();
    }
  });

  test('keeps an explicit User-Agent header regardless of casing', async () => {
    const post = spyOn(apiClient, 'post').mockResolvedValue({
      status_code: 200,
      header: {},
      body: '{}',
    });

    try {
      await apiCallApi.request({
        method: 'GET',
        url: 'https://example.test/v1/models',
        header: { 'user-agent': 'custom-agent/1.0' },
      });
      const [, payload] = post.mock.calls[0] as [string, Record<string, unknown>];
      const header = payload.header as Record<string, string>;
      expect(header['user-agent']).toBe('custom-agent/1.0');
      expect(header['User-Agent']).toBeUndefined();
    } finally {
      post.mockRestore();
    }
  });

  test('summarizes Cloudflare HTML block pages instead of dumping raw markup', () => {
    const message = getApiCallErrorMessage({
      statusCode: 403,
      header: {},
      bodyText: CLOUDFLARE_BLOCK_PAGE,
      body: CLOUDFLARE_BLOCK_PAGE,
    });
    expect(message).toBe(
      '403 Upstream returned an HTML error page ("Attention Required! | Cloudflare") from a Cloudflare WAF block instead of an API response'
    );
    expect(message).not.toContain('<!DOCTYPE');
  });

  test('summarizes non-Cloudflare HTML error pages', () => {
    const message = getApiCallErrorMessage({
      statusCode: 502,
      header: {},
      bodyText: '<html><head><title>502 Bad Gateway</title></head><body>nginx</body></html>',
      body: null,
    });
    expect(message).toBe(
      '502 Upstream returned an HTML error page ("502 Bad Gateway") instead of an API response'
    );
  });

  test('keeps JSON API error messages untouched', () => {
    const message = getApiCallErrorMessage({
      statusCode: 401,
      header: {},
      bodyText: '{"error":{"message":"Invalid API key"}}',
      body: { error: { message: 'Invalid API key' } },
    });
    expect(message).toBe('401 Invalid API key');
  });
});
