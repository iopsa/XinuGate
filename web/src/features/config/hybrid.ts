import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

// The hybrid editor keeps config.yaml as the source of truth for fields that
// XinuGate does not own, while SQLite settings and bootstrap ENV values remain
// authoritative for the keys they manage. The ownership metadata comes from the
// backend; this constant is the offline fallback for older gateways.

export type HybridTabId =
  | 'common'
  | 'connectivity'
  | 'network'
  | 'logging'
  | 'streaming'
  | 'payload'
  | 'advanced';

export const HYBRID_TAB_IDS: readonly HybridTabId[] = [
  'common',
  'connectivity',
  'network',
  'logging',
  'streaming',
  'payload',
  'advanced',
];

export type FieldType = 'bool' | 'number' | 'text' | 'select';
export type FieldOwner = 'sqlite' | 'env' | 'yaml';

export interface SelectOption {
  value: string;
  label: string;
}

export interface ConfigFieldDef {
  id: string;
  tab: HybridTabId;
  group: string;
  path: string;
  label: string;
  hint?: string;
  type: FieldType;
  options?: readonly SelectOption[];
}

export interface OwnershipField {
  key: string;
  path: string;
  type?: string;
  value?: string;
}

export interface ConfigOwnership {
  sqlite: OwnershipField[];
  env_only: Array<{ key: string; path: string }>;
  hidden: string[];
  tabs: unknown[];
}

export const FALLBACK_OWNERSHIP: ConfigOwnership = {
  sqlite: [
    { key: 'debug', path: 'observability.logs.debug' },
    { key: 'request_retry', path: 'routing.retry.request-retry' },
    { key: 'disable_cooling', path: 'routing.cooldown.disable-cooling' },
    { key: 'usage_statistics_enabled', path: 'observability.usage.usage-statistics-enabled' },
    { key: 'public_models_endpoint', path: 'access.public-models-endpoint' },
    { key: 'shutdown_timeout_seconds', path: 'server.shutdown-timeout' },
    { key: 'auth_dir', path: 'oauth.auth-dir' },
    { key: 'management_allow_remote', path: 'management.allow-remote' },
    { key: 'management_disable_control_panel', path: 'management.disable-control-panel' },
    { key: 'management_disable_auto_update_panel', path: 'management.disable-auto-update-panel' },
  ],
  env_only: [
    { key: 'port', path: 'server.port' },
    { key: 'host', path: 'server.host' },
    { key: 'bind_addr', path: 'server.host' },
    { key: 'data_dir', path: 'server.data-dir' },
    { key: 'db_path', path: 'server.db-path' },
    { key: 'log_level', path: 'observability.logs.level' },
    { key: 'auto_update', path: 'server.auto-update' },
    { key: 'initial_password', path: 'management.secret-key' },
    { key: 'http_proxy', path: 'server.proxy-url' },
    { key: 'https_proxy', path: 'server.proxy-url' },
    { key: 'trust_proxy', path: 'server.trusted-proxies' },
    { key: 'trusted_proxies', path: 'server.trusted-proxies' },
    { key: 'encryption_key', path: 'management.encryption-key' },
  ],
  hidden: [
    'management.secret-key',
    'management.encryption-key',
    'access.api-keys',
    'api-keys',
    'api_keys',
  ],
  tabs: [],
};

const STRATEGY_OPTIONS: readonly SelectOption[] = [
  { value: 'round-robin', label: 'Round Robin' },
  { value: 'weighted', label: 'Weighted Round Robin' },
  { value: 'fill-first', label: 'Fill First' },
];

