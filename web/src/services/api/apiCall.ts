/**
 * Generic API call helper (proxied via management API).
 */

import type { AxiosRequestConfig } from 'axios';
import { apiClient } from './client';
import { isRecord } from '@/utils/helpers';
import { hasHeader } from '@/utils/headers';

// The management api-call proxy forwards requests with a plain Go HTTP client.
// Without an explicit User-Agent it sends "Go-http-client/*", which some
// providers (e.g. Nous Research behind Cloudflare) block with a 403 HTML page.
// Default to the same UA the OpenAI-compatible executor uses; explicit headers win.
const DEFAULT_API_CALL_USER_AGENT = 'xinugate-openai-compat';

export interface ApiCallRequest {
  authIndex?: string;
  method: string;
  url: string;
  header?: Record<string, string>;
  data?: string;
}

export interface ApiCallResult<T = unknown> {
  statusCode: number;
  header: Record<string, string[]>;
  bodyText: string;
  body: T | null;
}

const normalizeBody = (input: unknown): { bodyText: string; body: unknown | null } => {
  if (input === undefined || input === null) {
    return { bodyText: '', body: null };
  }

  if (typeof input === 'string') {
    const text = input;
    const trimmed = text.trim();
    if (!trimmed) {
      return { bodyText: text, body: null };
    }
    try {
      return { bodyText: text, body: JSON.parse(trimmed) };
    } catch {
      return { bodyText: text, body: text };
    }
  }

  try {
    return { bodyText: JSON.stringify(input), body: input };
  } catch {
    return { bodyText: String(input), body: input };
  }
};

const HTML_ERROR_PREFIX = /^(?:<!doctype\s+html|<html[\s>])/i;

// HTML error pages (e.g. Cloudflare WAF blocks) are not API responses;
// summarize them instead of dumping raw markup into the UI.
const summarizeHtmlError = (html: string): string => {
  const title = html
    .match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]
    ?.replace(/\s+/g, ' ')
    .trim();
  const label = title ? `an HTML error page ("${title}")` : 'an HTML error page';
  const waf = /cloudflare/i.test(html) ? ' from a Cloudflare WAF block' : '';
  return `Upstream returned ${label}${waf} instead of an API response`;
};

export const getApiCallErrorMessage = (result: ApiCallResult): string => {
  const status = result.statusCode;
  const body = result.body;
  const bodyText = result.bodyText;
  let message = '';

  if (isRecord(body)) {
    const errorValue = body.error;
    if (isRecord(errorValue) && typeof errorValue.message === 'string') {
      message = errorValue.message;
    } else if (typeof errorValue === 'string') {
      message = errorValue;
    }
    if (!message && typeof body.message === 'string') {
      message = body.message;
    }
  } else if (typeof body === 'string') {
    message = body;
  }

  if (!message && bodyText) {
    message = bodyText;
  }

  if (message && HTML_ERROR_PREFIX.test(message.trim())) {
    message = summarizeHtmlError(message);
  }

  if (status && message) return `${status} ${message}`.trim();
  if (status) return `HTTP ${status}`;
  return message || 'Request failed';
};

export const apiCallApi = {
  request: async (payload: ApiCallRequest, config?: AxiosRequestConfig): Promise<ApiCallResult> => {
    const requestHeaders = { ...(payload.header ?? {}) };
    if (!hasHeader(requestHeaders, 'user-agent')) {
      requestHeaders['User-Agent'] = DEFAULT_API_CALL_USER_AGENT;
    }
    const response = await apiClient.post<Record<string, unknown>>(
      '/api-call',
      { ...payload, header: requestHeaders },
      config
    );
    const statusCode = Number(response?.status_code ?? 0);
    const header = (response?.header ?? {}) as Record<string, string[]>;
    const { bodyText, body } = normalizeBody(response?.body);

    return {
      statusCode,
      header,
      bodyText,
      body,
    };
  },
};
