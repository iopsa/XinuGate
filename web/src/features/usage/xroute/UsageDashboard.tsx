/** Port of xroute's analytics/UsageDashboard.svelte (Details section dashboard). */
import { useEffect, useState, type CSSProperties } from 'react';
import type { DashboardData } from './types';
import { fmt } from './types';
import { fmtTokens } from './format';
import { isPanelVisible } from './usagePanel';
import { ActivityHeatmap } from './ActivityHeatmap';
import { NodeHealthTable } from './NodeHealthTable';

const GLYPHS: Record<string, string> = {
  search: 'M9.5 3a6.5 6.5 0 1 0 3.77 11.8l4.46 4.47 1.42-1.42-4.47-4.46A6.5 6.5 0 0 0 9.5 3zm0 2a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9z',
  chevron: 'M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6z',
  close: 'M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59z',
  error: 'M12 2 1 21h22zm1 13h-2v-2h2zm0-4h-2V7h2z',
  person: 'M12 12a5 5 0 1 0-5-5 5 5 0 0 0 5 5zm0 2c-3.34 0-10 1.67-10 5v3h20v-3c0-3.33-6.66-5-10-5z',
  copy: 'M16 1H4a2 2 0 0 0-2 2v14h2V3h12zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2z',
  arrow: 'M12 4l-1.41 1.41L16.17 11H4v2h12.17l-5.58 5.59L12 20l8-8z',
  layers: 'M11.99 18.54 4.6 12l7.39-6.54L19.4 12zm0-9.45L16.58 12l-4.59 2.91V9.09z',
  refresh: 'M17.65 6.35A8 8 0 1 0 19.73 13h-2.08A6 6 0 1 1 12 6a5.9 5.9 0 0 1 4.22 1.76L13 11h8V3z',
  check: 'M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z',
  download: 'M5 20h14v-2H5zm14-11h-4V3H9v6H5l7 7z',
  dot: 'M12 6a6 6 0 1 0 0 12 6 6 0 0 0 0-12z',
};

/** Small inline SVG replacement for xroute's material-symbols font. */
export function XGlyph({ name, color, size = 18 }: { name: string; color?: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" color={color} aria-hidden="true">
      <path d={GLYPHS[name] ?? GLYPHS.dot} />
    </svg>
  );
}

const text: CSSProperties = { color: 'var(--text-primary)' };
const muted: CSSProperties = { color: 'var(--text-tertiary)' };
const subtle: CSSProperties = { color: 'var(--text-quaternary)' };

const card: CSSProperties = {
  background: 'var(--bg-primary)',
  border: '1px solid var(--border-color)',
  borderRadius: 'var(--radius-md)',
  overflow: 'hidden',
};

const header: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  padding: '12px 20px',
  background: 'var(--bg-tertiary)',
};

const toggle: CSSProperties = {
  flex: 'none',
  alignSelf: 'flex-start',
  cursor: 'pointer',
  border: 0,
  borderRadius: 'var(--radius-sm)',
  padding: 4,
  background: 'transparent',
  color: 'var(--text-tertiary)',
};

const DASHBOARD_TIMEOUT_MS = 20000;

function expandedByDefault(): boolean {
  try {
    return window.localStorage.getItem('detailsExpandedByDefault') === '1';
  } catch {
    return false;
  }
}

interface CardDef {
  label: string;
  value: string;
  sub?: string;
  valueColor: string;
  shrink?: boolean;
}

