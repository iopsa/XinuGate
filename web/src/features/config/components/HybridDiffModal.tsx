import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { buildUnifiedDiff, countDiffChanges } from '../hybrid';
import styles from './HybridDiffModal.module.scss';

type Props = {
  open: boolean;
  original: string;
  modified: string;
  loading: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

export function HybridDiffModal({ open, original, modified, loading, onConfirm, onCancel }: Props) {
  const { t } = useTranslation();
  const lines = useMemo(() => buildUnifiedDiff(original, modified), [original, modified]);
  const changes = useMemo(() => countDiffChanges(lines), [lines]);

  return (
    <Modal
      open={open}
      title={t('config_management.diff.title')}
      onClose={onCancel}
      closeDisabled={loading}
      width={760}
      footer={
        <div className={styles.footer}>
          <Button variant="secondary" onClick={onCancel} disabled={loading}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" onClick={onConfirm} loading={loading} disabled={changes.additions + changes.deletions === 0}>
            {t('config_management.diff.confirm')}
          </Button>
        </div>
      }
    >
      <div className={styles.summary}>
        +{changes.additions} / -{changes.deletions}
      </div>
      <div className={styles.diff} data-testid="hybrid-diff">
        {changes.additions + changes.deletions === 0 ? (
          <div className={styles.empty}>{t('config_management.diff.no_changes')}</div>
        ) : (
          lines.map((line, index) => (
            <div key={`${index}-${line.text}`} className={`${styles.line} ${styles[line.type]}`}>
              <span className={styles.gutter}>{line.oldNum ?? ''}</span>
              <span className={styles.gutter}>{line.newNum ?? ''}</span>
              <span className={styles.sign}>{line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '}</span>
              <span className={styles.text}>{line.text || ' '}</span>
            </div>
          ))
        )}
      </div>
    </Modal>
  );
}
