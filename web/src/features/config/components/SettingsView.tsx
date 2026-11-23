import { useTranslation } from 'react-i18next';
import { IconDownload, IconUpload } from '@/components/ui/icons';
import { SectionCard } from './SectionCard';
import {
  buildEnvRows,
  changedSettingKeys,
  draftValue,
  isDraftChanged,
  isEnvOnlyKey,
  sortSettingKeys,
} from '../settingsView';
import styles from './SettingsView.module.scss';

export type SettingsEditorProps = {
  settings: Record<string, string>;
  envOnly: readonly string[];
  drafts: Record<string, string>;
  savingKey: string | null;
  disabled: boolean;
  onDraftChange: (key: string, value: string) => void;
  onSave: (key: string) => void;
  onSaveAll: () => void;
  onReset: () => void;
};

export function SettingsEditor({
  settings,
  envOnly,
  drafts,
  savingKey,
  disabled,
  onDraftChange,
  onSave,
  onSaveAll,
  onReset,
}: SettingsEditorProps) {
  const { t } = useTranslation();
  const keys = sortSettingKeys(settings);
  const dirtyKeys = changedSettingKeys(settings, drafts, envOnly);

  return (
    <SectionCard
      indexLabel="01"
      title={t('config_management.settings.sqlite_title')}
      description={t('config_management.settings.sqlite_description')}
    >
      <div className={styles.toolbar}>
        <button
          type="button"
          className={styles.ghostButton}
          onClick={onReset}
          disabled={disabled || dirtyKeys.length === 0}
        >
          {t('config_management.settings.reset')}
        </button>
        <button
          type="button"
          className={styles.primaryButton}
          onClick={onSaveAll}
          disabled={disabled || dirtyKeys.length === 0 || savingKey !== null}
        >
          {t('config_management.settings.save_all')}
        </button>
      </div>

      {keys.length === 0 ? (
        <p className={styles.empty}>{t('config_management.settings.empty')}</p>
      ) : (
        <div className={styles.rows}>
          {keys.map((key, index) => {
            const readOnly = isEnvOnlyKey(key, envOnly);
            const changed = isDraftChanged(key, settings, drafts);
            const inputId = `setting-value-${index}`;
            return (
              <div className={styles.row} key={key} data-testid="settings-row" data-key={key}>
                <label className={styles.keyCell} htmlFor={inputId}>
                  <code>{key}</code>
                  {readOnly ? (
                    <span className={styles.envOnlyBadge} data-testid="env-only-badge">
                      {t('config_management.settings.env_only_badge')}
                    </span>
                  ) : null}
                </label>
                <div className={styles.valueCell}>
                  <input
                    id={inputId}
                    className={styles.input}
                    type="text"
                    value={draftValue(key, settings, drafts)}
                    readOnly={readOnly || disabled}
                    aria-label={t('config_management.settings.value_label', { key })}
                    onChange={(event) => onDraftChange(key, event.target.value)}
                  />
                  {readOnly ? (
                    <p className={styles.readonlyNote} data-testid="readonly-note">
                      {t('config_management.settings.readonly_note')}
                    </p>
                  ) : null}
                </div>
                <div className={styles.actionCell}>
                  <button
                    type="button"
                    className={styles.saveButton}
                    onClick={() => onSave(key)}
                    disabled={disabled || readOnly || !changed || savingKey !== null}
                  >
                    {savingKey === key
                      ? t('config_management.settings.saving')
                      : t('config_management.settings.save')}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </SectionCard>
  );
}

export type EnvTableProps = {
  env: Record<string, string>;
  envOnly: readonly string[];
};

export function EnvTable({ env, envOnly }: EnvTableProps) {
  const { t } = useTranslation();
  const rows = buildEnvRows(env, envOnly);

  return (
    <SectionCard
      indexLabel="02"
      title={t('config_management.settings.env_title')}
      description={t('config_management.settings.env_description')}
    >
      {rows.length === 0 ? (
        <p className={styles.empty}>{t('config_management.settings.empty_env')}</p>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">{t('config_management.settings.key_header')}</th>
                <th scope="col">{t('config_management.settings.value_header')}</th>
                <th scope="col">{t('config_management.settings.status_header')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key} data-testid="env-row" data-key={row.key}>
                  <td className={styles.keyColumn}>
                    <code>{row.key}</code>
                  </td>
                  <td className={styles.envValue}>{row.value || '—'}</td>
                  <td>
                    {row.envOnly ? (
                      <span className={styles.envOnlyBadge} data-testid="env-only-badge">
                        {t('config_management.settings.env_only_badge')}
                      </span>
                    ) : (
                      <span className={styles.muted}>
                        {t('config_management.settings.env_runtime')}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </SectionCard>
  );
}

export type ImportExportProps = {
  exportText: string;
  importText: string;
  exporting: boolean;
  importing: boolean;
  disabled: boolean;
  onExport: () => void;
  onImport: () => void;
  onImportTextChange: (value: string) => void;
};

export function ImportExportCard({
  exportText,
  importText,
  exporting,
  importing,
  disabled,
  onExport,
  onImport,
  onImportTextChange,
}: ImportExportProps) {
  const { t } = useTranslation();

  return (
    <SectionCard
      indexLabel="03"
      title={t('config_management.settings.transfer_title')}
      description={t('config_management.settings.transfer_description')}
    >
      <div className={styles.toolbar}>
        <button
          type="button"
          className={styles.secondaryButton}
          onClick={onExport}
          disabled={disabled || exporting}
        >
          <IconDownload size={14} />
          {exporting
            ? t('config_management.settings.exporting')
            : t('config_management.settings.export')}
        </button>
        <button
          type="button"
          className={styles.primaryButton}
          onClick={onImport}
          disabled={disabled || importing || !importText.trim()}
        >
          <IconUpload size={14} />
          {importing
            ? t('config_management.settings.importing')
            : t('config_management.settings.import')}
        </button>
      </div>
      <label className={styles.field}>
        <span className={styles.fieldLabel}>
          {t('config_management.settings.export_label')}
        </span>
        <textarea
          className={styles.textarea}
          data-testid="export-textarea"
          readOnly
          rows={6}
          spellCheck={false}
          value={exportText}
          placeholder={t('config_management.settings.export_placeholder')}
        />
      </label>
      <label className={styles.field}>
        <span className={styles.fieldLabel}>
          {t('config_management.settings.import_label')}
        </span>
        <textarea
          className={styles.textarea}
          data-testid="import-textarea"
          rows={6}
          spellCheck={false}
          value={importText}
          placeholder={t('config_management.settings.import_placeholder')}
          onChange={(event) => onImportTextChange(event.target.value)}
        />
      </label>
    </SectionCard>
  );
}
