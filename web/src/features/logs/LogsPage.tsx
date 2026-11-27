import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { TerminalView } from '@/components/terminal/TerminalView';
import { RequestLogsPage } from '@/features/requestLogs/RequestLogsPage';
import { logsTabSearch, resolveLogsTab, type LogsTab } from '@/lib/logsTabs';
import styles from './LogsPage.module.scss';

export function LogsPage() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  // Tab state is LOCAL (Auth Files pattern): PageTransition freezes the routed
  // location on same-pathname navigations, so useSearchParams would never see
  // a ?tab= change made while this page is mounted. The URL is still kept in
  // sync (refresh / deep-link / bookmark read it back at mount).
  const [tab, setTab] = useState<LogsTab>(() => resolveLogsTab(searchParams.get('tab')));
  const [consoleCount, setConsoleCount] = useState(0);
  const [requestsTotal, setRequestsTotal] = useState(0);

  const handleTabChange = useCallback(
    (next: LogsTab) => {
      setTab(next);
      // Switching tabs drops ?id= so an open detail modal closes.
      setSearchParams(logsTabSearch(next), { replace: true });
    },
    [setSearchParams]
  );

  const handleConsoleCount = useCallback((count: number) => setConsoleCount(count), []);
  const handleRequestsTotal = useCallback((total: number) => setRequestsTotal(total), []);

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <h1 className={styles.title}>{t('logsPage.title')}</h1>
        <p className={styles.subtitle}>{t('logsPage.subtitle')}</p>
      </div>

      <div className={styles.sectionSwitch} role="tablist" aria-label="Logs View">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'console'}
          className={`${styles.sectionSwitchBtn} ${tab === 'console' ? styles.sectionSwitchActive : ''}`}
          onClick={() => handleTabChange('console')}
        >
          <span>{t('logsPage.console_tab')}</span>
          <span className={styles.sectionSwitchCount}>{consoleCount}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'requests'}
          className={`${styles.sectionSwitchBtn} ${tab === 'requests' ? styles.sectionSwitchActive : ''}`}
          onClick={() => handleTabChange('requests')}
        >
          <span>{t('logsPage.requests_tab')}</span>
          <span className={styles.sectionSwitchCount}>{requestsTotal}</span>
        </button>
      </div>

      {tab === 'console' ? (
        <TerminalView onLineCountChange={handleConsoleCount} />
      ) : (
        <RequestLogsPage hideHeader onTotalChange={handleRequestsTotal} tab={tab} />
      )}
    </div>
  );
}
