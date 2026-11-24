import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { RecentRequestBucket } from '@/utils/recentRequests';
import type { UsageActiveRequest, UsageRecentRequest } from '@/services/api';
import {
  buildTopologyGeometry,
  fmt,
  recentRequestRows,
  timeAgo,
  topologyActivityFromProviders,
  topologyFitZoom,
  type TopologyNode,
} from '../topology';
import type { ProviderTraffic } from '../types';
import { getIconPath, getProviderMeta, ROUTER_ICON } from '../providerConfig';
import styles from './ProviderTopology.module.scss';

type Props = {
  providers: readonly ProviderTraffic[];
  buckets: readonly RecentRequestBucket[];
  language: string;
  /** Live per-request feed from the usage-history API, when available. */
  recentRequests?: readonly UsageRecentRequest[];
  activeRequests?: readonly UsageActiveRequest[];
  /** Provider currently marked as failed by the live usage stream. */
  errorProvider?: string;
};

type RecentRowView = {
  time: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  failed: boolean;
};

const clampWheelZoom = (zoom: number, deltaY: number): number =>
  Math.min(2.2, Math.max(0.25, zoom * (deltaY < 0 ? 1.08 : 0.92)));

function ControlIcon({ name }: { name: 'add' | 'remove' | 'crop_free' }) {
  const paths = {
    add: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z',
    remove: 'M19 13H5v-2h14v2z',
    crop_free: 'M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z',
  } as const;
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  );
}

