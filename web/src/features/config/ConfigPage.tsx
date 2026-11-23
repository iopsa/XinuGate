import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useRevealGroup } from '@/hooks/motion';
import { useAuthStore, useNotificationStore } from '@/stores';
import { settingsApi, type SettingsSnapshot } from '@/services/api/settings';
import { buildHeaderMeta, resolveStatus } from './uiState';
import { changedSettingKeys, formatExportJson, isEnvOnlyKey, parseImportText } from './settingsView';
import { ConfigHeader } from './components/ConfigHeader';
import { EnvTable, ImportExportCard, SettingsEditor } from './components/SettingsView';
import styles from './ConfigPage.module.scss';

// The Config page manages the ENV + SQLite configuration system. SQLite-backed
// settings are edited here; bootstrap values that come from environment
// variables are shown read-only. No raw config.yaml source editor is rendered.
export function ConfigPage() {
  const { t } = useTranslation();
  const showNotification = useNotificationStore((state) => state.showNotification);
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const revealRef = useRevealGroup<HTMLDivElement>();

  const [snapshot, setSnapshot] = useState<SettingsSnapshot | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [exportText, setExportText] = useState('');
  const [importText, setImportText] = useState('');
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);

  const disabled = connectionStatus !== 'connected';
  const settings = snapshot?.settings ?? {};
  const env = snapshot?.env ?? {};
  const envOnly = snapshot?.env_only ?? [];

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await settingsApi.getSettings();
      setSnapshot({
        settings: data?.settings ?? {},
        env: data?.env ?? {},
        env_only: Array.isArray(data?.env_only) ? data.env_only : [],
        encrypted: Boolean(data?.encrypted),
      });
      setDrafts({});
      setExportText('');
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : '';
      setError(`${t('config_management.settings.load_failed')}${message ? `: ${message}` : ''}`);
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const handleDraftChange = useCallback((key: string, value: string) => {
    setDrafts((previous) => ({ ...previous, [key]: value }));
  }, []);

  const handleSaveOne = useCallback(
    async (key: string) => {
      if (savingKey !== null || isEnvOnlyKey(key, envOnly)) return;
      const value = drafts[key] ?? settings[key] ?? '';
      setSavingKey(key);
      try {
        await settingsApi.putSetting(key, value);
        setSnapshot((previous) =>
          previous
            ? { ...previous, settings: { ...previous.settings, [key]: value } }
            : previous
        );
        setDrafts((previous) => {
          const next = { ...previous };
          delete next[key];
          return next;
        });
        setExportText('');
        showNotification(t('config_management.settings.save_success', { key }), 'success');
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : '';
        showNotification(`${t('config_management.settings.save_failed')}: ${message}`, 'error');
      } finally {
        setSavingKey(null);
      }
    },
    [drafts, envOnly, savingKey, settings, showNotification, t]
  );

  const handleSaveAll = useCallback(async () => {
    const keys = changedSettingKeys(settings, drafts, envOnly);
    if (keys.length === 0 || savingKey !== null) return;
    setSavingKey('*');
    try {
      for (const key of keys) {
        await settingsApi.putSetting(key, drafts[key] ?? settings[key] ?? '');
      }
      await loadSettings();
      showNotification(t('config_management.settings.save_all_success', { count: keys.length }), 'success');
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : '';
      showNotification(`${t('config_management.settings.save_failed')}: ${message}`, 'error');
      await loadSettings();
    } finally {
      setSavingKey(null);
    }
  }, [drafts, envOnly, loadSettings, savingKey, settings, showNotification, t]);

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
      await loadSettings();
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
  }, [importText, loadSettings, showNotification, t]);

  const dirtyCount = changedSettingKeys(settings, drafts, envOnly).length;
  const status = resolveStatus({
    disconnected: disabled,
    loading,
    loadFailed: Boolean(error),
    yamlError: false,
    validationBlocked: false,
    saving: savingKey !== null,
    dirty: dirtyCount > 0,
  });
  const headerMeta = useMemo(
    () =>
      buildHeaderMeta({
        fieldCount: Object.keys(settings).length,
        status,
        dirtyCount,
        sourceDirty: false,
        errorCount: 0,
      }),
    [dirtyCount, settings, status]
  );

  return (
    <div className={styles.page} ref={revealRef}>
      <div data-reveal>
        <ConfigHeader
          meta={headerMeta}
          reloadDisabled={disabled || loading || savingKey !== null}
          reloading={loading}
          onReload={() => void loadSettings()}
          extraActions={
            snapshot ? (
              <span className={styles.encryptionBadge}>
                {t(
                  snapshot.encrypted
                    ? 'config_management.settings.encrypted'
                    : 'config_management.settings.not_encrypted'
                )}
              </span>
            ) : null
          }
        />
      </div>

      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}

      <div className={styles.panel}>
        <div data-reveal>
          <SettingsEditor
            settings={settings}
            envOnly={envOnly}
            drafts={drafts}
            savingKey={savingKey}
            disabled={disabled || loading}
            onDraftChange={handleDraftChange}
            onSave={(key) => void handleSaveOne(key)}
            onSaveAll={() => void handleSaveAll()}
            onReset={() => setDrafts({})}
          />
        </div>
        <div data-reveal>
          <EnvTable env={env} envOnly={envOnly} />
        </div>
        <div data-reveal>
          <ImportExportCard
            exportText={exportText}
            importText={importText}
            exporting={exporting}
            importing={importing}
            disabled={disabled || loading || savingKey !== null}
            onExport={() => void handleExport()}
            onImport={() => void handleImport()}
            onImportTextChange={setImportText}
          />
        </div>
      </div>
    </div>
  );
}
