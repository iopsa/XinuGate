import { CONFIG_FIELD_SEARCH_INDEX } from './searchIndex';
import { isRestartRequiredField } from './restartRequired';
import type { VisualConfigValues } from '@/types/visualConfig';

export interface VisualFieldChange {
  field: string;
  /** i18n key for the field label (or the raw field id when unindexed). */
  labelKey: string;
  qualifierKey?: string;
  oldValue: string;
  newValue: string;
  restartRequired: boolean;
  secret: boolean;
}

// Secrets are redacted in the loaded document and must never be rendered,
// old value or new value.
const SECRET_FIELDS: ReadonlySet<string> = new Set(['rmSecretKey', 'githubToken']);
const MASKED = '••••••';

// UI-only draft values that are not config changes.
const EXCLUDED_FIELDS: ReadonlySet<string> = new Set(['rmSecretKeyConfirm']);

// Labels for changed fields that have no search-index entry.
const LABEL_OVERRIDES: Record<string, string> = {
  apiKeysText: 'config_management.visual.api_keys.label',
};

function getFieldValue(values: VisualConfigValues, field: string): unknown {
  let current: unknown = values;
  for (const part of field.split('.')) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function truncate(value: string, max = 80): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function formatValue(value: unknown): string {
  if (value === undefined) return '(not set)';
  if (value === null) return '(empty)';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return value === '' ? '(empty)' : truncate(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return '(empty)';
    if (value.every((item) => typeof item === 'string')) return truncate(value.join(', '));
    return truncate(JSON.stringify(value), 120);
  }
  return truncate(JSON.stringify(value), 120);
}

function countApiKeys(text: string): number {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean).length;
}

/**
 * P0-6: field-level diff for the save confirmation modal, built from the
 * loaded baseline and the current draft over the dirty fields.
 *
 * A raw YAML diff is deliberately NOT used here: the merged document
 * contains the new management key and API keys in plaintext. Secrets are
 * always rendered masked, API keys as counts, and the confirmation-only
 * field is excluded entirely.
 */
export function buildVisualFieldDiff(
  baseline: VisualConfigValues,
  current: VisualConfigValues,
  dirtyFields: ReadonlySet<string>,
  options?: { managementKeySet?: boolean }
): VisualFieldChange[] {
  const indexOrder = new Map(
    CONFIG_FIELD_SEARCH_INDEX.map((entry, position) => [entry.fieldId, position])
  );
  const fields = [...dirtyFields].filter((field) => !EXCLUDED_FIELDS.has(field));
  fields.sort((a, b) => {
    const orderA = indexOrder.get(a) ?? Number.MAX_SAFE_INTEGER;
    const orderB = indexOrder.get(b) ?? Number.MAX_SAFE_INTEGER;
    return orderA - orderB;
  });
  return fields.map((field) => {
    const entry = CONFIG_FIELD_SEARCH_INDEX.find((item) => item.fieldId === field);
    const secret = SECRET_FIELDS.has(field);
    let oldValue: string;
    let newValue: string;
    if (field === 'apiKeysText') {
      // The loaded text holds masked placeholders; never render it.
      const oldCount = countApiKeys(String(getFieldValue(baseline, field) ?? ''));
      const newCount = countApiKeys(String(getFieldValue(current, field) ?? ''));
      oldValue = `${oldCount} API keys (hidden)`;
      newValue = `${newCount} API keys (hidden)`;
    } else if (secret) {
      oldValue =
        field === 'rmSecretKey' && !options?.managementKeySet ? '(not set)' : MASKED;
      newValue = MASKED;
    } else {
      oldValue = formatValue(getFieldValue(baseline, field));
      newValue = formatValue(getFieldValue(current, field));
    }
    return {
      field,
      labelKey: entry?.labelKey ?? LABEL_OVERRIDES[field] ?? field,
      qualifierKey: entry?.qualifierKey,
      oldValue,
      newValue,
      restartRequired: isRestartRequiredField(field),
      secret,
    };
  });
}
