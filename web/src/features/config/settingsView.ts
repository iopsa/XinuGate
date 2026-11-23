// Pure helpers for the ENV + SQLite settings view. Kept free of React and the
// API client so the view behaviour can be unit-tested in isolation.

export type EnvRow = {
  key: string;
  value: string;
  envOnly: boolean;
};

export type ImportParseResult =
  | { ok: true; values: Record<string, string> }
  | { ok: false; error: 'invalid_json' | 'not_object' | 'invalid_values' };

export function sortSettingKeys(settings: Record<string, string>): string[] {
  return Object.keys(settings).sort((a, b) => a.localeCompare(b));
}

export function isEnvOnlyKey(key: string, envOnly: readonly string[]): boolean {
  return envOnly.includes(key);
}

export function buildEnvRows(
  env: Record<string, string>,
  envOnly: readonly string[]
): EnvRow[] {
  return sortSettingKeys(env).map((key) => ({
    key,
    value: env[key] ?? '',
    envOnly: isEnvOnlyKey(key, envOnly),
  }));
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
