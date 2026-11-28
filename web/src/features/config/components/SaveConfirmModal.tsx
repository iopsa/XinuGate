import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import type { VisualFieldChange } from '../visualFieldDiff';
import styles from './SaveConfirmModal.module.scss';

type SaveConfirmModalProps = {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  loading?: boolean;
  /** True when any pending change only takes effect after a gateway restart. */
  hasRestartRequiredChange?: boolean;
  /** P0-6: field-level diff (baseline vs draft); secrets stay masked. */
  changes?: VisualFieldChange[];
};

export function SaveConfirmModal({
  open,
  onConfirm,
  onCancel,
  loading = false,
  hasRestartRequiredChange = false,
  changes,
}: SaveConfirmModalProps) {
  const { t } = useTranslation();
  const hasChanges = !!changes && changes.length > 0;

  return (
    <Modal
      open={open}
      title={t('config_management.save_confirm.title')}
      onClose={onCancel}
      width={hasChanges ? 'min(640px, 94vw)' : 'min(440px, 92vw)'}
      closeDisabled={loading}
      footer={
        <>
          <Button variant="secondary" onClick={onCancel} disabled={loading}>
            {t('common.cancel')}
          </Button>
          <Button onClick={onConfirm} loading={loading} disabled={loading}>
            {t('config_management.save_confirm.confirm')}
          </Button>
        </>
      }
    >
      <p className={styles.description}>{t('config_management.save_confirm.description')}</p>
      {hasChanges ? (
        <div className={styles.diffList} data-testid="save-diff">
          <div className={styles.diffTitle}>
            {t('config_management.save_confirm.changes_title')}
          </div>
          {changes.map((change) => (
            <div key={change.field} className={styles.diffRow}>
              <div className={styles.diffLabel}>
                {t(change.labelKey)}
                {change.qualifierKey ? (
                  <span className={styles.diffQualifier}> {t(change.qualifierKey)}</span>
                ) : null}
                {change.restartRequired ? (
                  <span className={styles.restartBadge}>
                    {t('config_management.settings.restart_badge')}
                  </span>
                ) : null}
              </div>
              <div className={styles.diffValues}>
                <span className={styles.diffOld}>{change.oldValue}</span>
                <span className={styles.diffArrow} aria-hidden="true">
                  →
                </span>
                <span className={styles.diffNew}>{change.newValue}</span>
              </div>
            </div>
          ))}
        </div>
      ) : null}
      {hasRestartRequiredChange ? (
        <p className={styles.restartNote} role="note">
          {t('config_management.save_confirm.restart_note')}
        </p>
      ) : null}
    </Modal>
  );
}