export function UsageDashboard({ dashboard }: { dashboard: DashboardData | null }) {
  const [failed, setFailed] = useState(false);
  const [heatmapOpen, setHeatmapOpen] = useState(expandedByDefault);
  const [healthOpen, setHealthOpen] = useState(expandedByDefault);

  useEffect(() => {
    if (dashboard !== null) {
      setFailed(false);
      return;
    }
    const timer = window.setTimeout(() => setFailed(true), DASHBOARD_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [dashboard]);

  const showLifetime = isPanelVisible('details.lifetime');
  const showHeatmap = isPanelVisible('details.heatmap');
  const showHealth = isPanelVisible('details.nodeHealth');
  if (!showLifetime && !showHeatmap && !showHealth) return null;

  if (dashboard === null) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, gap: 24 }}>
        <div style={card}>
          {failed ? (
            <p style={{ ...muted, padding: '24px 0', textAlign: 'center', fontSize: 14 }}>
              Failed to load usage dashboard
            </p>
          ) : (
            <div style={{ ...muted, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '32px 0', fontSize: 14 }}>
              <style>{'@keyframes xroute-spin{to{transform:rotate(360deg)}}'}</style>
              <span
                aria-hidden="true"
                style={{ width: 20, height: 20, borderRadius: '50%', border: '2px solid var(--border-color)', borderTopColor: 'var(--primary-color)', animation: 'xroute-spin 0.9s linear infinite' }}
              />
              Loading dashboard...
            </div>
          )}
        </div>
      </div>
    );
  }

  const lifetime = dashboard.lifetime;
  const cards: CardDef[] = [
    {
      label: 'Lifetime Requests',
      value: fmt(lifetime?.totalRequests),
      valueColor: 'var(--text-primary)',
    },
    {
      label: 'Lifetime Tokens',
      value: fmtTokens(lifetime?.totalTokens),
      valueColor: 'var(--primary-color)',
    },
    {
      label: 'Peak Day Tokens',
      value: fmtTokens(lifetime?.peakTokens),
      sub: lifetime?.peakDate || undefined,
      valueColor: 'var(--info-color)',
    },
    {
      label: 'Cache Hit Rate',
      value: lifetime?.cacheHitRate != null ? `${lifetime.cacheHitRate}%` : '—',
      sub: 'Only real valid data is counted',
      valueColor: 'var(--success-color)',
    },
    {
      label: 'Most Used Model',
      value: lifetime?.topModel?.model || '—',
      sub: lifetime?.topModel
        ? `Last 7 days ${fmtTokens(lifetime.topModel.tokens, 'en', true)}${lifetime.topModel.provider ? ` · ${lifetime.topModel.provider}` : ''}`
        : undefined,
      valueColor: 'var(--warning-color)',
      shrink: true,
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, gap: 24 }}>
      {showLifetime && cards.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12, minWidth: 0 }}>
          {cards.map((c) => (
            <div
              key={c.label}
              style={{
                ...card,
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                minWidth: 0,
                padding: '12px 16px',
              }}
            >
              <span style={{ ...muted, fontSize: 14, fontWeight: 600, textTransform: 'uppercase', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {c.label}
              </span>
              <div style={{ display: 'flex', alignItems: 'center', height: 32, minWidth: 0 }}>
                <span
                  title={c.value}
                  style={{
                    color: c.valueColor,
                    fontSize: c.shrink ? 14 : 24,
                    fontWeight: 700,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {c.value}
                </span>
              </div>
              {c.sub ? (
                <span style={{ ...subtle, fontSize: 10, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {c.sub}
                </span>
              ) : (
                <span style={{ fontSize: 10, lineHeight: 1, visibility: 'hidden', userSelect: 'none' }}>&nbsp;</span>
              )}
            </div>
          ))}
        </div>
      )}

      {showHeatmap && (
        <div style={card}>
          <div style={{ ...header, ...(heatmapOpen ? { borderBottom: '1px solid var(--border-color)' } : {}) }}>
            <div style={{ minWidth: 0 }}>
              <h2 style={{ ...text, fontFamily: 'var(--font-headline, inherit)', fontSize: 14, fontWeight: 700, margin: 0 }}>
                Activity Heatmap
              </h2>
              <p style={{ ...muted, fontSize: 12, margin: 0 }}>Requests per day</p>
            </div>
            <button
              type="button"
              aria-expanded={heatmapOpen}
              aria-label="Toggle Activity Heatmap"
              onClick={() => setHeatmapOpen((open) => !open)}
              style={toggle}
            >
              <span style={{ display: 'inline-flex', transform: heatmapOpen ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform 200ms' }}>
                <XGlyph name="chevron" size={18} color="var(--text-tertiary)" />
              </span>
            </button>
          </div>
          {heatmapOpen && (
            <div style={{ padding: 20 }}>
              <ActivityHeatmap daily={dashboard.daily || []} currentStreak={lifetime?.currentStreak ?? 0} />
            </div>
          )}
        </div>
      )}

      {showHealth && (
        <div style={card}>
          <div style={{ ...header, ...(healthOpen ? { borderBottom: '1px solid var(--border-color)' } : {}) }}>
            <div style={{ minWidth: 0 }}>
              <h2 style={{ ...text, fontFamily: 'var(--font-headline, inherit)', fontSize: 14, fontWeight: 700, margin: 0 }}>
                Node Health
              </h2>
              <p style={{ ...muted, fontSize: 12, margin: 0 }}>Last 7 days (≥50 real requests)</p>
            </div>
            <button
              type="button"
              aria-expanded={healthOpen}
              aria-label="Toggle Node Health"
              onClick={() => setHealthOpen((open) => !open)}
              style={toggle}
            >
              <span style={{ display: 'inline-flex', transform: healthOpen ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform 200ms' }}>
                <XGlyph name="chevron" size={18} color="var(--text-tertiary)" />
              </span>
            </button>
          </div>
          {healthOpen && (
            <div style={{ padding: 20 }}>
              <NodeHealthTable nodes={dashboard.nodes || []} models={dashboard.models || []} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