export const HYBRID_FIELDS: readonly ConfigFieldDef[] = [
  { id: 'server-host', tab: 'common', group: 'Server', path: 'server.host', label: 'Host Address', hint: 'ENV only - change the environment variable and restart.', type: 'text' },
  { id: 'server-port', tab: 'common', group: 'Server', path: 'server.port', label: 'Port', type: 'number' },
  { id: 'server-tls-enable', tab: 'common', group: 'TLS / SSL', path: 'server.tls.enable', label: 'Enable TLS', type: 'bool' },
  { id: 'server-tls-cert', tab: 'common', group: 'TLS / SSL', path: 'server.tls.cert', label: 'Certificate File Path', type: 'text' },
  { id: 'server-tls-key', tab: 'common', group: 'TLS / SSL', path: 'server.tls.key', label: 'Private Key File Path', type: 'text' },
  { id: 'server-discovery-service-type', tab: 'common', group: 'Discovery', path: 'server.discovery.service-type', label: 'Service Type', type: 'text' },

  { id: 'management-allow-remote', tab: 'connectivity', group: 'Remote Management', path: 'management.allow-remote', label: 'Allow Remote Access', type: 'bool' },
  { id: 'management-disable-control-panel', tab: 'connectivity', group: 'Remote Management', path: 'management.disable-control-panel', label: 'Disable Control Panel', type: 'bool' },
  { id: 'management-disable-auto-update-panel', tab: 'connectivity', group: 'Remote Management', path: 'management.disable-auto-update-panel', label: 'Disable Panel Auto Updates', type: 'bool' },
  { id: 'management-panel-repository', tab: 'connectivity', group: 'Remote Management', path: 'management.panel-github-repository', label: 'Panel Repository', type: 'text' },
  { id: 'server-trusted-proxies', tab: 'connectivity', group: 'Network', path: 'server.trusted-proxies', label: 'Trusted Proxies', hint: 'Comma-separated IP addresses or CIDR ranges.', type: 'text' },
  { id: 'oauth-auth-dir', tab: 'connectivity', group: 'Credentials', path: 'oauth.auth-dir', label: 'Auth Directory', type: 'text' },

  { id: 'routing-retry-request-retry', tab: 'network', group: 'Retries', path: 'routing.retry.request-retry', label: 'Request Retry', type: 'number' },
  { id: 'routing-cooldown-disable-cooling', tab: 'network', group: 'Cooldown', path: 'routing.cooldown.disable-cooling', label: 'Disable Cooling', type: 'bool' },
  { id: 'routing-force-model-prefix', tab: 'network', group: 'Routing', path: 'routing.force-model-prefix', label: 'Force Model Prefix', type: 'bool' },
  { id: 'routing-strategy', tab: 'network', group: 'Routing', path: 'routing.strategy', label: 'Routing Strategy', type: 'select', options: STRATEGY_OPTIONS },
  { id: 'requests-proxy-url', tab: 'network', group: 'Proxy', path: 'requests.proxy-url', label: 'Proxy URL', type: 'text' },

  { id: 'observability-logs-debug', tab: 'logging', group: 'Logging', path: 'observability.logs.debug', label: 'Debug Mode', type: 'bool' },
  { id: 'observability-logs-logging-to-file', tab: 'logging', group: 'Logging', path: 'observability.logs.logging-to-file', label: 'Log to File', type: 'bool' },
  { id: 'observability-logs-request-log', tab: 'logging', group: 'Logging', path: 'observability.logs.request-log', label: 'Request Log', type: 'bool' },
  { id: 'observability-usage-usage-statistics-enabled', tab: 'logging', group: 'Usage', path: 'observability.usage.usage-statistics-enabled', label: 'Usage Statistics', type: 'bool' },
  { id: 'observability-usage-redis-usage-queue-retention-seconds', tab: 'logging', group: 'Usage', path: 'observability.usage.redis-usage-queue-retention-seconds', label: 'Redis Usage Queue Retention (seconds)', type: 'number' },

  { id: 'credentials-in-flight-snapshot-interval', tab: 'streaming', group: 'In-flight', path: 'credentials.in-flight.snapshot-interval', label: 'Snapshot Interval', type: 'text' },
  { id: 'credentials-in-flight-stale-after', tab: 'streaming', group: 'In-flight', path: 'credentials.in-flight.stale-after', label: 'Stale After', type: 'text' },
  { id: 'credentials-in-flight-max-details', tab: 'streaming', group: 'In-flight', path: 'credentials.in-flight.max-details', label: 'Max Details', type: 'number' },
  { id: 'credentials-in-flight-staging-retention', tab: 'streaming', group: 'In-flight', path: 'credentials.in-flight.staging-retention', label: 'Staging Retention', type: 'text' },

  { id: 'oauth-providers-aistudio-ws-auth', tab: 'payload', group: 'OAuth providers', path: 'oauth.providers.aistudio.ws-auth', label: 'AI Studio WebSocket Auth', type: 'bool' },
  { id: 'oauth-excluded-models', tab: 'payload', group: 'OAuth providers', path: 'oauth.excluded-models', label: 'Excluded Models', hint: 'Comma-separated model names.', type: 'text' },

  { id: 'credentials-concurrency-cpa-heartbeat-timeout', tab: 'advanced', group: 'Concurrency', path: 'credentials.concurrency.cpa-heartbeat-timeout', label: 'Heartbeat Timeout', type: 'text' },
  { id: 'credentials-concurrency-reclaim-grace', tab: 'advanced', group: 'Concurrency', path: 'credentials.concurrency.reclaim-grace', label: 'Reclaim Grace', type: 'text' },
  { id: 'credentials-concurrency-cleanup-interval', tab: 'advanced', group: 'Concurrency', path: 'credentials.concurrency.cleanup-interval', label: 'Cleanup Interval', type: 'text' },
  { id: 'credentials-concurrency-max-limit', tab: 'advanced', group: 'Concurrency', path: 'credentials.concurrency.max-limit', label: 'Max Limit', type: 'number' },
];

