import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { TerminalView } from '@/components/terminal/TerminalView';
import { RequestLogsPage } from '@/features/requestLogs/RequestLogsPage';
import { logsTabSearch, resolveLogsTab, storeLogsTab, type LogsTab } from '@/lib/logsTabs';
import styles from './LogsPage.module.scss';

export function LogsPage() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  // Tab state is LOCAL (Auth Files pattern): PageTransition freezes the routed
  // location on same-pathname navigations, so useSearchParams would never see
  // a ?tab= change made while this page is mounted. The URL is still kept in
  // sync (refresh / deep-link / bookmark read it back at mount).
  const [tab, setTab] = useState<LogsTab>(() => resolveLogsTab(searchParams.get('tab')));

  const handleTabChange = useCallback(
    (next: LogsTab) => {
      setTab(next);
      // P1-3: remember the tab so the sidebar link can keep ?tab=.
      storeLogsTab(next);
      // Switching tabs drops ?id= so an open detail modal closes.
      setSearchParams(logsTabSearch(next), { replace: true });
    },
    [setSearchParams]
  );


  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <h1 className={styles.title}>{t('logsPage.title')}</h1>
        <p className={styles.subtitle}>{t('logsPage.subtitle')}</p>
      </div>

      <div className={styles.tabBar} role="tablist" aria-label="Logs View">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'console'}
          className={tab === 'console' ? styles.tabActive : styles.tab}
          onClick={() => handleTabChange('console')}
        >
          {t('logsPage.console_tab')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'requests'}
          className={tab === 'requests' ? styles.tabActive : styles.tab}
          onClick={() => handleTabChange('requests')}
        >
          {t('logsPage.requests_tab')}
        </button>
      </div>

      {tab === 'console' ? (
        <TerminalView />
      ) : (
        <RequestLogsPage hideHeader tab={tab} />
      )}
    </div>
  );
}
