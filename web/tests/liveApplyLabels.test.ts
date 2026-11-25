import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const readSource = (relativePath: string) =>
  readFileSync(new URL(`../src/${relativePath}`, import.meta.url), 'utf8');

const documentHook = readSource('features/config/hooks/useConfigDocument.ts');
const en = JSON.parse(readSource('i18n/locales/en.json'));

describe('live apply labels', () => {
  test('trusted proxies no longer claim a restart is required', () => {
    expect(documentHook).not.toContain('trusted_proxies_restart_required');
  });

  test('TLS explains what still needs a restart', () => {
    const description = en.config_management.visual.sections.tls.enable_desc;
    expect(description).toContain('requires a restart');
    expect(description).toContain('reload automatically');
  });
});
