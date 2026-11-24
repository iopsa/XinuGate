import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  IconChevronDown,
  IconDownload,
  IconNetwork,
  IconSettings,
  IconShield,
  IconSlidersHorizontal,
  IconTerminal,
  IconTimer,
  IconUpload,
} from '@/components/ui/icons';
import type { SettingDefinition } from '@/services/api/settings';
import { SectionCard } from './SectionCard';
import {
  buildSettingGroups,
  changedSettingKeys,
  draftValue,
  getSettingControl,
  isDraftChanged,
  isEnvOnlyKey,
  settingChoices,
  settingDescription,
  settingLabel,
  type SettingGroupId,
} from '../settingsView';
import styles from './SettingsView.module.scss';

// CSS-module class lookups can be non-string in server-side test runtimes.
const cx = (value: unknown): string => (typeof value === 'string' ? value : '');

const GROUP_ICONS: Record<SettingGroupId, typeof IconSettings> = {
  general: IconSlidersHorizontal,
  requests: IconTimer,
  management: IconShield,
  storage: IconSettings,
  server: IconNetwork,
  advanced: IconTerminal,
};

const GROUP_LABEL_KEYS: Record<SettingGroupId, string> = {
  general: 'config_management.settings.group_general',
  requests: 'config_management.settings.group_requests',
  management: 'config_management.settings.group_management',
  storage: 'config_management.settings.group_storage',
  server: 'config_management.settings.group_server',
  advanced: 'config_management.settings.group_advanced',
};

export type SettingsEditorProps = {
  settings: Record<string, string>;
  envOnly: readonly string[];
  definitions?: Record<string, SettingDefinition>;
  drafts: Record<string, string>;
  savingKey: string | null;
  disabled: boolean;
  onDraftChange: (key: string, value: string) => void;
  onSaveAll: () => void;
  onReset: () => void;
};

type SettingRowProps = {
  settingKey: string;
  value: string;
  definition?: SettingDefinition;
  readOnly: boolean;
  changed: boolean;
  disabled: boolean;
  onDraftChange: (key: string, value: string) => void;
};