export type AnyRecord = Record<string, unknown>;

export function asRecord(value: unknown): AnyRecord {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as AnyRecord)
    : {};
}

export function getPath(root: unknown, path: string): unknown {
  let current: unknown = root;
  for (const part of path.split('.')) {
    if (!part || current === null || typeof current !== 'object') return undefined;
    current = asRecord(current)[part];
  }
  return current;
}

export function setPath(root: AnyRecord, path: string, value: unknown): AnyRecord {
  const parts = path.split('.').filter(Boolean);
  if (parts.length === 0) return root;
  let cursor = root;
  for (let index = 0; index < parts.length - 1; index += 1) {
    const part = parts[index];
    if (!part) continue;
    const next = asRecord(cursor[part]);
    cursor[part] = next;
    cursor = next;
  }
  const leaf = parts[parts.length - 1];
  if (leaf) cursor[leaf] = value;
  return root;
}

export interface ResolvedFieldOwner {
  owner: FieldOwner;
  key?: string;
}

export function resolveFieldOwner(
  field: ConfigFieldDef,
  ownership: ConfigOwnership
): ResolvedFieldOwner {
  const sqlite = ownership.sqlite.find((entry) => entry.path === field.path);
  if (sqlite) return { owner: 'sqlite', key: sqlite.key };
  const env = ownership.env_only.find((entry) => entry.path === field.path);
  return env ? { owner: 'env', key: env.key } : { owner: 'yaml' };
}

function lockedPaths(ownership: ConfigOwnership): string[] {
  return [...ownership.sqlite.map((entry) => entry.path), ...ownership.env_only.map((entry) => entry.path)];
}

/**
 * Restore fields that belong to SQLite or ENV from the latest server document.
 * This is the safeguard that keeps a YAML save from silently reverting a
 * setting the user changed on the Settings screen, or an ENV-only value.
 */
export function applyLockedPaths(
  draft: AnyRecord,
  server: AnyRecord,
  ownership: ConfigOwnership
): AnyRecord {
  const merged = structuredClone(draft);
  for (const path of lockedPaths(ownership)) {
    const value = getPath(server, path);
    if (value !== undefined) setPath(merged, path, value);
  }
  return merged;
}

export function parseYamlDocument(raw: string): AnyRecord {
  try {
    const parsed = parseYaml(raw);
    return asRecord(parsed);
  } catch {
    return {};
  }
}

export function stringifyYamlDocument(doc: AnyRecord): string {
  return stringifyYaml(doc, { indent: 2, lineWidth: 120, minContentWidth: 0 });
}

export function toDisplayValue(raw: unknown, type: FieldType): string {
  if (raw === undefined || raw === null) return type === 'bool' ? 'false' : '';
  if (Array.isArray(raw)) return raw.join(', ');
  if (typeof raw === 'boolean') return raw ? 'true' : 'false';
  return String(raw);
}

export function fromDisplayValue(value: string, type: FieldType): unknown {
  if (type === 'bool') return value === 'true';
  if (type === 'number') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : value;
  }
  return value;
}

export type DiffLine = { type: 'context' | 'add' | 'remove'; text: string; oldNum?: number; newNum?: number };

/**
 * A compact unified diff. It is intentionally dependency-free: the modal only
 * needs to show what a save will change, not implement a full patch format.
 */
export function buildUnifiedDiff(original: string, modified: string): DiffLine[] {
  const oldLines = original.replace(/\r\n/g, '\n').split('\n');
  const newLines = modified.replace(/\r\n/g, '\n').split('\n');
  const table: number[][] = Array.from({ length: oldLines.length + 1 }, () =>
    new Array<number>(newLines.length + 1).fill(0)
  );
  for (let i = oldLines.length - 1; i >= 0; i -= 1) {
    for (let j = newLines.length - 1; j >= 0; j -= 1) {
      table[i][j] = oldLines[i] === newLines[j]
        ? table[i + 1][j + 1] + 1
        : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < oldLines.length || j < newLines.length) {
    if (i < oldLines.length && j < newLines.length && oldLines[i] === newLines[j]) {
      out.push({ type: 'context', text: oldLines[i], oldNum: i + 1, newNum: j + 1 });
      i += 1;
      j += 1;
    } else if (j < newLines.length && (i >= oldLines.length || table[i][j + 1] >= table[i + 1][j])) {
      out.push({ type: 'add', text: newLines[j], newNum: j + 1 });
      j += 1;
    } else {
      out.push({ type: 'remove', text: oldLines[i], oldNum: i + 1 });
      i += 1;
    }
  }
  return out;
}

export function countDiffChanges(lines: readonly DiffLine[]): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of lines) {
    if (line.type === 'add') additions += 1;
    if (line.type === 'remove') deletions += 1;
  }
  return { additions, deletions };
}
