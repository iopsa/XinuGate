/** Port of xroute's CacheAnalyticsView.svelte, backed by XinuGate usage stats. */
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { loadUsagePayload } from './api';
import type { StatsData } from './types';
import { periodLabel } from './types';
import { costIn } from './format';
import { isPanelVisible } from './usagePanel';
import { PeriodSelect } from './PeriodSelect';
import { ViewSelect } from './ViewSelect';
import { XGlyph } from './UsageDashboard';

type CacheView = 'prompt' | 'semantic';

const VIEW_OPTIONS = [
  { value: 'prompt', label: 'Prompt Cache', icon: 'bolt' },
  { value: 'semantic', label: 'Semantic Cache', icon: 'psychology' },
];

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
  disabled?: boolean;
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
                disabled={item.disabled}
                onClick={() => { item.onClick(); setOpen(false); }}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, width: '100%', padding: '7px 10px', border: 0, borderRadius: 4, background: 'transparent', color: item.disabled ? 'var(--text-quaternary)' : 'var(--text-primary)', fontSize: 12, textAlign: 'left', cursor: item.disabled ? 'not-allowed' : 'pointer' }}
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

export function CacheAnalyticsView({ headerLeft }: { headerLeft?: ReactNode }) {
  const [activeView, setActiveView] = useState<CacheView>('prompt');
  const [period, setPeriod] = useState('24h');
  const [stats, setStats] = useState<StatsData | null>(null);
  const [loading, setLoading] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(false);

  const load = (nextPeriod: string): void => {
    setLoading(true);
    void loadUsagePayload(nextPeriod)
      .then((payload) => setStats(payload.stats))
      .catch(() => setStats(null))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load('24h');
  }, []);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = window.setInterval(() => load(period), 15000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, period]);

  const totalRequests = stats?.totalRequests ?? 0;
  const totalInputTokens = stats?.totalPromptTokens ?? 0;
  const totalCachedTokens = stats?.totalCachedTokens ?? 0;
  const cacheRate = 0; // xroute counts requests with cache-control; XinuGate has no such field
  const reuseRatio = totalInputTokens > 0 ? Math.min(100, Math.max(0, (totalCachedTokens / totalInputTokens) * 100)) : 0;

  const pc = {
    totalRequests,
    totalInputTokens,
    totalCachedTokens,
    requestsWithCacheControl: 0,
    totalCacheCreationTokens: 0,
    estimatedCostSaved: 0,
    truncatedProviders: 0,
    truncatedModels: 0,
  };
  const sc = { memoryEntries: 0, hits: 0, misses: 0, hitRate: '0.0', tokensSaved: 0 };
  const providerRows: never[] = [];
  const modelRows: never[] = [];

  const selectView = (next: string): void => {
    setActiveView(next as CacheView);
  };

  const menuItems: MenuItemDef[] = [
    {
      label: 'Auto-refresh',
      note: '15s',
      checked: autoRefresh,
      onClick: () => setAutoRefresh((value) => !value),
    },
    { label: 'Refresh now', disabled: loading, onClick: () => load(period) },
    { label: 'Export CSV', separatorBefore: true, onClick: () => undefined },
    { label: 'Export JSON', onClick: () => undefined },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, minWidth: 0 }}>
            {headerLeft}
            <ViewSelect
              value={activeView}
              options={VIEW_OPTIONS}
              ariaLabel="Cache view"
              onChange={selectView}
            />
            <PeriodSelect
              value={period}
              busy={loading}
              onChange={(next) => { setPeriod(next); load(next); }}
            />
          </div>
          <ActionMenu label="Cache analytics actions" items={menuItems} />
        </div>
        <p style={{ ...muted, fontSize: 14, margin: 0 }}>
          Prompt caching and semantic deduplication tracking across all AI providers.
        </p>
      </div>

      {activeView === 'prompt' ? (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 16 }}>
            <HeroCard label="Cache Rate" value={`${cacheRate.toFixed(1)}%`} sub={`${pc.requestsWithCacheControl} / ${pc.totalRequests} requests`} icon="speed" />
            <HeroCard label="Reuse Ratio" value={`${reuseRatio.toFixed(1)}%`} sub="Cached vs input tokens" icon="savings" />
            <HeroCard label="Cached Tokens" value={pc.totalCachedTokens.toLocaleString()} sub="Read from prompt cache" icon="token" valueStyle={cyan} />
            <HeroCard label="Creation Tokens" value={pc.totalCacheCreationTokens.toLocaleString()} sub="Written to prompt cache" icon="upload" valueStyle={purple} />
            <HeroCard label="Cost Saved" value={costIn(pc.estimatedCostSaved)} sub="Estimated savings" icon="attach_money" valueStyle={emerald} span />
          </div>

          {isPanelVisible('cache.trend') && (
            <div style={panel}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 16 }}>
                <h3 style={sectionTitle}><XGlyph name="dot" size={18} color="var(--primary-color)" />Hourly Cache Trend</h3>
                <p style={sectionDesc}>Requests and cached tokens over time.</p>
                <div style={{ ...subtle, fontSize: 11 }}>Hover over any column to inspect hourly breakdown</div>
              </div>
              {period === 'all' ? (
                <div style={empty}>
                  The hourly trend needs a bounded window — it is one bucket per hour
                  since the ledger began over "All time". Pick a shorter period to see it.
                </div>
              ) : (
                <div style={empty}>
                  No cache activity recorded in the {periodLabel(period).toLowerCase()}.
                </div>
              )}
            </div>
          )}

          {isPanelVisible('cache.provider') && (
            <div style={panel}>
              <h3 style={{ ...sectionTitle, marginBottom: 12 }}><XGlyph name="dot" size={18} color="var(--primary-color)" />Breakdown by Provider</h3>
              {providerRows.length === 0 ? (
                <div style={empty}>No provider prompt cache data recorded yet.</div>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', minWidth: 540, textAlign: 'left', fontSize: 12 }}>
                    <thead>
                      <tr style={{ ...muted, borderBottom: '1px solid var(--border-color)' }}>
                        <th style={th}>Provider</th>
                        <th style={{ ...th, textAlign: 'right' }}>Cached / Total Req</th>
                        <th style={{ ...th, textAlign: 'right' }}>Cached Tokens</th>
                        <th style={{ ...th, textAlign: 'right' }}>Creation Tokens</th>
                        <th style={{ ...th, textAlign: 'right' }}>Hit Rate</th>
                      </tr>
                    </thead>
                    <tbody />
                  </table>
                </div>
              )}
              {pc.truncatedProviders > 0 && (
                <p style={{ ...subtle, fontSize: 12, marginTop: 8 }}>
                  Top {providerRows.length} of {providerRows.length + pc.truncatedProviders} providers by cached tokens. Narrow the period to see the rest.
                </p>
              )}
            </div>
          )}

          {isPanelVisible('cache.model') && (
            <div style={panel}>
              <h3 style={{ ...sectionTitle, marginBottom: 12 }}><XGlyph name="dot" size={18} color="var(--primary-color)" />Breakdown by Model</h3>
              {modelRows.length === 0 ? (
                <div style={empty}>No model prompt cache data recorded yet.</div>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', minWidth: 540, textAlign: 'left', fontSize: 12 }}>
                    <thead>
                      <tr style={{ ...muted, borderBottom: '1px solid var(--border-color)' }}>
                        <th style={th}>Model</th>
                        <th style={{ ...th, textAlign: 'right' }}>Cached / Total Req</th>
                        <th style={{ ...th, textAlign: 'right' }}>Cached Tokens</th>
                        <th style={{ ...th, textAlign: 'right' }}>Creation Tokens</th>
                        <th style={{ ...th, textAlign: 'right' }}>Hit Rate</th>
                      </tr>
                    </thead>
                    <tbody />
                  </table>
                </div>
              )}
              {pc.truncatedModels > 0 && (
                <p style={{ ...subtle, fontSize: 12, marginTop: 8 }}>
                  Top {modelRows.length} of {modelRows.length + pc.truncatedModels} models by cached tokens. Narrow the period to see the rest.
                </p>
              )}
            </div>
          )}
        </>
      ) : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 16 }}>
            <HeroCard label="Memory Entries" value={String(sc.memoryEntries)} sub="In-memory LRU store" icon="memory" />
            <HeroCard label="Hit Rate" value={`${sc.hitRate}%`} sub={`${sc.hits} hits / ${sc.hits + sc.misses} total`} icon="percent" valueStyle={emerald} />
            <HeroCard label="Hits / Misses" value={`${sc.hits} / ${sc.misses}`} sub="Exact & semantic matches" icon="sync_alt" valueStyle={purple} />
            <HeroCard label="Tokens Saved" value={sc.tokensSaved.toLocaleString()} sub="From cached responses" icon="savings" valueStyle={emerald} />
          </div>

          {isPanelVisible('cache.invalidation') && (
            <div style={{ ...panel, display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <h3 style={sectionTitle}><XGlyph name="dot" size={18} color="var(--primary-color)" />Cache Invalidation & Cleanup</h3>
                <p style={sectionDesc}>Invalidate cached responses by model or clear the entire store.</p>
              </div>
              <button type="button" style={{ alignSelf: 'flex-start', display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 14px', border: '1px solid var(--danger-color)', borderRadius: 'var(--radius-md)', background: 'var(--bg-error-light)', color: 'var(--danger-color)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                <XGlyph name="dot" size={16} />Clear All Cache
              </button>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingTop: 8, borderTop: '1px solid var(--border-color)' }}>
                <input
                  type="text"
                  placeholder="Invalidate by model (e.g. gpt-4o, claude-3-5)"
                  style={{ flex: '1 1 240px', padding: '6px 12px', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-md)', background: 'var(--bg-tertiary)', color: 'var(--text-primary)', fontSize: 12 }}
                />
                <button type="button" style={{ padding: '6px 12px', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-md)', background: 'var(--bg-primary)', color: 'var(--text-primary)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                  Invalidate Model
                </button>
              </div>
            </div>
          )}

          {isPanelVisible('cache.entries') && (
            <div style={{ ...panel, display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <h3 style={sectionTitle}><XGlyph name="dot" size={18} color="var(--primary-color)" />Cached Entries</h3>
                <input type="text" placeholder="Search signature/key..." style={{ width: 256, padding: '6px 12px', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-md)', background: 'var(--bg-tertiary)', color: 'var(--text-primary)', fontSize: 12 }} />
              </div>
              <div style={empty}>No cached entries found.</div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
