import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import i18n from '@/i18n';
import { ImportExportCard, SettingsEditor } from '@/features/config/components/SettingsView';
import {
  buildSettingGroups,
  changedSettingKeys,
  draftValue,
  formatExportJson,
  getSettingControl,
  isDraftChanged,
  isEnvOnlyKey,
  isInternalSettingKey,
  parseImportText,
  settingLabel,
} from '@/features/config/settingsView';

const noop = () => {};

describe('settings view helpers', () => {
  test('draft edits are tracked per key and exclude env-only settings', () => {
    const settings = { port: '20128', 'request-retry': '3' };
    const drafts = { port: '9000', 'request-retry': '5', untouched: 'x' };
    expect(draftValue('request-retry', settings, drafts)).toBe('5');
    expect(draftValue('host', settings, drafts)).toBe('');
    expect(isDraftChanged('request-retry', settings, drafts)).toBe(true);
    expect(isDraftChanged('host', settings, { host: '0.0.0.0' })).toBe(true);
    expect(isDraftChanged('port', settings, { port: '20128' })).toBe(false);
    expect(changedSettingKeys(settings, drafts, ['port'])).toEqual(['request-retry']);
    expect(isEnvOnlyKey('port', ['port'])).toBe(true);
    expect(isEnvOnlyKey('port', [])).toBe(false);
  });

  test('import text accepts only a flat object of string values', () => {
    expect(parseImportText('{"request-retry":"3"}')).toEqual({
      ok: true,
      values: { 'request-retry': '3' },
    });
    expect(parseImportText('[]')).toEqual({ ok: false, error: 'not_object' });
    expect(parseImportText('null')).toEqual({ ok: false, error: 'not_object' });
    expect(parseImportText('{oops')).toEqual({ ok: false, error: 'invalid_json' });
    expect(parseImportText('{"port": 20128}')).toEqual({ ok: false, error: 'invalid_values' });
    expect(parseImportText('{"": "x"}')).toEqual({ ok: false, error: 'invalid_values' });
  });

  test('export output is pretty-printed JSON of the stored settings', () => {
    expect(formatExportJson({ debug: 'true' })).toBe('{\n  "debug": "true"\n}');
  });
});

describe('grouped settings helpers', () => {
  const definitions = {
    debug: { Type: 'bool', Default: 'false', Restart: true, Description: 'Enable debug logging' },
    request_retry: { Type: 'int', Default: '3', Restart: true, Description: 'Number of upstream retry rounds' },
  };

  test('groups known settings and hides internal hashes', () => {
    const settings = {
      debug: 'false',
      log_level: 'info',
      request_retry: '3',
      initial_password_hash: 'secret-hash',
      legacy_secret_key_hash: 'secret-hash',
      bootstrapped_at: '2026-11-23T00:00:00Z',
      custom_unknown: 'x',
    };
    const groups = buildSettingGroups(settings, ['log_level']);
    const allKeys = groups.flatMap((group) => group.keys);

    expect(groups.map((group) => group.id)).toEqual(['general', 'requests', 'advanced']);
    expect(allKeys).toContain('debug');
    expect(allKeys).toContain('request_retry');
    expect(allKeys).toContain('custom_unknown');
    expect(allKeys).not.toContain('initial_password_hash');
    expect(allKeys).not.toContain('legacy_secret_key_hash');
    expect(allKeys).not.toContain('bootstrapped_at');
    expect(isInternalSettingKey('initial_password_hash')).toBe(true);
    expect(isInternalSettingKey('debug')).toBe(false);
  });

  test('infers the right control from backend definitions and known choices', () => {
    expect(getSettingControl('debug', definitions)).toBe('switch');
    expect(getSettingControl('request_retry', definitions)).toBe('number');
    expect(getSettingControl('log_level')).toBe('select');
    expect(getSettingControl('credentials_encryption')).toBe('select');
    expect(getSettingControl('auth_dir', definitions)).toBe('text');
    expect(settingLabel('usage_statistics_enabled')).toBe('Usage statistics');
    expect(settingLabel('some_new_key')).toBe('Some New Key');
  });

});

describe('settings editor rendering', () => {
  const editorProps = {
    settings: { port: '20128', 'request-retry': '3' },
    envOnly: ['port'],
    drafts: { port: '9000', 'request-retry': '5' },
    savingKey: null,
    disabled: false,
    onDraftChange: noop,
    onSaveAll: noop,
    onReset: noop,
  };

  test('renders editable rows without per-row save buttons or a search box', () => {
    const markup = renderToStaticMarkup(createElement(SettingsEditor, editorProps));
    expect(markup).toContain('data-testid="settings-row"');
    expect(markup).toContain('9000');
    expect(markup).toContain('value="5"');
    expect(markup).toContain(i18n.t('config_management.settings.save_all'));
    expect(markup).not.toContain('Save Debug logging');
    expect(markup).not.toContain('data-testid="settings-search"');
    expect(markup).not.toContain('config.yaml');
    expect(markup).not.toContain('<textarea');
  });

  test('backend definitions render switches, selects and number fields', () => {
    const markup = renderToStaticMarkup(
      createElement(SettingsEditor, {
        ...editorProps,
        settings: {
          debug: 'true',
          log_level: 'info',
          request_retry: '3',
          initial_password_hash: 'should-not-appear',
        },
        envOnly: ['log_level'],
        drafts: {},
        definitions: {
          debug: { Type: 'bool', Default: 'false', Restart: true, Description: 'Enable debug logging' },
          request_retry: { Type: 'int', Default: '3', Restart: true, Description: 'Retry rounds' },
        },
      })
    );
    expect(markup).toContain('role="switch"');
    expect(markup).toContain('aria-checked="true"');
    expect(markup).toContain('<select');
    expect(markup).toContain('type="number"');
    expect(markup).not.toContain('should-not-appear');
    expect(markup).toContain(i18n.t('config_management.settings.restart_badge'));
  });

  test('env-only setting is read-only and carries a restart-required note', () => {
    const markup = renderToStaticMarkup(createElement(SettingsEditor, editorProps));
    const portRow = markup.slice(markup.indexOf('data-key="port"'));
    const retryRow = markup.slice(markup.indexOf('data-key="request-retry"'));
    const badge = i18n.t('config_management.settings.env_only_badge');

    expect(badge).toBe('ENV only · restart required');
    expect(portRow).toContain(badge);
    expect(portRow).toContain('data-testid="readonly-note"');
    expect(portRow).toContain('readOnly');
    expect(portRow).toContain('disabled');
    expect(retryRow).not.toContain('readOnly');
    expect(retryRow).not.toContain('disabled');
  });
});

describe('transfer card', () => {
  test('export and import use textareas with the export one read-only', () => {
    const markup = renderToStaticMarkup(
      createElement(ImportExportCard, {
        exportText: '{"debug":"true"}',
        importText: '',
        exporting: false,
        importing: false,
        disabled: false,
        onExport: noop,
        onImport: noop,
        onImportTextChange: noop,
      })
    );
    expect(markup).toContain('data-testid="export-textarea"');
    expect(markup).toContain('data-testid="import-textarea"');
    expect(markup).toContain('readOnly');
    expect(markup).toContain(i18n.t('config_management.settings.export'));
    expect(markup).toContain(i18n.t('config_management.settings.import'));
  });
});
