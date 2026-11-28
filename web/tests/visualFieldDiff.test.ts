import { describe, expect, test } from 'bun:test';
import { DEFAULT_VISUAL_VALUES } from '../src/types/visualConfig';
import { buildVisualFieldDiff } from '../src/features/config/visualFieldDiff';

// P0-6: the save confirmation modal shows a field-level diff (baseline vs
// draft, dirty fields only). A raw YAML diff is deliberately not used: the
// merged document holds the new management key and API keys in plaintext.
describe('visual field diff (P0-6)', () => {
  const baseline = { ...DEFAULT_VISUAL_VALUES };

  test('shows old → new with the indexed label', () => {
    const current = { ...baseline, host: '0.0.0.0', port: '20128' };
    const changes = buildVisualFieldDiff(baseline, current, new Set(['host', 'port']));
    expect(changes).toHaveLength(2);
    const host = changes.find((change) => change.field === 'host');
    expect(host?.labelKey).toBe('config_management.visual.sections.server.host');
    expect(host?.oldValue).toBe('(empty)');
    expect(host?.newValue).toBe('0.0.0.0');
    expect(host?.restartRequired).toBe(true);
    expect(changes.find((change) => change.field === 'port')?.restartRequired).toBe(true);
  });

  test('non-restart fields carry no restart flag', () => {
    const current = { ...baseline, debug: true };
    const changes = buildVisualFieldDiff(baseline, current, new Set(['debug']));
    expect(changes).toHaveLength(1);
    expect(changes[0].oldValue).toBe('false');
    expect(changes[0].newValue).toBe('true');
    expect(changes[0].restartRequired).toBe(false);
  });

  test('secrets are masked and the real values never appear', () => {
    const current = { ...baseline, rmSecretKey: 'new-secret-key', githubToken: 'ghp_new' };
    const changes = buildVisualFieldDiff(
      baseline,
      current,
      new Set(['rmSecretKey', 'githubToken']),
      { managementKeySet: true }
    );
    expect(changes).toHaveLength(2);
    for (const change of changes) {
      expect(change.secret).toBe(true);
      expect(change.oldValue).toBe('••••••');
      expect(change.newValue).toBe('••••••');
      expect(change.oldValue).not.toContain('new-secret-key');
      expect(change.newValue).not.toContain('ghp_new');
    }
  });

  test('management key old value is "(not set)" when no key is set', () => {
    const current = { ...baseline, rmSecretKey: 'first-key' };
    const changes = buildVisualFieldDiff(baseline, current, new Set(['rmSecretKey']), {
      managementKeySet: false,
    });
    expect(changes[0].oldValue).toBe('(not set)');
    expect(changes[0].newValue).toBe('••••••');
  });

  test('the confirmation-only field is excluded entirely', () => {
    const current = { ...baseline, rmSecretKey: 'k', rmSecretKeyConfirm: 'k' };
    const changes = buildVisualFieldDiff(
      baseline,
      current,
      new Set(['rmSecretKey', 'rmSecretKeyConfirm'])
    );
    expect(changes.map((change) => change.field)).toEqual(['rmSecretKey']);
  });

  test('API keys render as counts, never as values', () => {
    const current = {
      ...baseline,
      apiKeysText: '__XG_MASKED__1:sk-…\nnew-key-1\nnew-key-2',
    };
    const changes = buildVisualFieldDiff(baseline, current, new Set(['apiKeysText']));
    expect(changes).toHaveLength(1);
    expect(changes[0].labelKey).toBe('config_management.visual.api_keys.label');
    expect(changes[0].oldValue).toBe('0 API keys (hidden)');
    expect(changes[0].newValue).toBe('3 API keys (hidden)');
    expect(changes[0].newValue).not.toContain('new-key-1');
  });
});
