import type { ReactNode } from 'react';
import { InfoTip } from '@/components/ui/Tooltip';
import { FIELDS_ROOT_CLASS } from './fields/FieldPrimitives';
import styles from './SectionCard.module.scss';

export type SectionCardProps = {
  /** 01–07 tab  */
  indexLabel?: string;
  icon?: ReactNode;
  title: ReactNode;
  /**  InfoTip */
  description?: ReactNode;
  /**  InfoTip */
  keepDescriptionVisible?: boolean;
  /**  true useState tab  */
  animateIn?: boolean;
  children: ReactNode;
};

/**
 * 
 * 14px  / 1px  / 82% color-mix
 */
export function SectionCard({
  indexLabel,
  icon,
  title,
  description,
  keepDescriptionVisible = false,
  animateIn = false,
  children,
}: SectionCardProps) {
  return (
    <section className={`${styles.card} ${animateIn ? styles.cardEnter : ''}`}>
      <header
        className={
          description && keepDescriptionVisible
            ? `${styles.header} ${styles.headerWithDescription}`
            : styles.header
        }
      >
        <div className={styles.badges}>
          {indexLabel ? <span className={styles.indexBadge}>{indexLabel}</span> : null}
          {icon ? <span className={styles.iconBadge}>{icon}</span> : null}
        </div>
        <div className={styles.heading}>
          <div className={styles.titleLine}>
            <h2 className={styles.title}>{title}</h2>
            {description && !keepDescriptionVisible ? (
              <InfoTip
                content={description}
                label={typeof title === 'string' ? title : undefined}
              />
            ) : null}
          </div>
          {description && keepDescriptionVisible ? (
            <p className={styles.description}>{description}</p>
          ) : null}
        </div>
      </header>
      <div className={`${styles.content} ${FIELDS_ROOT_CLASS}`}>{children}</div>
    </section>
  );
}
