import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { ToggleSwitch } from '@/components/ui/ToggleSwitch';
import {
  IconAlertTriangle,
  IconLoader2,
  IconLock,
} from '@/components/ui/icons';
import { DISABLE_ALL_RULE, isWildcardRule } from '@/components/excludedModels';
import type { CredentialCard, ModelRow } from './modelsCatalog';
import type { CatalogEntryState, ChannelCatalogState, FileRuleState } from './useModelsCatalog';
import { resolveModelDisplayName } from '@/utils/models';
import styles from './CredentialModelCard.module.scss';

const PREVIEW_ROW_LIMIT = 15;

const originLabelKey: Record<ModelRow['origin'], string> = {
  configured: 'origin.configured',
  discovered: 'origin.discovered',
  catalog: 'origin.catalog',
  rule: 'origin.rule',
};

interface CredentialModelCardProps {
  card: CredentialCard;
  rows: ModelRow[];
  catalog?: CatalogEntryState;
  togglingKeys: ReadonlySet<string>;
  query: string;
  fileState?: FileRuleState;
  channelState?: ChannelCatalogState;
  globalRulesPending?: boolean;
  /** Credential label row — shown only when a provider group holds several credentials. */
  showHeader?: boolean;
  onToggle: (card: CredentialCard, row: ModelRow, nextEnabled: boolean) => void;
  onRetryFile?: (card: CredentialCard) => void;
  onOpenGlobalRules?: () => void;
}

/** Primary row label: an explicit alias wins, otherwise the automatic label. */
const rowLabel = (row: ModelRow): string => {
  const alias = (row.alias ?? '').trim();
  if (alias) return alias;
  return resolveModelDisplayName(row.id, null) || row.id;
};

const matchQuery = (row: ModelRow, query: string): boolean => {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  return (
    row.id.toLowerCase().includes(normalized) ||
    rowLabel(row).toLowerCase().includes(normalized)
  );
};