// Recent Requests card mirrored from XRoute AnalyticsView.svelte.
function RecentRequests({
  buckets,
  details,
}: {
  buckets: readonly RecentRequestBucket[];
  details?: readonly UsageRecentRequest[];
}) {
  const bucketRows = useMemo(() => recentRequestRows(buckets), [buckets]);
  const rows = useMemo<RecentRowView[]>(() => {
    if (details) {
      return details.map((entry) => ({
        time: entry.timestamp,
        model: entry.model,
        promptTokens: entry.promptTokens,
        completionTokens: entry.completionTokens,
        failed: entry.status !== 'ok' && entry.status !== 'success',
      }));
    }
    return bucketRows.map((row) => ({
      time: row.time,
      model: 'Requests',
      promptTokens: row.success,
      completionTokens: row.failed,
      failed: row.failed > 0,
    }));
  }, [details, bucketRows]);
  const [now, setNow] = useState(0);

  useEffect(() => {
    setNow(Date.now());
    if (rows.length === 0) return undefined;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [rows.length]);

  return (
    <aside className={styles.recent}>
      <header className={styles.recentHead}>
        <span>Recent Requests</span>
      </header>
      {rows.length === 0 ? (
        <p className={styles.recentEmpty}>No requests recorded yet.</p>
      ) : (
        <div className={styles.recentScroll}>
          <table className={styles.recentTable}>
            <colgroup>
              <col className={styles.colDot} />
              <col />
              <col className={styles.colInOut} />
              <col className={styles.colWhen} />
            </colgroup>
            <thead>
              <tr>
                <th className={styles.thDot} />
                <th>Model</th>
                <th className={styles.thRight}>In / Out</th>
                <th className={styles.thWhen}>When</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={`${row.time}-${index}`}>
                  <td className={styles.tdDot}>
                    <span
                      className={`${styles.statusDot} ${
                        row.failed ? styles.statusError : styles.statusSuccess
                      }`}
                    />
                  </td>
                  <td className={styles.tdModel}>
                    <span className={styles.modelText} title={row.model}>
                      {row.model}
                    </span>
                  </td>
                  <td className={styles.tdRight}>
                    <span className={styles.recentIn}>{fmt(row.promptTokens)}↑</span>{' '}
                    <span className={styles.recentOut}>{fmt(row.completionTokens)}↓</span>
                  </td>
                  <td className={styles.tdWhen}>{timeAgo(row.time, now)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </aside>
  );
}

export function ProviderTopology({
  providers,
  buckets,
  language: _language,
  recentRequests,
  activeRequests,
  errorProvider,
}: Props) {
  const activity = useMemo(() => {
    if (activeRequests !== undefined) {
      const last = recentRequests?.[0];
      const failed = recentRequests?.find(
        (entry) => entry.status !== 'ok' && entry.status !== 'success'
      );
      return {
        activeIds: new Set(
          activeRequests.map((entry) => entry.provider.trim().toLowerCase())
        ),
        lastId: last?.provider ?? '',
        errorId: errorProvider || failed?.provider || '',
      };
    }
    return topologyActivityFromProviders(providers);
  }, [activeRequests, errorProvider, providers, recentRequests]);

  const topologyProviders = useMemo(
    () => providers.map((provider) => getProviderMeta(provider.id)),
    [providers]
  );

  const geometry = useMemo(
    () =>
      buildTopologyGeometry(
        topologyProviders,
        activity.activeIds,
        activity.lastId,
        activity.errorId
      ),
    [topologyProviders, activity]
  );

  // Count nodes that actually matched the live feed: an unmatched provider id
  // must not make the router pulse with a badge while every node stays idle.
  const activeCount = geometry.nodes.filter((node) => node.isActive).length;

  const containerRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [size, setSize] = useState({ width: 800, height: 480 });
  const [zoom, setZoom] = useState(0.85);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [imageErrors, setImageErrors] = useState<Record<string, boolean>>({});

  const fitView = () => {
    setZoom(topologyFitZoom(geometry.rx, geometry.ry, size.width, size.height));
    setPan({ x: 0, y: 0 });
  };

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return undefined;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) setSize({ width: rect.width || 800, height: rect.height || 480 });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setZoom(topologyFitZoom(geometry.rx, geometry.ry, size.width, size.height));
    setPan({ x: 0, y: 0 });
  }, [geometry.nodes.length, geometry.rx, geometry.ry, size.height, size.width]);

  // Native non-passive wheel listener so zooming does not scroll the page.
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return undefined;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      setZoom((previous) => clampWheelZoom(previous, event.deltaY));
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, []);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('button')) return;
    drag.current = { x: event.clientX - pan.x, y: event.clientY - pan.y };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start) return;
    setPan({ x: event.clientX - start.x, y: event.clientY - start.y });
  };

  const onPointerUp = () => {
    drag.current = null;
  };

  return (
    <div className={styles.grid}>
      <div
        ref={containerRef}
        className={styles.map}
        role="region"
        aria-label="Provider topology map"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <div
          className={styles.canvas}
          style={{
            transform: `translate(${size.width / 2 + pan.x}px, ${size.height / 2 + pan.y}px) scale(${zoom})`,
            transformOrigin: '0 0',
          }}
        >
          <svg className={styles.edges} style={{ transform: 'translate(0, 0)' }} aria-hidden="true">
            {geometry.nodes.map((node) =>
              node.isActive ? (
                <g key={node.id}>
                  <circle
                    cx={node.x}
                    cy={node.y}
                    r="35"
                    fill="none"
                    stroke={node.color || '#22d3ee'}
                    opacity="0"
                    className={styles.shockwave}
                  >
                    <animate attributeName="r" values="32;105" dur="1.1s" repeatCount="indefinite" />
                    <animate attributeName="opacity" values="0.85;0" dur="1.1s" repeatCount="indefinite" />
                    <animate attributeName="stroke-width" values="3.5;0.5" dur="1.1s" repeatCount="indefinite" />
                  </circle>
                  <path
                    d={node.path}
                    fill="none"
                    stroke="#22d3ee"
                    strokeWidth={10}
                    strokeOpacity={0.32}
                    strokeLinecap="round"
                    className={styles.edgeHalo}
                  />
                  <path
                    d={node.path}
                    fill="none"
                    stroke="#06b6d4"
                    strokeWidth={4.5}
                    strokeOpacity={0.8}
                    strokeLinecap="round"
                    className={styles.edgePlasma}
                  />
                  <path
                    d={node.path}
                    fill="none"
                    stroke="#f8fafc"
                    strokeWidth={2}
                    className={styles.edgeKame}
                  />
                  <path
                    d={node.returnPath}
                    fill="none"
                    stroke="#10b981"
                    strokeWidth={3}
                    strokeOpacity={0.9}
                    className={styles.edgeReturn}
                  />
                  <path
                    d={node.returnPath}
                    fill="none"
                    stroke="#fef08a"
                    strokeWidth={1.4}
                    className={styles.edgeReturn}
                  />
                  <circle r={4.5} fill="#38bdf8" opacity={0.95}>
                    <animateMotion dur="0.42s" repeatCount="indefinite" path={node.path} />
                  </circle>
                  <circle r={4.2} fill="#34d399" opacity={0.95}>
                    <animateMotion dur="0.48s" repeatCount="indefinite" path={node.returnPath} />
                  </circle>
                </g>
              ) : node.isLast ? (
                <path
                  key={node.id}
                  d={node.path}
                  fill="none"
                  stroke="#f59e0b"
                  strokeWidth={2}
                  opacity={0.7}
                />
              ) : node.isError ? (
                <path
                  key={node.id}
                  d={node.path}
                  fill="none"
                  stroke="#ef4444"
                  strokeWidth={2.5}
                  opacity={0.9}
                />
              ) : (
                <path
                  key={node.id}
                  d={node.path}
                  fill="none"
                  stroke="var(--border-color)"
                  strokeWidth={1}
                  opacity={0.3}
                />
              )
            )}
            {activeCount > 0 ? (
              <g>
                <circle
                  cx={0}
                  cy={0}
                  r={30}
                  fill="none"
                  stroke="#22d3ee"
                  strokeDasharray="5 5"
                  opacity={0}
                >
                  <animate attributeName="r" values="55;20" dur="0.9s" repeatCount="indefinite" />
                  <animate attributeName="opacity" values="0;0.8;0" dur="0.9s" repeatCount="indefinite" />
                  <animate attributeName="stroke-width" values="1;2.5;0.5" dur="0.9s" repeatCount="indefinite" />
                </circle>
                <circle
                  cx={0}
                  cy={0}
                  r={30}
                  fill="none"
                  stroke="#facc15"
                  strokeDasharray="4 6"
                  opacity={0}
                >
                  <animate attributeName="r" values="65;24" dur="1.1s" begin="0.45s" repeatCount="indefinite" />
                  <animate attributeName="opacity" values="0;0.7;0" dur="1.1s" begin="0.45s" repeatCount="indefinite" />
                  <animate attributeName="stroke-width" values="0.8;2;0.5" dur="1.1s" begin="0.45s" repeatCount="indefinite" />
                </circle>
              </g>
            ) : null}
          </svg>

          <div
            className={`${styles.routerNode} ${
              activeCount > 0 ? styles.routerActive : `${styles.routerIdle} ${styles.routerIdleLight}`
            }`}
            style={{ left: 0, top: 0, transform: 'translate(-50%, -50%)' }}
          >
            <img
              src={ROUTER_ICON}
              alt="XinuGate"
              className={`${styles.routerIcon} ${
                activeCount > 0 ? styles.routerIconActive : ''
              }`}
              loading="lazy"
              decoding="async"
            />
            <span
              className={`${styles.routerLabel} ${
                activeCount > 0 ? styles.routerLabelActive : styles.routerLabelIdle
              }`}
            >
              XinuGate
            </span>
            {activeCount > 0 ? <span className={styles.routerBadge}>{activeCount}</span> : null}
          </div>

          {geometry.nodes.map((node: TopologyNode) => (
            <div
              key={node.id}
              className={`${styles.providerNode} ${node.isActive ? styles.nodeBounce : ''}`}
              style={{
                left: node.x,
                top: node.y,
                transform: 'translate(-50%, -50%)',
                borderColor: node.isActive
                  ? node.color
                  : node.isLast
                    ? '#f59e0b'
                    : 'var(--border-color)',
                boxShadow: node.isActive
                  ? `0 0 0 2px ${node.color}33`
                  : node.isLast
                    ? '0 0 8px rgba(245, 158, 11, 0.25)'
                    : 'none',
                minWidth: '150px',
              }}
            >
              <div
                className={styles.providerIconWrap}
                style={{ backgroundColor: `${node.color}15` }}
              >
                {!imageErrors[node.id] ? (
                  <img
                    src={node.imageUrl || getIconPath(node.id)}
                    alt={node.name}
                    className={styles.providerIconImg}
                    loading="lazy"
                    decoding="async"
                    onError={() => setImageErrors((current) => ({ ...current, [node.id]: true }))}
                  />
                ) : (
                  <span className={styles.providerTextIcon} style={{ color: node.color }}>
                    {node.textIcon}
                  </span>
                )}
              </div>
              <span
                className={styles.providerName}
                style={{ color: node.isActive ? node.color : 'var(--text-primary)' }}
                title={node.name}
              >
                {node.name}
              </span>
              {node.isActive ? (
                <span className={styles.activeIndicator}>
                  <span className={styles.livePill}>Live</span>
                  <span className={styles.activeDotWrap}>
                    <span className={styles.activePing} style={{ backgroundColor: node.color }} />
                    <span className={styles.activeDot} style={{ backgroundColor: node.color }} />
                  </span>
                </span>
              ) : null}
            </div>
          ))}
        </div>

        {geometry.nodes.length === 0 ? (
          <div className={styles.empty}>No providers connected</div>
        ) : null}

        <div className={styles.controls}>
          <button
            type="button"
            title="Zoom In"
            aria-label="Zoom In"
            onClick={() => setZoom((previous) => Math.min(2.5, previous * 1.2))}
          >
            <ControlIcon name="add" />
          </button>
          <button
            type="button"
            title="Zoom Out"
            aria-label="Zoom Out"
            onClick={() => setZoom((previous) => Math.max(0.2, previous / 1.2))}
          >
            <ControlIcon name="remove" />
          </button>
          <button type="button" title="Fit View" aria-label="Fit View" onClick={fitView}>
            <ControlIcon name="crop_free" />
          </button>
        </div>
      </div>

      <RecentRequests buckets={buckets} details={recentRequests} />
    </div>
  );
}