function SettingRow({
  settingKey,
  value,
  definition,
  readOnly,
  changed,
  disabled,
  onDraftChange,
}: SettingRowProps) {
  const { t } = useTranslation();
  const control = getSettingControl(settingKey, definition ? { [settingKey]: definition } : {});
  const inputId = `setting-value-${settingKey}`;
  const label = settingLabel(settingKey);
  const description = settingDescription(settingKey, definition ? { [settingKey]: definition } : {});
  const locked = readOnly || disabled;

  const change = (next: string) => onDraftChange(settingKey, next);

  let field;
  if (control === 'switch') {
    const checked = value === 'true';
    field = (
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={t('config_management.settings.value_label', { key: label })}
        className={`${styles.switch} ${checked ? styles.switchOn : ''}`}
        onClick={() => change(checked ? 'false' : 'true')}
        disabled={locked}
      >
        <span className={styles.switchKnob} />
      </button>
    );
  } else if (control === 'select') {
    field = (
      <select
        id={inputId}
        className={styles.select}
        value={value}
        disabled={locked}
        aria-label={t('config_management.settings.value_label', { key: label })}
        onChange={(event) => change(event.target.value)}
      >
        {settingChoices(settingKey).map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    );
  } else if (control === 'number') {
    field = (
      <input
        id={inputId}
        className={styles.number}
        type="number"
        min={0}
        value={value}
        readOnly={locked}
        disabled={locked}
        aria-label={t('config_management.settings.value_label', { key: label })}
        onChange={(event) => change(event.target.value)}
      />
    );
  } else {
    field = (
      <input
        id={inputId}
        className={styles.input}
        type="text"
        value={value}
        readOnly={locked}
        disabled={locked}
        aria-label={t('config_management.settings.value_label', { key: label })}
        onChange={(event) => change(event.target.value)}
      />
    );
  }

  return (
    <div className={styles.row} data-testid="settings-row" data-key={settingKey}>
      <div className={styles.rowInfo}>
        <label className={cx(styles.label)} htmlFor={inputId}>
          {label}
        </label>
        {description ? <p className={styles.description}>{description}</p> : null}
        <div className={styles.meta}>
          <code className={styles.key}>{settingKey}</code>
          {readOnly ? (
            <span className={`${styles.badge} ${styles.badgeAmber}`} data-testid="env-only-badge">
              {t('config_management.settings.env_only_badge')}
            </span>
          ) : null}
          {definition?.Restart && !readOnly ? (
            <span className={styles.badge}>{t('config_management.settings.restart_badge')}</span>
          ) : null}
          {changed ? (
            <span className={`${styles.badge} ${styles.badgeAmber}`}>
              {t('config_management.settings.dirty_badge')}
            </span>
          ) : null}
        </div>
        {readOnly ? (
          <p className={styles.readonlyNote} data-testid="readonly-note">
            {t('config_management.settings.readonly_note')}
          </p>
        ) : null}
      </div>
      <div className={styles.actionCell}>{field}</div>
    </div>
  );
}

export function SettingsEditor({
  settings,
  envOnly,
  definitions = {},
  drafts,
  savingKey,
  disabled,
  onDraftChange,
  onSaveAll,
  onReset,
}: SettingsEditorProps) {
  const { t } = useTranslation();
  const [activeGroup, setActiveGroup] = useState<'all' | SettingGroupId>('all');
  const dirtyKeys = changedSettingKeys(settings, drafts, envOnly);
  const allGroups = useMemo(() => buildSettingGroups(settings, envOnly), [envOnly, settings]);
  const groups = useMemo(
    () => (activeGroup === 'all' ? allGroups : allGroups.filter((group) => group.id === activeGroup)),
    [activeGroup, allGroups]
  );

  return (
    <div className={styles.editor}>
      <div className={styles.topNav}>
        <div className={styles.tabs} role="tablist" aria-label={t('config_management.settings.group_aria')}>
          <button
            type="button"
            role="tab"
            aria-selected={activeGroup === 'all'}
            className={activeGroup === 'all' ? styles.tabActive : styles.tab}
            onClick={() => setActiveGroup('all')}
          >
            {t('config_management.settings.group_all')}
          </button>
          {allGroups.map((group) => {
            const groupDirty = group.keys.filter((key) => dirtyKeys.includes(key)).length;
            return (
              <button
                key={group.id}
                type="button"
                role="tab"
                aria-selected={activeGroup === group.id}
                className={activeGroup === group.id ? styles.tabActive : styles.tab}
                onClick={() => setActiveGroup(group.id)}
              >
                {t(GROUP_LABEL_KEYS[group.id])}
                {groupDirty > 0 ? <span className={styles.tabDirty} aria-label={t('config_management.settings.dirty_badge')} /> : null}
              </button>
            );
          })}
        </div>
      </div>
      <div className={styles.toolbar}>
        <div className={styles.toolbarActions}>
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
      </div>

      {groups.length === 0 ? (
        <p className={styles.empty}>{t('config_management.settings.empty')}</p>
      ) : (
        <div className={styles.grid}>
          {groups.map((group) => {
            const Icon = GROUP_ICONS[group.id];
            return (
              <SectionCard
                key={group.id}
                title={t(GROUP_LABEL_KEYS[group.id])}
                description={t('config_management.settings.group_description', {
                  count: group.keys.length,
                })}
                icon={<Icon size={14} />}
              >
                <div className={styles.rows}>
                  {group.keys.map((key) => (
                    <SettingRow
                      key={key}
                      settingKey={key}
                      value={draftValue(key, settings, drafts)}
                      definition={definitions[key]}
                      readOnly={isEnvOnlyKey(key, envOnly)}
                      changed={isDraftChanged(key, settings, drafts)}
                      disabled={disabled}
                      onDraftChange={onDraftChange}
                    />
                  ))}
                </div>
              </SectionCard>
            );
          })}
        </div>
      )}

      {dirtyKeys.length > 0 ? (
        <div className={styles.dirtyBar} role="status">
          <span>{t('config_management.settings.dirty_bar', { count: dirtyKeys.length })}</span>
          <button type="button" className={styles.ghostButton} onClick={onReset} disabled={disabled}>
            {t('config_management.actions.discard')}
          </button>
          <button
            type="button"
            className={styles.primaryButton}
            onClick={onSaveAll}
            disabled={disabled || savingKey !== null}
          >
            {t('config_management.actions.save')}
          </button>
        </div>
      ) : null}
    </div>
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
    <details className={styles.details}>
      <summary className={styles.summary}>
        <IconDownload size={14} />
        {t('config_management.settings.transfer_title')}
        <IconChevronDown size={13} className={styles.chevron} />
      </summary>
      <div className={styles.detailsBody}>
        <p className={styles.hint}>{t('config_management.settings.transfer_description')}</p>
        <div className={styles.toolbar}>
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={onExport}
            disabled={disabled || exporting}
          >
            <IconDownload size={14} />
            {exporting ? t('config_management.settings.exporting') : t('config_management.settings.export')}
          </button>
          <button
            type="button"
            className={styles.primaryButton}
            onClick={onImport}
            disabled={disabled || importing || !importText.trim()}
          >
            <IconUpload size={14} />
            {importing ? t('config_management.settings.importing') : t('config_management.settings.import')}
          </button>
        </div>
        <label className={cx(styles.field)}>
          <span className={styles.fieldLabel}>{t('config_management.settings.export_label')}</span>
          <textarea
            className={styles.textarea}
            data-testid="export-textarea"
            readOnly
            rows={5}
            spellCheck={false}
            value={exportText}
            placeholder={t('config_management.settings.export_placeholder')}
          />
        </label>
        <label className={cx(styles.field)}>
          <span className={styles.fieldLabel}>{t('config_management.settings.import_label')}</span>
          <textarea
            className={styles.textarea}
            data-testid="import-textarea"
            rows={5}
            spellCheck={false}
            value={importText}
            placeholder={t('config_management.settings.import_placeholder')}
            onChange={(event) => onImportTextChange(event.target.value)}
          />
        </label>
      </div>
    </details>
  );
}