export function CredentialModelCard({
  card,
  rows,
  catalog,
  togglingKeys,
  query,
  fileState,
  channelState,
  globalRulesPending,
  showHeader = false,
  onToggle,
  onRetryFile,
  onOpenGlobalRules,
}: CredentialModelCardProps) {
  const { t } = useTranslation();
  const [expandedRows, setExpandedRows] = useState(false);

  const visibleRows = useMemo(() => rows.filter((row) => matchQuery(row, query)), [rows, query]);
  const onCount = rows.filter((row) => !row.excluded).length;
  const offCount = rows.length - onCount;
  const totalsMatchQuery = Boolean(query.trim());
  const showRows = totalsMatchQuery ? visibleRows : expandedRows ? rows : rows.slice(0, PREVIEW_ROW_LIMIT);
  const hiddenRowCount = rows.length - PREVIEW_ROW_LIMIT;
  const toggleKey = (row: ModelRow) => `${card.id}::${row.id}`;

  const fileOnlyRuleCount = rows.filter((row) => row.fileOnlyRule).length;

  const lockHint = (row: ModelRow): string | null => {
    if (!row.locked) return null;
    if (card.lockDisabled) return t('models_page.lock.credential_disabled');
    if (row.wildcardRule) return t('models_page.lock.wildcard', { rule: row.wildcardRule });
    if (row.fileOnlyRule) return t('models_page.lock.per_account', { rule: row.fileOnlyRule });
    if (row.globalRule) return t('models_page.lock.global', { rule: row.globalRule });
    if (card.disableAll) return t('models_page.lock.disable_all', { rule: DISABLE_ALL_RULE });
    return null;
  };

  return (
    <div
      className={[styles.card, card.lockDisabled ? styles.cardLocked : ''].filter(Boolean).join(' ')}
    >
      {showHeader ? (
        <div className={styles.cardHead}>
          <div className={styles.cardTitleBlock}>
            <span className={styles.cardTitle} title={card.mutation.type === 'oauth-file' ? card.title : undefined}>
              {card.title}
            </span>
            {card.subtitle ? <span className={styles.cardSubtitle}>{card.subtitle}</span> : null}
          </div>
          <div className={styles.cardMeta}>
            <span className={styles.counterOn}>
              {t('models_page.count_on', { count: totalsMatchQuery ? visibleRows.filter((row) => !row.excluded).length : onCount })}
            </span>
            <span className={styles.counterOff}>
              {t('models_page.count_off', { count: totalsMatchQuery ? visibleRows.filter((row) => row.excluded).length : offCount })}
            </span>
          </div>
        </div>
      ) : null}

      {card.kind === 'oauth-file' || card.kind === 'oauth-group' ? (
        <div className={styles.cardToolbar}>
          {fileState?.loading ? (
            <span className={styles.filePending}>
              <IconLoader2 size={14} className={styles.spin} />
              {t('models_page.file_rules_loading')}
            </span>
          ) : fileState?.error ? (
            <span className={styles.catalogError}>
              <IconAlertTriangle size={14} />
              {fileState.error}
              {onRetryFile ? (
                <Button variant="ghost" size="sm" onClick={() => onRetryFile(card)}>
                  {t('models_page.retry')}
                </Button>
              ) : null}
            </span>
          ) : null}
          {globalRulesPending ? (
            <span className={styles.filePending}>{t('models_page.global_rules_checking')}</span>
          ) : null}
          {channelState?.loading && !fileState?.loading ? (
            <span className={styles.filePending}>
              <IconLoader2 size={14} className={styles.spin} />
              {t('models_page.catalog_loading')}
            </span>
          ) : null}
          {fileOnlyRuleCount > 0 ? (
            <span className={styles.globalRuleNote}>
              <IconLock size={12} />
              {t('models_page.per_account_rules_note', { count: fileOnlyRuleCount })}
              {onOpenGlobalRules ? (
                <Button variant="ghost" size="sm" onClick={onOpenGlobalRules}>
                  {t('models_page.per_account_rules_open')}
                </Button>
              ) : null}
            </span>
          ) : null}
        </div>
      ) : (
        card.excludedRules.filter((rule) => isWildcardRule(rule)).length > 0 && (
          <div className={styles.wildcardRow}>
            <IconLock size={12} />
            <span className={styles.wildcardLabel}>{t('models_page.wildcard_rules_label')}</span>
            {card.excludedRules
              .filter((rule) => isWildcardRule(rule))
              .map((rule) => (
                <code key={rule} className={styles.wildcardChip}>
                  {rule}
                </code>
              ))}
          </div>
        )
      )}

      <div className={styles.rowList} role="list">
        {showRows.length === 0 ? (
          <div className={styles.emptyRows}>
            {catalog?.loading
              ? t('models_page.rows_loading')
              : totalsMatchQuery
                ? t('models_page.rows_no_match')
                : t('models_page.rows_empty')}
          </div>
        ) : (
          showRows.map((row) => {
            const busy = togglingKeys.has(toggleKey(row));
            const hint = lockHint(row);
            return (
              <div
                key={row.id}
                role="listitem"
                className={[
                  styles.row,
                  row.excluded ? styles.rowOff : '',
                  row.locked ? styles.rowLocked : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                <div className={styles.rowInfo}>
                  <span className={styles.rowLabel} title={row.id}>
                    {rowLabel(row)}
                  </span>
                  {rowLabel(row).toLowerCase() !== row.id.toLowerCase() ? (
                    <code className={styles.rowId}>{row.id}</code>
                  ) : null}
                  {row.origin !== 'configured' ? (
                    <span className={styles.rowOrigin}>{t(`models_page.${originLabelKey[row.origin]}`)}</span>
                  ) : null}
                  {hint ? (
                    <span className={styles.rowHint} title={hint}>
                      <IconLock size={12} />
                      {hint}
                    </span>
                  ) : row.pendingUpstream ? (
                    <span className={styles.rowHint} title={t('models_page.pending_upstream')}>
                      {t('models_page.pending_upstream')}
                    </span>
                  ) : null}
                </div>
                <div className={styles.rowAction}>
                  {busy ? <IconLoader2 size={14} className={styles.spin} /> : null}
                  <ToggleSwitch
                    checked={!row.excluded}
                    disabled={row.locked || busy}
                    onChange={(value) => onToggle(card, row, value)}
                    ariaLabel={`${row.id} ${!row.excluded ? t('models_page.action_disable') : t('models_page.action_enable')}`}
                  />
                </div>
              </div>
            );
          })
        )}
      </div>

      {hiddenRowCount > 0 && !expandedRows && !totalsMatchQuery ? (
        <button
          type="button"
          className={styles.showMore}
          onClick={() => setExpandedRows(true)}
        >
          {t('models_page.show_more', { count: hiddenRowCount })}
        </button>
      ) : null}
    </div>
  );
}

