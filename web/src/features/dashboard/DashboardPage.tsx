import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  IconBot,
  IconFileText,
  IconSidebarConfig,
  IconSidebarLogs,
  IconSidebarQuota,
  IconSidebarSystem,
} from '@/components/ui/icons';
import { useAuthStore } from '@/stores';
import { formatCompactNumber, formatDateTimeValue, formatPercent } from '@/utils/format';
import { formatTokens } from '@/lib/requestLogs';
import { formatCost } from '@/features/usage/usageView';
import { useDashboardOverview } from './hooks/useDashboardOverview';
import { LiveWire } from './components/LiveWire';
import { Meter } from './components/Meter';
import { Sparkline } from './components/Sparkline';
import { ThroughputChart } from './components/ThroughputChart';
import { useCountUp, useRevealGroup, useRevealOnScroll } from '@/hooks/motion';
import { wibTimeString } from './dailyTraffic';
import { providerLabel, shortModelId, splitWindowMinutes, toneForSuccessRate } from './utils';
import styles from './dashboard.module.scss';

const DASH = '—';

const formatHeadline = (value: number): string =>
  value < 100_000 ? value.toLocaleString() : formatCompactNumber(value);

export function DashboardPage() {
  const { t, i18n } = useTranslation();
  const serverVersion = useAuthStore((state) => state.serverVersion);
  const serverBuildDate = useAuthStore((state) => state.serverBuildDate);

  const {
    connectionStatus,
    connected,
    config,
    daily,
    counts,
    traffic,
    providers,
    recentRequests,
    credentials,
    streamStatus,
  } = useDashboardOverview();



  const heroRef = useRevealGroup<HTMLElement>();
  const statsRef = useRevealGroup<HTMLElement>(0.12);
  const trafficRef = useRevealOnScroll<HTMLElement>();
  const fleetRef = useRevealOnScroll<HTMLElement>();
  const detailRef = useRevealGroup<HTMLElement>();
  const ctaRef = useRevealGroup<HTMLElement>();

  const animatedTotal = useCountUp(traffic.total, connected);

  const windowLabel = useMemo(() => {
    if (traffic.source === 'daily') return t('dashboard.window_daily');
    if (traffic.windowMinutes <= 0) return DASH;
    const { hours, minutes } = splitWindowMinutes(traffic.windowMinutes);
    if (hours === 0) return t('dashboard.window_m', { minutes });
    if (minutes === 0) return t('dashboard.window_h', { hours });
    return t('dashboard.window_hm', { hours, minutes });
  }, [traffic.source, traffic.windowMinutes, t]);

  const heroWindowMeta =
    traffic.source === 'daily'
      ? t('dashboard.hero_window_meta_daily')
      : t('dashboard.hero_window_meta', { window: windowLabel });

  const heroSparkLabel =
    traffic.source === 'daily'
      ? t('dashboard.hero_spark_label_daily')
      : t('dashboard.hero_spark_label', { window: windowLabel });

  const trafficDescription =
    traffic.source === 'daily'
      ? t('dashboard.traffic_description_daily')
      : t('dashboard.traffic_description', { window: windowLabel });

  const heroSparkPoints = useMemo(
    () => traffic.buckets.map((bucket) => bucket.success + bucket.failed),
    [traffic.buckets]
  );

  const routingStrategy = useMemo(() => {
    const raw = config?.routingStrategy?.trim() ?? '';
    if (!raw) return DASH;
    if (raw === 'round-robin') return t('basic_settings.routing_strategy_round_robin');
    if (raw === 'weighted-round-robin') {
      return t('basic_settings.routing_strategy_weighted_round_robin');
    }
    if (raw === 'fill-first') return t('basic_settings.routing_strategy_fill_first');
    return raw;
  }, [config?.routingStrategy, t]);

  const unknownProviderLabel = t('dashboard.provider_unknown');
  const successRateTone = toneForSuccessRate(traffic.successRate);

  const connectionLabel = t(
    connectionStatus === 'connected'
      ? 'common.connected'
      : connectionStatus === 'connecting'
        ? 'common.connecting'
        : 'common.disconnected'
  );
  const versionLabel = serverVersion?.trim() || null;
  const heroMetaLine = [versionLabel, connectionLabel].filter(Boolean).join(' · ');

  const statTiles = [
    {
      key: 'success',
      label: t('dashboard.success_rate'),
      value: traffic.successRate === null ? DASH : formatPercent(traffic.successRate),
      hint:
        traffic.source === 'daily'
          ? t('dashboard.stat_success_hint_daily', { total: traffic.total.toLocaleString() })
          : t('dashboard.stat_success_hint', { total: traffic.total.toLocaleString() }),
      meter: traffic.successRate,
      tone: successRateTone,
    },
    {
      key: 'credentials',
      label: t('dashboard.stat_credentials'),
      value: credentials ? credentials.total.toLocaleString() : DASH,
      hint: credentials
        ? t('dashboard.stat_credentials_hint', {
            active: credentials.active,
            disabled: credentials.disabled + credentials.unavailable,
          })
        : t('dashboard.stat_credentials_empty'),
      meter:
        credentials && credentials.total > 0
          ? (credentials.active / credentials.total) * 100
          : null,
      tone: undefined,
    },
    {
      key: 'providerKeys',
      label: t('dashboard.stat_provider_keys'),
      value: counts.providerKeys === null ? DASH : counts.providerKeys.toLocaleString(),
      hint: t('dashboard.stat_provider_keys_hint'),
      meter: null,
      tone: undefined,
    },
    {
      key: 'models',
      label: t('dashboard.stat_models'),
      value: counts.models === null ? DASH : counts.models.toLocaleString(),
      hint: t('dashboard.stat_models_hint'),
      meter: null,
      tone: undefined,
    },
  ];

  const runtimeRows: Array<{ label: string; value: string; mono?: boolean }> = [
    { label: t('dashboard.runtime_routing'), value: routingStrategy },
    { label: t('dashboard.runtime_retry'), value: String(config?.requestRetry ?? 0) },
    {
      label: t('dashboard.runtime_management_keys'),
      value: counts.managementKeys === null ? DASH : String(counts.managementKeys),
    },
    { label: t('dashboard.runtime_version'), value: serverVersion?.trim() || DASH },
    {
      label: t('dashboard.runtime_build'),
      value: formatDateTimeValue(serverBuildDate, i18n.language) || DASH,
    },
    { label: t('dashboard.runtime_proxy'), value: config?.proxyUrl?.trim() || DASH, mono: true },
  ];

  const runtimeToggles = config
    ? [
        { label: t('dashboard.runtime_debug'), on: Boolean(config.debug) },
        { label: t('dashboard.runtime_file_logging'), on: Boolean(config.loggingToFile) },
        { label: t('dashboard.runtime_request_log'), on: Boolean(config.requestLog) },
        { label: t('dashboard.runtime_ws_auth'), on: Boolean(config.wsAuth) },
        { label: t('dashboard.runtime_model_prefix'), on: Boolean(config.forceModelPrefix) },
      ]
    : [];

  const ctaCards = [
    {
      to: '/ai-providers',
      icon: <IconBot size={20} />,
      title: t('nav.ai_providers'),
      description: t('dashboard.cta_providers_desc'),
    },
    {
      to: '/auth-files',
      icon: <IconFileText size={20} />,
      title: t('nav.auth_files'),
      description: t('dashboard.cta_auth_files_desc'),
    },
    {
      to: '/config',
      icon: <IconSidebarConfig size={20} />,
      title: t('nav.config_management'),
      description: t('dashboard.cta_config_desc'),
    },
    {
      to: '/quota',
      icon: <IconSidebarQuota size={20} />,
      title: t('nav.quota_management'),
      description: t('dashboard.cta_quota_desc'),
    },
    {
      to: '/logs',
      icon: <IconSidebarLogs size={20} />,
      title: t('nav.logs'),
      description: t('dashboard.cta_logs_desc'),
    },
    {
      to: '/system',
      icon: <IconSidebarSystem size={20} />,
      title: t('nav.system_info'),
      description: t('dashboard.cta_system_desc'),
    },
  ];

  return (
    <div className={styles.page}>
      {/* ---------- Hero ---------- */}
      <section className={styles.hero} ref={heroRef}>
        <div className={styles.heroHead} data-reveal>
          <div className={styles.heroHeading}>
            <span className={styles.heroRule} aria-hidden="true" />
            <h1 className={styles.heroTitle}>{t('nav.dashboard')}</h1>
          </div>
        </div>
        <p className={styles.heroMeta} data-reveal>
          <span
            className={`${styles.metaDot} ${connected ? styles.metaDotOn : ''}`}
            aria-hidden="true"
          />
          {[heroMetaLine, routingStrategy === DASH ? null : routingStrategy]
            .filter(Boolean)
            .join(' · ')}
        </p>

        <div className={styles.heroPanel} data-reveal="scale">
          <span className={styles.heroWatermark} aria-hidden="true">
            源
          </span>
          <div className={styles.heroPanelTop}>
            <span className={styles.heroPanelLabel}>{t('dashboard.hero_requests_label')}</span>
            {connected && (
              <span
                className={`${styles.liveBadge} ${
                  traffic.source === 'daily' && streamStatus === 'polling'
                    ? styles.liveBadgePolling
                    : ''
                }`}
                title={
                  traffic.source === 'daily'
                    ? t(
                        streamStatus === 'live'
                          ? 'usage.stream_live_hint'
                          : 'dashboard.stream_polling_hint',
                      )
                    : undefined
                }
              >
                <i className={styles.liveDot} aria-hidden="true" />
                {traffic.source === 'daily'
                  ? t(streamStatus === 'live' ? 'usage.stream_live' : 'usage.stream_polling')
                  : t('dashboard.hero_live')}
              </span>
            )}
          </div>
          <strong className={styles.heroFigure}>
            {connected ? formatHeadline(animatedTotal) : DASH}
          </strong>
          <span className={styles.heroPanelMeta}>{heroWindowMeta}</span>
          {traffic.total > 0 && (
            <div className={styles.ratioBar} aria-hidden="true">
              {traffic.totalSuccess > 0 && (
                <span
                  className={`${styles.ratioSegment} ${styles.splitSuccess}`}
                  style={{ flexGrow: traffic.totalSuccess }}
                />
              )}
              {traffic.totalFailure > 0 && (
                <span
                  className={`${styles.ratioSegment} ${styles.splitFailure}`}
                  style={{ flexGrow: traffic.totalFailure }}
                />
              )}
            </div>
          )}
          <div className={styles.heroSplit}>
            <span className={styles.heroSplitItem}>
              <i className={`${styles.splitSwatch} ${styles.splitSuccess}`} aria-hidden="true" />
              {t('stats.success')}
              <b>{traffic.totalSuccess.toLocaleString()}</b>
            </span>
            <span className={styles.heroSplitItem}>
              <i className={`${styles.splitSwatch} ${styles.splitFailure}`} aria-hidden="true" />
              {t('stats.failure')}
              <b>{traffic.totalFailure.toLocaleString()}</b>
            </span>
          </div>
          <div className={styles.heroWire}>
            <LiveWire points={heroSparkPoints} ariaLabel={heroSparkLabel} />
          </div>
        </div>
      </section>

      {/* ---------- KPI Telemetry Strip ---------- */}
      <section className={styles.statsRow} ref={statsRef} aria-label={t('dashboard.stats_aria')}>
        {statTiles.map((tile) => (
          <article key={tile.key} className={styles.statTile} data-reveal>
            <span className={styles.statLabel}>{tile.label}</span>
            <strong className={styles.statValue}>{tile.value}</strong>
            {tile.meter !== null && tile.meter !== undefined && (
              <Meter
                value={tile.meter}
                tone={tile.tone}
                ariaLabel={tile.label}
                className={styles.statMeter}
              />
            )}
            <span className={styles.statHint}>{tile.hint}</span>
          </article>
        ))}
      </section>

      {/* ---------- Operations 2-Column Matrix (Traffic + Provider Fleet) ---------- */}
      <div className={styles.opsGrid}>
        <section className={styles.panel} ref={trafficRef}>
          <header className={styles.panelHead}>
            <h2 className={styles.panelTitle}>{t('dashboard.traffic_title')}</h2>
            <p className={styles.sectionDescription}>{trafficDescription}</p>
            {daily?.enabled && traffic.source === 'daily' ? (
              <p className={styles.sectionDescription}>
                {t('dashboard.daily_tokens_cost', {
                  tokens: formatTokens(daily.total_tokens ?? 0),
                  cost: formatCost(daily.total_cost_usd ?? 0),
                })}
              </p>
            ) : null}
          </header>
          <ThroughputChart traffic={traffic} />
        </section>

        <section className={styles.panel} ref={fleetRef}>
          <header className={styles.panelHead}>
            <h2 className={styles.panelTitle}>{t('dashboard.fleet_title')}</h2>
            <p className={styles.sectionDescription}>{t('dashboard.fleet_description')}</p>
          </header>
          {providers.length === 0 ? (
            <p className={styles.emptyNote}>{t('dashboard.fleet_empty')}</p>
          ) : (
            <ul className={styles.fleetList}>
              {providers.map((provider) => (
                <li key={provider.id} className={styles.fleetRow}>
                  <div className={styles.fleetIdentity}>
                    <span className={styles.fleetName}>
                      {providerLabel(provider.id, unknownProviderLabel)}
                    </span>
                    <span className={styles.fleetMeta}>
                      {t('dashboard.fleet_accounts', { value: provider.credentials })}
                    </span>
                  </div>
                  <Sparkline
                    points={provider.buckets.map((bucket) => bucket.success + bucket.failed)}
                    ariaLabel={t('dashboard.fleet_spark_label', {
                      provider: providerLabel(provider.id, unknownProviderLabel),
                    })}
                    className={styles.fleetSpark}
                  />
                  <div className={styles.fleetNumbers}>
                    <span className={styles.fleetTotal}>{provider.total.toLocaleString()}</span>
                    <span className={styles.fleetTotalLabel}>{t('dashboard.fleet_requests')}</span>
                  </div>
                  <div className={styles.fleetRate}>
                    <span className={styles.fleetRateValue}>
                      {provider.successRate === null ? DASH : formatPercent(provider.successRate)}
                    </span>
                    <Meter
                      value={provider.successRate}
                      ariaLabel={t('dashboard.success_rate')}
                      className={styles.fleetMeter}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* ---------- Live requests + runtime ---------- */}
      <section className={styles.detailGrid} ref={detailRef}>
        <div className={styles.panel} data-reveal>
          <header className={styles.panelHead}>
            <h2 className={styles.panelTitle}>{t('dashboard.live_requests_title')}</h2>
            <p className={styles.sectionDescription}>
              {t('dashboard.live_requests_description')}
            </p>
          </header>
          <div className={styles.liveRequestsScroll}>
            <table className={styles.liveRequestsTable}>
              <thead>
                <tr>
                  <th scope="col">{t('dashboard.live_requests_col_provider')}</th>
                  <th scope="col">{t('dashboard.live_requests_col_model')}</th>
                  <th scope="col" className={styles.liveRequestsTokens}>
                    {t('dashboard.live_requests_col_tokens')}
                  </th>
                  <th scope="col" className={styles.liveRequestsTime}>
                    {t('dashboard.live_requests_col_time')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {recentRequests.length === 0 ? (
                  <tr>
                    <td colSpan={4} className={styles.liveRequestsEmpty}>
                      {t('dashboard.live_requests_empty')}
                    </td>
                  </tr>
                ) : (
                recentRequests.map((event) => (
                  <tr key={event.seq}>
                    <td className={styles.liveRequestsProvider}>
                      <i
                        className={`${styles.liveRequestsDot} ${
                          event.failed === 0 ? styles.splitSuccess : styles.splitFailure
                        }`}
                        aria-hidden="true"
                        title={t(
                          event.failed === 0
                            ? 'dashboard.live_requests_status_success'
                            : 'dashboard.live_requests_status_failed',
                        )}
                      />
                      {providerLabel(event.provider, unknownProviderLabel)}
                    </td>
                    <td className={styles.liveRequestsModel} title={event.model}>
                      {shortModelId(event.model)}
                    </td>
                    <td
                      className={styles.liveRequestsTokens}
                      title={`${event.inputTokens.toLocaleString()} / ${event.outputTokens.toLocaleString()}`}
                    >
                      {formatHeadline(event.inputTokens)} /{' '}
                      {formatHeadline(event.outputTokens)}
                    </td>
                    <td className={styles.liveRequestsTime}>
                      {wibTimeString(event.timestamp)}
                    </td>
                  </tr>
                ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className={styles.panel} data-reveal>
          <header className={styles.panelHead}>
            <h2 className={styles.panelTitle}>{t('dashboard.runtime_title')}</h2>
          </header>
          <dl className={styles.specList}>
            {runtimeRows.map((row) => (
              <div key={row.label} className={styles.specRow}>
                <dt className={styles.specLabel}>{row.label}</dt>
                <dd className={`${styles.specValue} ${row.mono ? styles.specMono : ''}`}>
                  {row.value}
                </dd>
              </div>
            ))}
          </dl>
          {runtimeToggles.length > 0 && (
            <ul className={styles.toggleList}>
              {runtimeToggles.map((toggle) => (
                <li
                  key={toggle.label}
                  className={`${styles.togglePill} ${toggle.on ? styles.toggleOn : styles.toggleOff}`}
                >
                  {toggle.label}
                  <b>{toggle.on ? t('common.yes') : t('common.no')}</b>
                </li>
              ))}
            </ul>
          )}
          <Link to="/config" className={styles.panelLink}>
            {t('dashboard.runtime_link')}{' '}
            <span className={styles.linkArrow} aria-hidden="true">
              →
            </span>
          </Link>
        </div>
      </section>

      {/* ---------- CTA ---------- */}
      <section className={styles.section} ref={ctaRef}>
        <header className={styles.sectionHead} data-reveal>
          <h2 className={styles.sectionTitle}>{t('dashboard.cta_title')}</h2>
        </header>
        <div className={styles.ctaGrid}>
          {ctaCards.map((card) => (
            <Link key={card.to} to={card.to} className={styles.ctaCard} data-reveal>
              <span className={styles.ctaIcon}>{card.icon}</span>
              <span className={styles.ctaTitle}>{card.title}</span>
              <span className={styles.ctaDescription}>{card.description}</span>
              <span className={styles.ctaArrow} aria-hidden="true">
                →
              </span>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
