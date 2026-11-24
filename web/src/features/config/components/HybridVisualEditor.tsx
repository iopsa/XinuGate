import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { ToggleSwitch } from '@/components/ui/ToggleSwitch';
import {
  IconCode,
  IconKey,
  IconNetwork,
  IconSatellite,
  IconScrollText,
  IconShield,
  IconSlidersHorizontal,
} from '@/components/ui/icons';
import {
  HYBRID_TAB_IDS,
  resolveFieldOwner,
  type ConfigFieldDef,
  type ConfigOwnership,
  type HybridTabId,
} from '../hybrid';
import styles from './HybridVisualEditor.module.scss';

const TAB_ICONS = {
  common: IconSlidersHorizontal,
  connectivity: IconKey,
  network: IconNetwork,
  logging: IconScrollText,
  streaming: IconSatellite,
  payload: IconCode,
  advanced: IconShield,
} as const;

type Props = {
  ownership: ConfigOwnership;
  fields: ConfigFieldDef[];
  activeTab: HybridTabId;
  onTabChange: (tab: HybridTabId) => void;
  disabled: boolean;
  getValue: (field: ConfigFieldDef) => string;
  setValue: (field: ConfigFieldDef, value: string) => void;
  dirtyPaths: ReadonlySet<string>;
};

function FieldControl({
  field,
  value,
  disabled,
  onChange,
}: {
  field: ConfigFieldDef;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  if (field.type === 'bool') {
    return (
      <ToggleSwitch
        checked={value === 'true'}
        onChange={(next) => onChange(next ? 'true' : 'false')}
        disabled={disabled}
        ariaLabel={field.label}
      />
    );
  }
  if (field.type === 'select' && field.options) {
    return (
      <Select
        value={value}
        options={field.options}
        onChange={onChange}
        disabled={disabled}
        ariaLabel={field.label}
      />
    );
  }
  return (
    <Input
      type={field.type === 'number' ? 'number' : 'text'}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      disabled={disabled}
      aria-label={field.label}
    />
  );
}

export function HybridVisualEditor({
  ownership,
  fields,
  activeTab,
  onTabChange,
  disabled,
  getValue,
  setValue,
  dirtyPaths,
}: Props) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [jumpTarget, setJumpTarget] = useState<string | null>(null);

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    return fields.filter(
      (field) =>
        field.label.toLowerCase().includes(needle) ||
        field.path.toLowerCase().includes(needle) ||
        field.id.includes(needle)
    );
  }, [fields, query]);

  useEffect(() => {
    if (!jumpTarget) return;
    const node = document.getElementById(`hybrid-field-${jumpTarget}`);
    if (node) {
      node.scrollIntoView({ behavior: 'smooth', block: 'center' });
      node.classList.add(styles.flash);
      window.setTimeout(() => node.classList.remove(styles.flash), 1800);
    }
    setJumpTarget(null);
  }, [jumpTarget, activeTab]);

  const jump = (field: ConfigFieldDef) => {
    onTabChange(field.tab);
    setJumpTarget(field.id);
  };

  const visibleFields = fields.filter((field) => field.tab === activeTab);
  const groups = [...new Set(visibleFields.map((field) => field.group))];

  return (
    <div className={styles.root}>
      <div className={styles.controls}>
        <div className={styles.tabs} role="tablist" aria-label="Config sections">
          {HYBRID_TAB_IDS.map((id) => {
            const Icon = TAB_ICONS[id];
            const count = visibleDirtyCount(id, dirtyPaths, fields);
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={id === activeTab}
                className={`${styles.tab} ${id === activeTab ? styles.tabActive : ''}`}
                onClick={() => onTabChange(id)}
              >
                <Icon size={14} aria-hidden="true" />
                <span>{t(`config_management.visual.sections.${id}.title`)}</span>
                {count > 0 && <span className={styles.tabDot}>{count}</span>}
              </button>
            );
          })}
        </div>
        <div className={styles.search}>
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('config_management.visual.search.placeholder')}
            aria-label={t('config_management.visual.search.placeholder')}
            disabled={disabled}
          />
          {query.trim() && (
            <div className={styles.searchResults} role="listbox">
              {matches.length === 0 ? (
                <div className={styles.searchEmpty}>
                  {t('config_management.visual.search.no_results')}
                </div>
              ) : (
                matches.slice(0, 12).map((field) => (
                  <Button
                    key={field.id}
                    variant="ghost"
                    size="sm"
                    className={styles.searchResult}
                    onClick={() => jump(field)}
                  >
                    {field.label} <span className={styles.searchPath}>{field.path}</span>
                  </Button>
                ))
              )}
            </div>
          )}
        </div>
      </div>

      <div className={styles.sections} role="tabpanel">
        {groups.map((group) => (
          <section key={group} className={styles.card}>
            <h3 className={styles.cardTitle}>{group}</h3>
            {visibleFields
              .filter((field) => field.group === group)
              .map((field) => {
                const resolved = resolveFieldOwner(field, ownership);
                const value = getValue(field);
                return (
                  <div
                    key={field.id}
                    id={`hybrid-field-${field.id}`}
                    className={styles.field}
                    data-testid="hybrid-field"
                    data-path={field.path}
                  >
                    <div className={styles.fieldInfo}>
                      <label className={styles.fieldLabel}>{field.label}</label>
                      <code className={styles.fieldPath}>{field.path}</code>
                      {field.hint && <p className={styles.fieldHint}>{field.hint}</p>}
                    </div>
                    <div className={styles.fieldControl}>
                      <FieldControl
                        field={field}
                        value={value}
                        disabled={disabled || resolved.owner === 'env'}
                        onChange={(next) => setValue(field, next)}
                      />
                      <span
                        className={`${styles.badge} ${
                          resolved.owner === 'yaml' ? styles.badgeInfo : styles.badgeWarning
                        }`}
                      >
                        {resolved.owner === 'sqlite'
                          ? 'Managed by settings'
                          : resolved.owner === 'env'
                            ? 'ENV only'
                            : 'config document'}
                      </span>
                      {dirtyPaths.has(field.path) && (
                        <span className={`${styles.badge} ${styles.badgeSuccess}`}>Unsaved</span>
                      )}
                    </div>
                  </div>
                );
              })}
          </section>
        ))}
      </div>
    </div>
  );
}

function visibleDirtyCount(
  tab: HybridTabId,
  dirtyPaths: ReadonlySet<string>,
  fields: ConfigFieldDef[]
): number {
  return fields.filter((field) => field.tab === tab && dirtyPaths.has(field.path)).length;
}
