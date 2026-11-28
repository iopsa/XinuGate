import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const readSource = (relativePath: string) =>
  readFileSync(new URL(`../src/${relativePath}`, import.meta.url), 'utf8');

const componentSource = readSource('features/config/components/SaveConfirmModal.tsx');
const pageSource = readSource('features/config/ConfigPage.tsx');
const en = JSON.parse(readSource('i18n/locales/en.json'));

// P0-6: the save confirmation modal shows a field-level diff (old → new
// per changed field, restart-required fields badged, secrets masked).
// A raw YAML diff is still not shown: the merged document would leak the
// new management key and API keys in plaintext.
describe('save confirmation with field diff (P0-6)', () => {
  test('shows a field-level diff instead of a config.yaml diff', () => {
    expect(componentSource).not.toContain('config.yaml');
    expect(componentSource).not.toContain('Chunk');
    expect(componentSource).not.toContain('buildUnifiedDiff');
    expect(componentSource).toContain('changes');
    expect(componentSource).toContain('config_management.save_confirm.changes_title');
    expect(componentSource).toContain('restartBadge');
  });

  test('ConfigPage passes the field diff to the confirmation modal', () => {
    expect(pageSource).toContain('SaveConfirmModal');
    expect(pageSource).toContain('buildVisualFieldDiff');
    expect(pageSource).toContain('changes={visualFieldDiff}');
    expect(pageSource).not.toContain('DiffModal');
  });

  test('English copy is concise', () => {
    expect(en.config_management.save_confirm.title).toBe('Save configuration changes?');
    expect(en.config_management.save_confirm.confirm).toBe('Save changes');
    expect(en.config_management.save_confirm.changes_title).toBe('Changes');
  });
});
