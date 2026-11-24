/**
 * Orchestrator for the xroute Usage & Analytics page, ported 1:1 from
 * AnalyticsView.svelte. XinuGate only exposes an aggregated usage-history
 * endpoint, so live SSE, request details and combo data fall back to empty
 * states that match xroute's own "no data" copy.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh';
import { useAuthStore } from '@/stores/useAuthStore';
import { CacheAnalyticsView } from './CacheAnalyticsView';
import { ComboFlowCard } from './ComboFlowCard';
import { CompressionAnalyticsView } from './CompressionAnalyticsView';
import { PeriodSelect } from './PeriodSelect';
import { ProviderTopologyCard } from './ProviderTopologyCard';
import { RequestDetailsTab } from './RequestDetailsTab';
import { MenuIcon, SectionMenu } from './SectionMenu';
import { SummaryKpiCards } from './SummaryKpiCards';
import { UsageBreakdownTable } from './UsageBreakdownTable';
import { UsageChart } from './UsageChart';
import { loadUsagePayload, type UsagePayload } from './api';
import { fmt, timeAgo, type ActiveRequestItem, type RequestDetailItem, type StatsData } from './types';
import { isPanelVisible, useUsagePanels, type UsageSection } from './usagePanel';
import './xroute-animations.scss';
import styles from './analytics.module.scss';

const OVERVIEW_LIVE_PANELS = [
  'overview.kpi',
  'overview.topology',
  'overview.recent',
  'overview.breakdown',
  'overview.comboFlow',
];

interface ProviderView {
  id: string;
  alias?: string;
  name: string;
  color?: string;
  type: string;
}

const FREE_DEFAULTS = ['antigravity', 'opencode', 'nvidia', 'openrouter', 'clinepass'];

function PanelToggle({
  open,
  label,
  onToggle,
}: {
  open: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={`Toggle ${label}`}
      className={styles.toggle}
      onClick={onToggle}
    >
      <span style={{ display: 'inline-block', transform: open ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform 0.2s' }}>
        <MenuIcon name="expand_more" size={18} />
      </span>
    </button>
  );
}

export function AnalyticsView() {
  const connected = useAuthStore((state) => state.connectionStatus === 'connected');
  const { blocks, isPanelVisible: reactiveVisible } = useUsagePanels();

  const [section, setSection] = useState<UsageSection>('overview');
  const [period, setPeriod] = useState('today');
  const [isFetching, setIsFetching] = useState(false);
  const [statsError, setStatsError] = useState('');
  const [comboFlowOpen, setComboFlowOpen] = useState(false);
  const [usageTrendOpen, setUsageTrendOpen] = useState(false);
  const [trendMode, setTrendMode] = useState<'tokens' | 'costs'>('tokens');
  // XinuGate's adapter reports hourly buckets; the chart owns the precise shape.
  const trendHourly = true;

  const [payload, setPayload] = useState<UsagePayload>({
    enabled: true,
    stats: {},
    chart: [],
    dashboard: {
      lifetime: {
        totalRequests: 0,
        totalTokens: 0,
        peakTokens: 0,
        peakDate: '',
        currentStreak: 0,
        longestStreak: 0,
        topModel: null,
        cacheHitRate: null,
      },
      daily: [],
      nodes: [],
      models: [],
    },
    details: [],
    detailsTotal: 0,
  });
  const [detailsPage, setDetailsPage] = useState(1);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState('');

  const [activeRequests] = useState<ActiveRequestItem[]>([]);
  const [pulseProvider] = useState('');
  const [lastProvider] = useState('');
  const [errorProvider] = useState('');
  const [comboDefs] = useState<{ name: string; members: string[]; strategy?: string }[]>([]);

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const loadStats = useCallback(
    async (targetPeriod: string) => {
      setIsFetching(true);
      try {
        const next = await loadUsagePayload(targetPeriod);
        if (!mounted.current) return;
        setPayload(next);
        setStatsError('');
      } catch (error) {
        if (!mounted.current) return;
        setStatsError(error instanceof Error ? error.message : 'Usage could not be loaded.');
      } finally {
        if (mounted.current) setIsFetching(false);
      }
    },
    []
  );

  const loadDetails = useCallback(async (page = 1) => {
    setDetailsLoading(true);
    setDetailsError('');
    try {
      await loadUsagePayload(period);
      if (mounted.current) setDetailsPage(page);
    } catch (error) {
      if (mounted.current) {
        setDetailsError(error instanceof Error ? error.message : 'Request details could not be loaded.');
      }
    } finally {
      if (mounted.current) setDetailsLoading(false);
    }
  }, [period]);

  useHeaderRefresh(() => void loadStats(period), connected);

  const overviewLive = OVERVIEW_LIVE_PANELS.some((id) => reactiveVisible(id));

  useEffect(() => {
    if (section === 'overview' && overviewLive) void loadStats(period);
  }, [section, overviewLive, period, loadStats]);

  useEffect(() => {
    if (section === 'details' && isPanelVisible('details.requests')) {
      void loadDetails(detailsPage);
    }
  }, [section, detailsPage, loadDetails]);

  useEffect(() => {
    const poll = window.setInterval(() => {
      if (section === 'overview' && overviewLive && !document.hidden) void loadStats(period);
    }, 5000);
    const breakdown = window.setInterval(() => {
      if (section === 'overview' && overviewLive && !document.hidden) void loadStats(period);
    }, 30000);
    return () => {
      window.clearInterval(poll);
      window.clearInterval(breakdown);
    };
  }, [section, overviewLive, period, loadStats]);

  const stats: StatsData = payload.stats;
  const trendLabel =
    trendMode === 'costs'
      ? `Estimated cost per ${trendHourly ? 'hour' : 'day'}, stacked by model family.`
      : `Tokens per ${trendHourly ? 'hour' : 'day'}, stacked by model family.`;

  const topologyProviders = useMemo<ProviderView[]>(() => {
    const seen = new Set<string>();
    const list: ProviderView[] = [];
    const add = (provider: string, type: string, customName?: string) => {
      const raw = (provider || '').trim();
      if (!raw) return;
      const key = raw.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      list.push({ id: raw, name: customName || raw, color: '#3B82F6', type });
    };
    for (const request of activeRequests) if (request.provider) add(request.provider, 'active');
    if (pulseProvider) add(pulseProvider, 'active');
    if (lastProvider) add(lastProvider, 'recent');
    if (errorProvider) add(errorProvider, 'error');
    for (const request of stats.recentRequests || []) if (request.provider) add(request.provider, 'recent');
    if (stats.byProvider) for (const provider of Object.keys(stats.byProvider)) add(provider, 'stats');
    if (stats.byProvider) {
      for (const free of FREE_DEFAULTS) {
        if ((stats.byProvider[free]?.requests ?? 0) > 0) add(free, 'default');
      }
    }
    return list;
  }, [activeRequests, pulseProvider, lastProvider, errorProvider, stats]);

  const renderTopology = () => (
    <ProviderTopologyCard
      providers={topologyProviders}
      activeRequests={activeRequests}
      pulseProvider={pulseProvider}
      lastProvider={lastProvider}
      errorProvider={errorProvider}
    />
  );

  const renderRecent = () => (
    <div className={styles.recentCard}>
      <div className={styles.recentHeader}>
        <span>Recent Requests</span>
      </div>
      {!stats.recentRequests || stats.recentRequests.length === 0 ? (
        <div className={styles.recentEmpty}>No requests recorded yet.</div>
      ) : (
        <div className={styles.recentScroll}>
          <table className={styles.recentTable}>
            <tbody>
              {stats.recentRequests.map((request, index) => (
                <tr key={`${request.model}-${index}`}>
                  <td style={{ width: 20, paddingLeft: 12 }}>
                    <span className={`${styles.statusDot} ${request.status === 'ok' || request.status === 'success' ? styles.statusOk : styles.statusFail}`} />
                  </td>
                  <td>
                    <span className={styles.cellModel} title={request.model}>{request.model}</span>
                  </td>
                  <td style={{ width: 96, textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <span className={styles.cellIn}>{fmt(request.promptTokens)}↑</span>{' '}
                    <span className={styles.cellOut}>{fmt(request.completionTokens)}↓</span>
                  </td>
                  <td className={styles.cellWhen} style={{ width: 56 }}>
                    {timeAgo(request.timestamp)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );

  const overviewBlocks = blocks('overview');

  return (
    <div className={styles.root}>
      {(section === 'overview' || section === 'details') && (
        <div className={styles.row}>
          <SectionMenu section={section} onSectionChange={setSection} />
          <PeriodSelect value={period} busy={isFetching} onChange={setPeriod} />
        </div>
      )}

      {section === 'overview' && statsError && (
        <div className={styles.alert} role="alert">
          <div>
            <p>Usage could not be loaded. The figures below are from the last successful read.</p>
            <small>{statsError}</small>
          </div>
          <button
            type="button"
            className={styles.alertBtn}
            onClick={() => void loadStats(period)}
            disabled={isFetching}
          >
            {isFetching ? 'Retrying…' : 'Retry'}
          </button>
        </div>
      )}

      {section === 'overview' &&
        overviewBlocks.map((block) => {
          if (block === 'overview.kpi') return <SummaryKpiCards key={block} stats={stats} />;
          if (block === 'overview.comboFlow') {
            return (
              <section key={block} className={styles.panel}>
                <div className={`${styles.panelHeader} ${comboFlowOpen ? styles.open : ''}`}>
                  <div className={styles.panelTitle}>
                    <MenuIcon name="account_tree" />
                    <div>
                      <h2>Combo flow</h2>
                      <p>Router → combo → members, live</p>
                    </div>
                  </div>
                  <PanelToggle open={comboFlowOpen} label="Combo flow" onToggle={() => setComboFlowOpen((open) => !open)} />
                </div>
                {comboFlowOpen && (
                  <div className={styles.panelBody}>
                    <ComboFlowCard
                      combos={comboDefs}
                      activeRequests={activeRequests}
                      recentRequests={stats.recentRequests || []}
                      errorProvider={errorProvider}
                    />
                  </div>
                )}
              </section>
            );
          }
          if (block === 'overview.topology+overview.recent') {
            return (
              <div key={block} className={styles.grid}>
                {renderTopology()}
                {renderRecent()}
              </div>
            );
          }
          if (block === 'overview.topology') return <div key={block}>{renderTopology()}</div>;
          if (block === 'overview.recent') return <div key={block}>{renderRecent()}</div>;
          if (block === 'overview.trend') {
            return (
              <section key={block} className={styles.panel}>
                <div className={`${styles.panelHeader} ${usageTrendOpen ? styles.open : ''}`}>
                  <div className={styles.panelTitle}>
                    <MenuIcon name="monitoring" />
                    <div>
                      <h2>Usage trend</h2>
                      <p>{trendLabel}</p>
                    </div>
                  </div>
                  <div className={styles.headerRight}>
                    <div className={styles.segmented} role="group" aria-label="Chart metric">
                      <button
                        type="button"
                        className={trendMode === 'costs' ? styles.active : undefined}
                        onClick={() => setTrendMode('costs')}
                      >
                        Costs
                      </button>
                      <button
                        type="button"
                        className={trendMode === 'tokens' ? styles.active : undefined}
                        onClick={() => setTrendMode('tokens')}
                      >
                        Tokens
                      </button>
                    </div>
                    <PanelToggle open={usageTrendOpen} label="Usage trend" onToggle={() => setUsageTrendOpen((open) => !open)} />
                  </div>
                </div>
                {usageTrendOpen && (
                  <div className={styles.panelBody}>
                    <UsageChart buckets={payload.chart} viewMode={trendMode} />
                  </div>
                )}
              </section>
            );
          }
          if (block === 'overview.breakdown') return <UsageBreakdownTable key={block} stats={stats} />;
          return null;
        })}

      {section === 'cache' && <CacheAnalyticsView headerLeft={<SectionMenu section={section} onSectionChange={setSection} />} />}
      {section === 'compression' && (
        <CompressionAnalyticsView headerLeft={<SectionMenu section={section} onSectionChange={setSection} />} />
      )}
      {section === 'details' && (
        <RequestDetailsTab
          details={payload.details as RequestDetailItem[]}
          detailsTotal={payload.detailsTotal}
          detailsPage={detailsPage}
          detailsLoading={detailsLoading}
          detailsError={detailsError}
          onPageChange={(page) => void loadDetails(page)}
          onRefresh={() => void loadDetails(detailsPage)}
          dashboard={payload.dashboard}
        />
      )}
    </div>
  );
}

export default AnalyticsView;
