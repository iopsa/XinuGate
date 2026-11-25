import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import styles from './SaveConfirmModal.module.scss';

type SaveConfirmModalProps = {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  loading?: boolean;
};

export function SaveConfirmModal({
  open,
  onConfirm,
  onCancel,
  loading = false,
}: SaveConfirmModalProps) {
  const { t } = useTranslation();

  return (
    <Modal
      open={open}
      title={t('config_management.save_confirm.title')}
      onClose={onCancel}
      width="min(440px, 92vw)"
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
    </Modal>
  );
}
