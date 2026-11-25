import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const readSource = (relativePath: string) =>
  readFileSync(new URL(`../src/${relativePath}`, import.meta.url), 'utf8');

const componentSource = readSource('features/config/components/SaveConfirmModal.tsx');
const pageSource = readSource('features/config/ConfigPage.tsx');
const en = JSON.parse(readSource('i18n/locales/en.json'));

describe('simple save confirmation', () => {
  test('shows a plain confirmation instead of a config.yaml diff', () => {
    expect(componentSource).not.toContain('config.yaml');
    expect(componentSource).not.toContain('Chunk');
    expect(componentSource).toContain('config_management.save_confirm.title');
  });

  test('ConfigPage uses the confirmation modal', () => {
    expect(pageSource).toContain('SaveConfirmModal');
    expect(pageSource).not.toContain('DiffModal');
  });

  test('English copy is concise', () => {
    expect(en.config_management.save_confirm.title).toBe('Save configuration changes?');
    expect(en.config_management.save_confirm.confirm).toBe('Save changes');
  });
});
