import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

import { apiClient } from './client';

type AnyRecord = Record<string, unknown>;

function asRecord(value: unknown): AnyRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as AnyRecord) : {};
}

// XinuGate's visual config form is written against the v7 flat layout. The v8
// backend persists a tree layout, so translate at the API boundary. The form
// never sees (or edits) config-version.
const V8_SECTION_FIELDS: Record<string, string[]> = {
  server: ['host', 'port', 'trusted-proxies', 'tls', 'commercial-mode', 'discovery'],
  management: ['allow-remote', 'secret-key', 'disable-control-panel', 'disable-auto-update-panel', 'panel-github-repository', 'base-url'],
  access: ['api-keys'],
  routing: [
    'strategy',
    'session-affinity',
    'session-affinity-ttl',
    'session-affinity-subagents',
    'session-affinity-rebind-on',
    'force-model-prefix',
    'request-retry',
    'max-retry-credentials',
    'max-retry-interval',
    'disable-cooling',
    'nonstream-keepalive-interval',
    'passthrough-headers',
    'payload',
  ],
  oauth: ['auth-dir', 'antigravity', 'ws-auth', 'auth-auto-refresh-workers'],
  observability: ['debug', 'logging-to-file', 'logs-max-total-size-mb', 'error-logs-max-files', 'usage-statistics-enabled', 'redis-usage-queue-retention-seconds'],
  multimedia: ['disable-image-generation'],
};

const V8_SECTION_FOR_FIELD: Record<string, string> = {};
for (const [section, fields] of Object.entries(V8_SECTION_FIELDS)) {
  for (const field of fields) V8_SECTION_FOR_FIELD[field] = section;
}

function isV8(raw: string): boolean {
  try {
    return Number(asRecord(parseYaml(raw))['config-version']) === 8;
  } catch {
    return false;
  }
}

// v8 tree -> v7-flat shape for the visual form.
export function flattenV8Yaml(raw: string): string {
  if (!isV8(raw)) return raw;
  try {
    const parsed = asRecord(parseYaml(raw));
    const flat: AnyRecord = {};
    // Copy unknown top-level keys first (custom XinuGate fields etc.).
    for (const [key, value] of Object.entries(parsed)) {
      if (key === 'config-version' || key in V8_SECTION_FIELDS) continue;
      flat[key] = value;
    }
    for (const [section, fields] of Object.entries(V8_SECTION_FIELDS)) {
      const src = asRecord(parsed[section]);
      for (const field of fields) {
        if (!(field in src)) continue;
        if (section === 'management') {
          flat['remote-management'] = { ...asRecord(flat['remote-management']), [field]: src[field] };
        } else if (section === 'access' && field === 'api-keys') {
          flat['api-keys'] = src[field];
        } else {
          flat[field] = src[field];
        }
      }
      // Preserve any field in the section that the form does not know about.
      for (const [field, value] of Object.entries(src)) {
        if (fields.includes(field)) continue;
        if (section === 'management') {
          flat['remote-management'] = { ...asRecord(flat['remote-management']), [field]: value };
        } else if (section === 'access' && field === 'api-keys') {
          flat['api-keys'] = value;
        } else {
          flat[field] = value;
        }
      }
    }
    // v8 nests logs/usage settings under observability.
    const obs = asRecord(parsed.observability);
    for (const [sub, fields] of Object.entries({ logs: ['debug', 'logging-to-file', 'logs-max-total-size-mb', 'error-logs-max-files', 'request-log'], usage: ['usage-statistics-enabled', 'redis-usage-queue-retention-seconds'] })) {
      const src = asRecord(obs[sub]);
      for (const field of fields) {
        if (field in src && !(field in flat)) flat[field] = src[field];
      }
    }
    return stringifyYaml(flat, { indent: 2, lineWidth: 120, minContentWidth: 0 });
  } catch {
    return raw;
  }
}

// v7-flat shape (as edited by the form) -> v8 tree for persistence.
export function expandV8Yaml(flatRaw: string, serverV8Raw: string): string {
  if (!isV8(serverV8Raw) || isV8(flatRaw)) return flatRaw;
  try {
    const flat = asRecord(parseYaml(flatRaw));
    const v8 = asRecord(parseYaml(serverV8Raw));
    for (const [field, section] of Object.entries(V8_SECTION_FOR_FIELD)) {
      if (!(field in flat)) continue;
      const nested = section === 'observability';
      if (nested) {
        const sub = ['usage-statistics-enabled', 'redis-usage-queue-retention-seconds'].includes(field) ? 'usage' : 'logs';
        const obs = asRecord(v8.observability);
        const dest = asRecord(obs[sub]);
        dest[field] = flat[field];
        obs[sub] = dest;
        v8.observability = obs;
      } else if (section === 'access' && field === 'api-keys') {
        const access = asRecord(v8.access);
        access['api-keys'] = flat[field];
        v8.access = access;
      } else {
        const dest = asRecord(v8[section]);
        dest[field] = flat[field];
        v8[section] = dest;
      }
      delete flat[field];
    }
    if ('remote-management' in flat) {
      const rm = asRecord(flat['remote-management']);
      v8.management = { ...asRecord(v8.management), ...rm };
      delete flat['remote-management'];
    }
    if ('tls' in flat) {
      v8.server = { ...asRecord(v8.server), tls: flat.tls };
      delete flat.tls;
    }
    return stringifyYaml({ ...v8, ...flat }, { indent: 2, lineWidth: 120, minContentWidth: 0 });
  } catch {
    return flatRaw;
  }
}

import { useAuthStore } from '@/stores/useAuthStore';
import { computeApiUrlV8 } from '@/utils/connection';

function v8Url(path: string): string {
  const base = computeApiUrlV8(useAuthStore.getState().apiBase);
  return base ? `${base}${path}` : `/v8/management${path}`;
}

function redactedHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { 'X-Redact-Secrets': 'true', ...extra };
}

// XinuGate stores the full document in SQLite. The v8 YAML route returns a
// redacted view and the combined save endpoint persists it atomically.
export const configFileApi = {
  async fetchConfigYaml(): Promise<string> {
    const response = await apiClient.getRaw(v8Url('/config.yaml'), {
      responseType: 'text',
      headers: redactedHeaders({ Accept: 'application/yaml, text/yaml, text/plain' }),
    });
    const data: unknown = response.data;
    if (typeof data === 'string') return data;
    if (data === undefined || data === null) return '';
    return String(data);
  },

  async saveConfigYaml(content: string): Promise<void> {
    const current = await apiClient.getRaw(v8Url('/config.yaml'), {
      responseType: 'text',
      headers: redactedHeaders({ Accept: 'application/yaml, text/yaml, text/plain' }),
    });
    const etag = current.headers?.etag as string | undefined;
    await apiClient.put(
      v8Url('/config-save'),
      { settings: {}, config: content },
      {
        headers: redactedHeaders({
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(etag ? { 'If-Match': etag } : {}),
        }),
      }
    );
  },
};
