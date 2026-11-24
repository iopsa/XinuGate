import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useRevealGroup } from '@/hooks/motion';
import { useNotificationStore } from '@/stores';
import { settingsApi } from '@/services/api/settings';
import { buildHeaderMeta, resolveStatus } from './uiState';
import { formatExportJson, parseImportText } from './settingsView';
import { ConfigHeader } from './components/ConfigHeader';
import { ImportExportCard } from './components/SettingsView';
import { HybridVisualEditor } from './components/HybridVisualEditor';
import { HybridSourceEditor } from './components/HybridSourceEditor';
import { HybridDiffModal } from './components/HybridDiffModal';
import { useHybridConfig } from './hooks/useHybridConfig';
import { HYBRID_FIELDS } from './hybrid';
import styles from './ConfigPage.module.scss';

// Hybrid Config page: the Management Center layout (seven sections, field
// search, Visual/Source modes, diff preview and floating save bar) is backed by
// a mixed store. SQLite settings and ENV values stay authoritative for the keys
// XinuGate owns; config.yaml remains the source of truth for every other field.
export function ConfigPage() {
  const { t } = useTranslation();
  const showNotification = useNotificationStore((state) => state.showNotification);
  const revealRef = useRevealGroup<HTMLDivElement>();
  const config = useHybridConfig();

  const [exportText, setExportText] = useState('');
  const [importText, setImportText] = useState('');
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);

  const loadConfig = config.load;
  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const handleExport = useCallback(async () => {
    setExporting(true);
    try {
      const data = await settingsApi.exportSettings();
      setExportText(formatExportJson(data ?? {}));
      showNotification(t('config_management.settings.export_success'), 'success');
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : '';
      showNotification(`${t('config_management.settings.export_failed')}: ${message}`, 'error');
    } finally {
      setExporting(false);
    }
  }, [showNotification, t]);

  const handleImport = useCallback(async () => {
    const parsed = parseImportText(importText);
    if (!parsed.ok) {
      showNotification(t('config_management.settings.import_invalid'), 'error');
      return;
    }
    setImporting(true);
    try {
      await settingsApi.importSettings(parsed.values);
      await config.load();
      setImportText('');
      showNotification(
        t('config_management.settings.import_success', { count: Object.keys(parsed.values).length }),
        'success'
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : '';
      showNotification(`${t('config_management.settings.import_failed')}: ${message}`, 'error');
    } finally {
      setImporting(false);
    }
  }, [config, importText, showNotification, t]);

  const status = resolveStatus({
    disconnected: config.disabled && !config.loading,
    loading: config.loading,
    loadFailed: Boolean(config.error),
    yamlError: false,
    validationBlocked: false,
    saving: config.saving,
    dirty: config.isDirty,
  });
  const headerMeta = useMemo(
    () =>
      buildHeaderMeta({
        fieldCount: HYBRID_FIELDS.length + Object.keys(config.snapshot?.settings || {}).length,
        status,
        dirtyCount: config.changedSettingKeys.length + (config.yamlDirty ? 1 : 0),
        sourceDirty: config.mode === 'source' && config.yamlDirty,
        errorCount: 0,
      }),
    [
      config.changedSettingKeys.length,
      config.mode,
      config.snapshot,
      config.yamlDirty,
      status,
    ]
  );

  const lockedPaths = useMemo(
    () =>
      [
        ...config.ownership.sqlite.map((field) => field.path),
        ...config.ownership.env_only.map((field) => field.path),
      ].filter((path, index, all) => all.indexOf(path) === index),
    [config.ownership]
  );

  const requestSave = () => {
    if (config.mode === 'source') {
      config.setMode('visual');
    }
    config.setDiffOpen(true);
  };

  return (
    <div className={styles.page} ref={revealRef}>
      <div data-reveal>
        <ConfigHeader
          meta={headerMeta}
          reloadDisabled={config.disabled}
          reloading={config.loading}
          onReload={() => void config.load()}
          extraActions={
            config.snapshot ? (
              <span className={styles.encryptionBadge}>
                {t(
                  config.snapshot.encrypted
                    ? 'config_management.settings.encrypted'
                    : 'config_management.settings.not_encrypted'
                )}
              </span>
            ) : null
          }
        />
      </div>

      {config.error && (
        <div className="error-box" role="alert">
          {config.error}
        </div>
      )}

      <div className={styles.panel}>
        <div className={styles.modeBar} data-reveal>
          <span className={styles.modeLabel}>{t('config_management.mode.label')}</span>
          <div className={styles.segmented} role="group" aria-label={t('config_management.mode.label')}>
            <button
              type="button"
              aria-pressed={config.mode === 'visual'}
              className={config.mode === 'visual' ? styles.segmentActive : ''}
              onClick={() => config.setMode('visual')}
            >
              {t('config_management.mode.visual')}
            </button>
            <button
              type="button"
              aria-pressed={config.mode === 'source'}
              className={config.mode === 'source' ? styles.segmentActive : ''}
              onClick={() => config.setMode('source')}
            >
              {t('config_management.mode.source')}
            </button>
          </div>
          <span className={styles.modeHint}>
            {config.mode === 'visual'
              ? 'Visual fields are routed to SQLite, ENV or config.yaml automatically.'
              : 'Source edits are written to config.yaml. Locked paths are restored on save.'}
          </span>
        </div>

        <div data-reveal>
          {config.mode === 'visual' ? (
            <HybridVisualEditor
              ownership={config.ownership}
              activeTab={config.activeTab}
              onTabChange={config.setActiveTab}
              disabled={config.disabled}
              getValue={config.getFieldValue}
              setValue={config.setFieldValue}
              dirtyPaths={config.dirtyPaths}
            />
          ) : (
            <div className={styles.sourcePanel}>
              <details className={styles.lockedDetails}>
                <summary>
                  {lockedPaths.length} fields managed by SQLite or ENV (locked on save)
                </summary>
                <ul>
                  {lockedPaths.map((path) => (
                    <li key={path}>
                      <code>{path}</code>
                    </li>
                  ))}
                </ul>
              </details>
              <HybridSourceEditor
                value={config.sourceText}
                onChange={config.setSourceText}
                disabled={config.disabled}
                placeholder={t('config_management.editor_placeholder')}
              />
            </div>
          )}
        </div>

        <div data-reveal>
          <ImportExportCard
            exportText={exportText}
            importText={importText}
            exporting={exporting}
            importing={importing}
            disabled={config.disabled}
            onExport={() => void handleExport()}
            onImport={() => void handleImport()}
            onImportTextChange={setImportText}
          />
        </div>
      </div>

      {config.isDirty && (
        <div className={styles.saveBar} role="region" aria-label="Unsaved changes">
          <span>
            {t('config_management.settings.dirty_bar', {
              count: config.changedSettingKeys.length + (config.yamlDirty ? 1 : 0),
            })}
          </span>
          <button type="button" className={styles.discardButton} onClick={config.discard} disabled={config.saving}>
            {t('config_management.actions.discard')}
          </button>
          <button type="button" className={styles.saveButton} onClick={requestSave} disabled={config.saving}>
            {t('config_management.actions.save')}
          </button>
        </div>
      )}

      <HybridDiffModal
        open={config.diffOpen}
        original={config.originalYaml}
        modified={config.draftYaml}
        loading={config.saving}
        onConfirm={() => void config.save()}
        onCancel={() => config.setDiffOpen(false)}
      />
    </div>
  );
}
