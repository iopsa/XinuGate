/** Port of xroute's CompressionAnalyticsView.svelte (no backend telemetry in this app). */
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { periodLabel } from './types';
import { costIn } from './format';
import { isPanelVisible } from './usagePanel';
import { PeriodSelect } from './PeriodSelect';
import { XGlyph } from './UsageDashboard';

const text: CSSProperties = { color: 'var(--text-primary)' };
const muted: CSSProperties = { color: 'var(--text-tertiary)' };
const subtle: CSSProperties = { color: 'var(--text-quaternary)' };
const emerald: CSSProperties = { color: 'var(--success-color)' };
const cyan: CSSProperties = { color: '#22d3ee' };
const purple: CSSProperties = { color: '#a78bfa' };

const panel: CSSProperties = {
  borderRadius: 'var(--radius-md)',
  border: '1px solid var(--border-color)',
  background: 'var(--bg-primary)',
  padding: 16,
};

const hero: CSSProperties = {
  ...panel,
  display: 'flex',
  flexDirection: 'column',
  justifyContent: 'space-between',
};

const heroLabel: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  ...muted,
  fontSize: 12,
  fontWeight: 500,
  textTransform: 'uppercase',
  letterSpacing: '0.05em',
};

const heroValue: CSSProperties = { marginTop: 12, fontSize: 24, fontWeight: 700 };
const heroSub: CSSProperties = { ...subtle, fontSize: 12, marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

const sectionTitle: CSSProperties = { ...text, fontSize: 14, fontWeight: 600, margin: 0, display: 'flex', alignItems: 'center', gap: 6 };
const sectionDesc: CSSProperties = { ...subtle, fontSize: 12, margin: 0 };
const empty: CSSProperties = { ...subtle, padding: '48px 0', textAlign: 'center', fontSize: 12 };
const th: CSSProperties = { padding: '10px 12px', fontWeight: 600, whiteSpace: 'nowrap' };

interface MenuItemDef {
  label: string;
  note?: string;
  checked?: boolean;
  separatorBefore?: boolean;
  onClick: () => void;
}

function ActionMenu({ label, items }: { label: string; items: MenuItemDef[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ position: 'relative' }}>
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        style={{ ...muted, border: '1px solid var(--border-color)', borderRadius: 'var(--radius-sm)', background: 'var(--bg-primary)', padding: '5px 10px', cursor: 'pointer', fontSize: 14, lineHeight: 1 }}
      >
        ⋮
      </button>
      {open && (
        <div style={{ position: 'absolute', right: 0, top: '100%', zIndex: 30, minWidth: 224, marginTop: 4, padding: 4, borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-color)', background: 'var(--bg-primary)', boxShadow: '0 12px 30px rgba(0,0,0,0.25)' }}>
          {items.map((item) => (
            <div key={item.label}>
              {item.separatorBefore && <div role="separator" style={{ margin: '4px 0', borderTop: '1px solid var(--border-color)' }} />}
              <button
                type="button"
                onClick={() => { item.onClick(); setOpen(false); }}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, width: '100%', padding: '7px 10px', border: 0, borderRadius: 4, background: 'transparent', color: 'var(--text-primary)', fontSize: 12, textAlign: 'left', cursor: 'pointer' }}
              >
                <span>{item.label}</span>
                {item.note && <span style={subtle}>{item.note}</span>}
                {item.checked && <XGlyph name="check" size={14} />}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function HeroCard({ label, value, sub, valueStyle, icon, span }: {
  label: string;
  value: string;
  sub: string;
  valueStyle?: CSSProperties;
  icon: string;
  span?: boolean;
}) {
  return (
    <div style={{ ...hero, gridColumn: span ? 'span 2' : undefined }}>
      <div style={heroLabel}>
        <span>{label}</span>
        <XGlyph name={icon} size={20} />
      </div>
      <div>
        <div style={{ ...heroValue, ...text, ...valueStyle }}>{value}</div>
        <p style={heroSub}>{sub}</p>
      </div>
    </div>
  );
}

function BreakdownPanel({ title, count, emptyText, icon }: {
  title: string;
  count: string;
  emptyText: string;
  icon: string;
}) {
  return (
    <div style={{ ...panel, display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <h3 style={sectionTitle}><XGlyph name={icon} size={18} color="var(--primary-color)" />{title}</h3>
        <span style={{ ...muted, fontSize: 12 }}>{count}</span>
      </div>
      {emptyText && <div style={empty}>{emptyText}</div>}
    </div>
  );
}

export function CompressionAnalyticsView({ headerLeft }: { headerLeft?: ReactNode }) {
  const [period, setPeriod] = useState('24h');
  const [autoRefresh, setAutoRefresh] = useState(false);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = window.setInterval(() => undefined, 15000);
    return () => window.clearInterval(timer);
  }, [autoRefresh]);

  const modeList: unknown[] = [];
  const providerList: unknown[] = [];
  const modelList: unknown[] = [];
  const topSavers: unknown[] = [];

  const trendUnavailable = period === 'all';

  const menuItems: MenuItemDef[] = [
    {
      label: 'Auto-refresh',
      note: '15s',
      checked: autoRefresh,
      onClick: () => setAutoRefresh((value) => !value),
    },
    { label: 'Refresh now', onClick: () => undefined },
    { label: 'Export CSV', separatorBefore: true, onClick: () => undefined },
    { label: 'Export JSON', onClick: () => undefined },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, minWidth: 0 }}>
            {headerLeft}
            <PeriodSelect value={period} busy={false} onChange={setPeriod} />
          </div>
          <ActionMenu label="Compression analytics actions" items={menuItems} />
        </div>
        <p style={{ ...muted, fontSize: 14, margin: 0 }}>
          Prompt token reduction, engine execution efficiency, and savings telemetry.
        </p>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 16 }}>
        <HeroCard label="Total Requests" value="0" sub="Processed runs" icon="compress" />
        <HeroCard label="Tokens Saved" value="0" sub="Prompt reduction" icon="token" valueStyle={emerald} />
        <HeroCard label="Avg Savings" value="0%" sub="Per request savings" icon="percent" />
        <HeroCard label="Avg Duration" value="0ms" sub="Compression overhead" icon="timer" valueStyle={purple} />
        <HeroCard label="Receipts" value="0" sub="0 real tokens" icon="receipt_long" valueStyle={cyan} />
        <HeroCard label="Est. Saved" value={costIn(0)} sub="Estimated USD saved" icon="attach_money" valueStyle={emerald} />
        <HeroCard label="ROI Speed" value="0 tok/ms" sub="~0 tokens/sec" icon="bolt" valueStyle={emerald} span />
      </div>

      {isPanelVisible('compression.trend') && (
        <div style={panel}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 16 }}>
            <h3 style={sectionTitle}><XGlyph name="dot" size={18} color="var(--primary-color)" />Hourly Token Savings Trend</h3>
            <p style={sectionDesc}>Tokens saved over recent hours.</p>
            <div style={{ ...subtle, fontSize: 11 }}>Hover over any column to inspect hourly savings</div>
          </div>
          {trendUnavailable ? (
            <div style={empty}>
              The hourly trend needs a bounded window — over "All time" it is one
              bucket per hour since the ledger began. Pick a shorter period to see it.
            </div>
          ) : (
            <div style={empty}>
              No compression activity recorded in the {periodLabel(period).toLowerCase()}.
            </div>
          )}
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))', gap: 24 }}>
        {isPanelVisible('compression.mode') && (
          <BreakdownPanel title="Breakdown by Mode" count={`${modeList.length} mode(s)`} emptyText="No compression mode data recorded yet." icon="tune" />
        )}
        {isPanelVisible('compression.provider') && (
          <BreakdownPanel title="Breakdown by Provider" count={`${providerList.length} provider(s)`} emptyText="No provider compression data recorded yet." icon="dns" />
        )}
        {isPanelVisible('compression.model') && (
          <BreakdownPanel title="Breakdown by Model" count={`${modelList.length} model(s)`} emptyText="No model compression data recorded yet." icon="model_training" />
        )}
      </div>

      {isPanelVisible('compression.topSavers') && (
        <div style={panel}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 12 }}>
            <div>
              <h3 style={sectionTitle}><XGlyph name="dot" size={18} color="var(--primary-color)" />Top 10 Biggest Token Savers</h3>
              <p style={sectionDesc}>Individual requests with the highest prompt token reduction.</p>
            </div>
            <span style={{ ...muted, borderRadius: 'var(--radius-full)', background: 'var(--bg-tertiary)', padding: '4px 10px', fontSize: 12, fontWeight: 600 }}>
              {topSavers.length} request(s)
            </span>
          </div>
          {topSavers.length === 0 ? (
            <div style={empty}>No recorded top compression runs yet.</div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', minWidth: 850, textAlign: 'left', fontSize: 12 }}>
                <thead>
                  <tr style={{ ...muted, borderBottom: '1px solid var(--border-color)' }}>
                    <th style={th}>Request ID</th>
                    <th style={th}>Timestamp</th>
                    <th style={th}>Provider / Model</th>
                    <th style={th}>Mode</th>
                    <th style={{ ...th, textAlign: 'right' }}>Original → Compressed</th>
                    <th style={{ ...th, textAlign: 'right' }}>Tokens Saved</th>
                    <th style={{ ...th, textAlign: 'right' }}>Savings %</th>
                    <th style={{ ...th, textAlign: 'right' }}>Overhead</th>
                    <th style={{ ...th, textAlign: 'right' }}>Est. USD</th>
                  </tr>
                </thead>
                <tbody />
              </table>
            </div>
          )}
        </div>
      )}

      {isPanelVisible('compression.receipts') && (
        <div style={panel}>
          <h3 style={{ ...sectionTitle, marginBottom: 12 }}><XGlyph name="dot" size={18} color="var(--primary-color)" />Upstream Usage Receipts Telemetry</h3>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 16, paddingTop: 8 }}>
            {['Prompt Tokens', 'Completion Tokens', 'Total Tokens', 'Cache Read Tokens'].map((label, index) => (
              <div key={label} style={{ padding: 12, borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-color)', background: 'var(--bg-tertiary)' }}>
                <div style={{ ...muted, fontSize: 11, fontWeight: 500, textTransform: 'uppercase' }}>{label}</div>
                <div style={{ ...text, ...(index === 3 ? cyan : {}), fontFamily: 'var(--font-mono, monospace)', fontSize: 18, fontWeight: 700, marginTop: 4 }}>
                  0
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
