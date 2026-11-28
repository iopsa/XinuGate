import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { prefersReducedMotion } from '@/hooks/motion';
import {
  CONFIG_TAB_ICONS,
  CONFIG_TAB_IDS,
  configPanelDomId,
  configTabDomId,
  type ConfigTabId,
} from '../constants';
import styles from './ConfigTabs.module.scss';

export type ConfigTabsProps = {
  active: ConfigTabId;
  /**  tab uiState.countSectionErrors >0  */
  errorCounts: Partial<Record<ConfigTabId, number>>;
  /**  tabsuiState.resolveDirtyTabs  */
  dirtyTabs: ReadonlySet<ConfigTabId>;
  /** Tabs holding a dirty restart-required field (uiState.resolveRestartRequiredTabs). */
  restartRequiredTabs?: ReadonlySet<ConfigTabId>;
  disabled?: boolean;
  onChange: (id: ConfigTabId) => void;
};

/**
 *  tabs tabs  +  +  + 
 *  tabtab 
 */
export function ConfigTabs({
  active,
  errorCounts,
  dirtyTabs,
  restartRequiredTabs,
  disabled = false,
  onChange,
}: ConfigTabsProps) {
  const { t } = useTranslation();
  const listRef = useRef<HTMLDivElement | null>(null);
  const buttonRefs = useRef<Partial<Record<ConfigTabId, HTMLButtonElement | null>>>({});
  // P1-10: edge fade affordance -- the tab row scrolls with a hidden
  // scrollbar, so a gradient mask shows when more tabs hide off-screen.
  const [fadeLeft, setFadeLeft] = useState(false);
  const [fadeRight, setFadeRight] = useState(false);
  const updateFade = useCallback(() => {
    const scroller = listRef.current;
    if (!scroller) return;
    setFadeLeft(scroller.scrollLeft > 4);
    setFadeRight(scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 4);
  }, []);
  useEffect(() => {
    const scroller = listRef.current;
    if (!scroller) return;
    updateFade();
    scroller.addEventListener('scroll', updateFade, { passive: true });
    const observer = new ResizeObserver(updateFade);
    observer.observe(scroller);
    return () => {
      scroller.removeEventListener('scroll', updateFade);
      observer.disconnect();
    };
  }, [updateFade]);

  //  tab 
  useEffect(() => {
    const scroller = listRef.current;
    const button = buttonRefs.current[active];
    if (!scroller || !button) return;
    if (scroller.scrollWidth <= scroller.clientWidth) return;
    button.scrollIntoView({
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      block: 'nearest',
      inline: 'center',
    });
    updateFade();
  }, [active, updateFade]);

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const count = CONFIG_TAB_IDS.length;
    const currentIndex = CONFIG_TAB_IDS.indexOf(active);
    let nextIndex = -1;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % count;
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + count) % count;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = count - 1;
    if (nextIndex < 0) return;
    event.preventDefault();
    const nextId = CONFIG_TAB_IDS[nextIndex];
    onChange(nextId);
    buttonRefs.current[nextId]?.focus();
  };

  return (
    <div
      className={`${styles.tabs} ${fadeLeft ? styles.tabsFadeLeft : ''} ${fadeRight ? styles.tabsFadeRight : ''}`}
      role="tablist"
      aria-label={t('config_management.title')}
      ref={listRef}
    >
      {CONFIG_TAB_IDS.map((id) => {
        const Icon = CONFIG_TAB_ICONS[id];
        const isActive = active === id;
        const errorCount = errorCounts[id] ?? 0;
        const isDirty = dirtyTabs.has(id);
        const needsRestart = restartRequiredTabs?.has(id) ?? false;
        // P1-10: short labels keep the row inside the viewport; the
        // full section title stays in the accessible label.
        const tabFullLabel = t(`config_management.visual.sections.${id}.title`);
        const tabLabel = t(`config_management.visual.sections.${id}.shortTitle`, {
          defaultValue: tabFullLabel,
        });
        const accessibleLabel = [
          tabFullLabel,
          errorCount > 0 ? t('config_management.meta_errors', { count: errorCount }) : null,
          isDirty ? t('config_management.status_dirty_short') : null,
          needsRestart ? t('config_management.settings.restart_badge') : null,
        ]
          .filter(Boolean)
          .join(', ');

        return (
          <button
            key={id}
            ref={(node) => {
              buttonRefs.current[id] = node;
            }}
            type="button"
            role="tab"
            id={configTabDomId(id)}
            aria-selected={isActive}
            aria-controls={configPanelDomId(id)}
            aria-label={accessibleLabel}
            tabIndex={isActive ? 0 : -1}
            className={`${styles.tab} ${isActive ? styles.tabActive : ''}`}
            disabled={disabled}
            onClick={() => onChange(id)}
            onKeyDown={handleKeyDown}
          >
            <Icon size={15} className={styles.tabGlyph} />
            <span className={styles.tabLabel}>{tabLabel}</span>
            {errorCount > 0 ? (
              <span className={styles.tabBadge} aria-hidden="true">
                {errorCount}
              </span>
            ) : null}
            {isDirty ? <span className={styles.tabDirtyDot} aria-hidden="true" /> : null}
            {needsRestart ? (
              <span className={styles.tabRestartMark} aria-hidden="true">
                &#8635;
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
