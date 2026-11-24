// Pure helpers for the ENV + SQLite settings view. Kept free of React and the
// API client so the view behaviour can be unit-tested in isolation.

export type ImportParseResult =
  | { ok: true; values: Record<string, string> }
  | { ok: false; error: 'invalid_json' | 'not_object' | 'invalid_values' };

export type SettingDefinition = {
  Type: string;
  Default: string;
  Restart: boolean;
  Description: string;
};

export type SettingGroupId = 'general' | 'requests' | 'management' | 'storage' | 'server' | 'advanced';
export type SettingControl = 'switch' | 'number' | 'select' | 'text';
export type SettingGroup = { id: SettingGroupId; keys: string[] };

// Hashes and bootstrap metadata are internal state; they must never be shown
// as editable settings in the dashboard.
export const INTERNAL_SETTING_KEYS = new Set([
  'initial_password_hash',
  'legacy_secret_key_hash',
  'bootstrapped_at',
  'encryption_key',
  'initial_password',
]);

const GROUP_KEYS: Record<Exclude<SettingGroupId, 'advanced'>, readonly string[]> = {
  general: ['debug', 'log_level', 'usage_statistics_enabled', 'public_models_endpoint'],
  requests: ['request_retry', 'disable_cooling', 'shutdown_timeout_seconds'],
  management: [
    'management_allow_remote',
    'management_disable_control_panel',
    'management_disable_auto_update_panel',
  ],
  storage: ['auth_dir', 'credentials_encryption', 'auto_update'],
  server: ['host', 'port', 'bind_addr', 'data_dir', 'db_path', 'http_proxy', 'https_proxy', 'trust_proxy', 'trusted_proxies'],
};

export const SETTING_GROUP_ORDER: readonly SettingGroupId[] = [
  'general',
  'requests',
  'management',
  'storage',
  'server',
  'advanced',
];

const CHOICE_KEYS: Record<string, readonly string[]> = {
  log_level: ['debug', 'info', 'warn', 'error'],
  credentials_encryption: ['none', 'aes-gcm'],
};

const LABELS: Record<string, string> = {
  debug: 'Debug logging',
  log_level: 'Log level',
  usage_statistics_enabled: 'Usage statistics',
  public_models_endpoint: 'Public models endpoint',
  request_retry: 'Retry rounds',
  disable_cooling: 'Disable cooldowns',
  shutdown_timeout_seconds: 'Shutdown timeout (seconds)',
  management_allow_remote: 'Allow remote access',
  management_disable_control_panel: 'Disable control panel',
  management_disable_auto_update_panel: 'Disable panel auto-update',
  auth_dir: 'Credential directory',
  credentials_encryption: 'Credential encryption',
  auto_update: 'Auto update',
  host: 'Bind host',
  port: 'Server port',
  bind_addr: 'Bind address',
  data_dir: 'Data directory',
  db_path: 'Database path',
  http_proxy: 'HTTP proxy',
  https_proxy: 'HTTPS proxy',
  trust_proxy: 'Trust proxy headers',
  trusted_proxies: 'Trusted proxies',
};

const titleCase = (value: string): string =>
  value
    .split(/[_-]/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');

export function settingLabel(key: string): string {
  return LABELS[key] ?? titleCase(key);
}

export function settingDescription(key: string, definitions: Record<string, SettingDefinition> = {}): string {
  return definitions[key]?.Description ?? '';
}

export function isInternalSettingKey(key: string): boolean {
  return INTERNAL_SETTING_KEYS.has(key);
}

export function getSettingControl(key: string, definitions: Record<string, SettingDefinition> = {}): SettingControl {
  if (CHOICE_KEYS[key]) return 'select';
  const type = definitions[key]?.Type?.toLowerCase();
  if (type === 'bool') return 'switch';
  if (type === 'int') return 'number';
  return 'text';
}

export function settingChoices(key: string): readonly string[] {
  return CHOICE_KEYS[key] ?? [];
}

export function buildSettingGroups(
  settings: Record<string, string>,
  envOnly: readonly string[] = []
): SettingGroup[] {
  const visible = sortSettingKeys(settings).filter((key) => !isInternalSettingKey(key));
  const assigned = new Set<string>();
  const groups: SettingGroup[] = [];

  for (const id of SETTING_GROUP_ORDER) {
    if (id === 'advanced') continue;
    const keys = GROUP_KEYS[id].filter((key) => visible.includes(key) && !assigned.has(key));
    keys.forEach((key) => assigned.add(key));
    if (keys.length > 0) groups.push({ id, keys });
  }

  const advanced = visible.filter((key) => !assigned.has(key) && !envOnly.includes(key));
  // ENV-only keys still belong in their curated group above; only unknown,
  // editable keys fall through to Advanced.
  const unassignedEnvOnly = visible.filter((key) => !assigned.has(key) && envOnly.includes(key));
  if (advanced.length > 0) groups.push({ id: 'advanced', keys: advanced });
  if (unassignedEnvOnly.length > 0) {
    const server = groups.find((group) => group.id === 'server');
    if (server) server.keys.push(...unassignedEnvOnly.sort());
    else groups.push({ id: 'server', keys: unassignedEnvOnly.sort() });
  }

  return groups;
}

export function sortSettingKeys(settings: Record<string, string>): string[] {
  return Object.keys(settings).sort((a, b) => a.localeCompare(b));
}

export function isEnvOnlyKey(key: string, envOnly: readonly string[]): boolean {
  return envOnly.includes(key);
}

export function draftValue(
  key: string,
  settings: Record<string, string>,
  drafts: Record<string, string>
): string {
  return key in drafts ? drafts[key] ?? '' : settings[key] ?? '';
}

export function isDraftChanged(
  key: string,
  settings: Record<string, string>,
  drafts: Record<string, string>
): boolean {
  return key in drafts && drafts[key] !== (settings[key] ?? '');
}

export function changedSettingKeys(
  settings: Record<string, string>,
  drafts: Record<string, string>,
  envOnly: readonly string[] = []
): string[] {
  return sortSettingKeys(settings).filter(
    (key) => !isEnvOnlyKey(key, envOnly) && isDraftChanged(key, settings, drafts)
  );
}

export function formatExportJson(settings: Record<string, string>): string {
  return JSON.stringify(settings, null, 2);
}

export function parseImportText(text: string): ImportParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: 'invalid_json' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'not_object' };
  }
  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (!key || typeof value !== 'string') {
      return { ok: false, error: 'invalid_values' };
    }
    values[key] = value;
  }
  return { ok: true, values };
}
