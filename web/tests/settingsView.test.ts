import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import i18n from '@/i18n';
import { EnvTable, ImportExportCard, SettingsEditor } from '@/features/config/components/SettingsView';
import {
  buildEnvRows,
  changedSettingKeys,
  draftValue,
  formatExportJson,
  isDraftChanged,
  isEnvOnlyKey,
  parseImportText,
} from '@/features/config/settingsView';

const noop = () => {};

describe('settings view helpers', () => {
  test('environment rows are sorted and flagged from env_only', () => {
    const rows = buildEnvRows({ port: '20128', log_level: 'info', host: '0.0.0.0' }, ['port']);
    expect(rows.map((row) => row.key)).toEqual(['host', 'log_level', 'port']);
    expect(rows.find((row) => row.key === 'port')?.envOnly).toBe(true);
    expect(rows.find((row) => row.key === 'host')?.envOnly).toBe(false);
    expect(isEnvOnlyKey('port', ['port'])).toBe(true);
    expect(isEnvOnlyKey('port', [])).toBe(false);
  });

  test('draft edits are tracked per key and exclude env-only settings', () => {
    const settings = { port: '20128', 'request-retry': '3' };
    const drafts = { port: '9000', 'request-retry': '5', untouched: 'x' };
    expect(draftValue('request-retry', settings, drafts)).toBe('5');
    expect(draftValue('host', settings, drafts)).toBe('');
    expect(isDraftChanged('request-retry', settings, drafts)).toBe(true);
    expect(isDraftChanged('host', settings, { host: '0.0.0.0' })).toBe(true);
    expect(isDraftChanged('port', settings, { port: '20128' })).toBe(false);
    expect(changedSettingKeys(settings, drafts, ['port'])).toEqual(['request-retry']);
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

describe('settings editor rendering', () => {
  const editorProps = {
    settings: { port: '20128', 'request-retry': '3' },
    envOnly: ['port'],
    drafts: { port: '9000', 'request-retry': '5' },
    savingKey: null,
    disabled: false,
    onDraftChange: noop,
    onSave: noop,
    onSaveAll: noop,
    onReset: noop,
  };

  test('renders editable key/value rows with a per-row save action and no YAML editor', () => {
    const markup = renderToStaticMarkup(createElement(SettingsEditor, editorProps));
    expect(markup).toContain('data-testid="settings-row"');
    expect(markup).toContain('9000');
    expect(markup).toContain('value="5"');
    expect(markup).toContain(i18n.t('config_management.settings.save'));
    expect(markup).not.toContain('config.yaml');
    expect(markup).not.toContain('<textarea');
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

describe('environment and transfer cards', () => {
  test('environment values are read-only and env-only keys are badged', () => {
    const markup = renderToStaticMarkup(
      createElement(EnvTable, { env: { port: '20128', log_level: 'info' }, envOnly: ['port'] })
    );
    expect(markup.match(/data-testid="env-row"/g)?.length).toBe(2);
    expect(markup).toContain('20128');
    expect(markup).toContain('ENV only · restart required');
    expect(markup).not.toContain('<input');
  });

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
