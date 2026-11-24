/** Combo fallback flow card from xroute's Usage page. */
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import type { ActiveRequestItem, RecentRequestItem } from './types';
import { MenuIcon } from './SectionMenu';

type Status = 'idle' | 'trying' | 'connected' | 'failed';

interface MemberStep {
  key: string;
  provider: string;
  model: string;
  status: Status;
  note: string;
  color: string;
  latency: number;
}

/** The live stream carries a per-member latency the shared type omits. */
type ComboRecent = RecentRequestItem & { latencyMs?: number };

/** A finished combo run stays on screen long enough to read the outcome. */
const RECENT_WINDOW_MS = 25000;
const PALETTE = ['#22d3ee', '#a78bfa', '#f472b6', '#facc15', '#34d399', '#fb923c', '#60a5fa', '#f87171'];

function colorFor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % 997;
  return PALETTE[h % PALETTE.length];
}

/** 820 -> "820ms", 1240 -> "1.2s", 13400 -> "13s". */
function fmtLatency(ms: number): string {
  if (!ms || ms <= 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return ms >= 10000 ? `${Math.round(ms / 1000)}s` : `${(ms / 1000).toFixed(1)}s`;
}

function initials(name: string): string {
  const s = (name || '').replace(/[^A-Za-z0-9]/g, ' ').trim();
  if (!s) return '?';
  const parts = s.split(/\s+/);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : s.slice(0, 2)).toUpperCase();
}

/** "cutadai/deepseek-v4.1-flash" -> { provider: "cutadai", model: "deepseek-v4.1-flash" }. */
function parseMember(raw: string): { provider: string; model: string } {
  const s = String(raw || '').trim();
  const i = s.indexOf('/');
  return i > 0 ? { provider: s.slice(0, i), model: s.slice(i + 1) } : { provider: s, model: '' };
}

/** Last path segment of a model id. */
function modelTail(model?: string): string {
  const parts = (model || '').toLowerCase().trim().split('/');
  return parts[parts.length - 1];
}

/** A prefix only counts when it ends on a separator ("oc" != "ocz"). */
function sameProvider(a?: string, b?: string): boolean {
  const x = (a || '').toLowerCase().trim();
  const y = (b || '').toLowerCase().trim();
  if (!x || !y) return false;
  if (x === y) return true;
  const [long, short] = x.length >= y.length ? [x, y] : [y, x];
  if (!long.startsWith(short)) return false;
  return /^[^a-z0-9]/.test(long.slice(short.length));
}

/** Row recorded for a member: provider first, model tail only as a fallback. */
function matchMemberRow<T extends { provider?: string; model?: string }>(
  rows: readonly T[],
  provider: string,
  model: string,
  siblings?: readonly string[]
): T | undefined {
  const tail = modelTail(model);
  const byProviderAndTail = rows.find(
    (r) => sameProvider(r.provider, provider) && Boolean(tail) && modelTail(r.model) === tail
  );
  if (byProviderAndTail) return byProviderAndTail;
  const byProvider = rows.find((r) => sameProvider(r.provider, provider));
  if (byProvider) return byProvider;
  if (!tail) return undefined;
  return rows.find((r) => {
    if (modelTail(r.model) !== tail) return false;
    if (!siblings) return true;
    return !siblings.some((s) => !sameProvider(s, provider) && sameProvider(r.provider, s));
  });
}

export function ComboFlowCard({
  combos,
  activeRequests = [],
  recentRequests = [],
  errorProvider = '',
}: {
  combos: { name: string; members: string[]; strategy?: string }[];
  activeRequests?: ActiveRequestItem[];
  recentRequests?: RecentRequestItem[];
  errorProvider?: string;
}) {
  // `now` lives in state so the render stays pure; it advances once a second
  // while a combo is on screen, matching xroute's 25s recent-request window.
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const liveCombo = useMemo(() => {
    for (const r of activeRequests) {
      if (r.comboName) return r.comboName;
    }
    const cutoff = now - RECENT_WINDOW_MS;
    for (const r of recentRequests) {
      if (!r.comboName) continue;
      const t = Date.parse(r.timestamp || '');
      if (Number.isNaN(t) || t >= cutoff) return r.comboName;
    }
    return '';
  }, [activeRequests, recentRequests, now]);

  const definition = useMemo(
    () =>
      (combos || []).find(
        (c) => (c?.name || '').toLowerCase().trim() === (liveCombo || '').toLowerCase().trim()
      ),
    [combos, liveCombo]
  );
  const strategy = (definition?.strategy || '').trim() || 'fallback';
  const memberProviders = useMemo(
    () => (definition?.members || []).map((raw) => parseMember(raw).provider).filter(Boolean),
    [definition]
  );

  const steps = useMemo<MemberStep[]>(() => {
    const def = definition;
    const combo = (liveCombo || '').toLowerCase().trim();
    if (!def || !combo) return [];

    const active = activeRequests.filter(
      (r) => (r.comboName || '').toLowerCase().trim() === combo
    );
    const recent = recentRequests.filter(
      (r) => (r.comboName || '').toLowerCase().trim() === combo
    ) as ComboRecent[];

    return (def.members || []).map((raw) => {
      const { provider, model } = parseMember(raw);
      const inFlight = matchMemberRow(active, provider, model, memberProviders);
      const finished = matchMemberRow(recent, provider, model, memberProviders);
      const finishedStatus = String(finished?.status || '');
      const latency = Number(finished?.latencyMs || 0);
      const resolved = String(inFlight?.provider || finished?.provider || provider);
      const refused = sameProvider(errorProvider, resolved) || sameProvider(errorProvider, provider);

      let status: Status = 'idle';
      let note = 'not used yet';
      if (inFlight) {
        status = 'trying';
        note = 'trying';
      } else if (finished && finishedStatus.toLowerCase() === 'ok') {
        status = 'connected';
        note = 'answered';
      } else if (refused) {
        status = 'failed';
        note = 'failed';
      } else if (finished) {
        status = 'failed';
        note = finishedStatus || 'failed';
      }
      return { key: raw, provider, model, status, note, color: colorFor(provider), latency };
    });
  }, [definition, liveCombo, activeRequests, recentRequests, errorProvider, memberProviders]);

  const counts = {
    trying: steps.filter((s) => s.status === 'trying').length,
    connected: steps.filter((s) => s.status === 'connected').length,
    failed: steps.filter((s) => s.status === 'failed').length,
    idle: steps.filter((s) => s.status === 'idle').length,
  };
  // red the moment anything refused, green once a member answered, amber while trying.
  const routeState: Status =
    counts.failed > 0
      ? 'failed'
      : counts.connected > 0
        ? 'connected'
        : counts.trying > 0
          ? 'trying'
          : 'idle';
  const answeredIndex = steps.findIndex((s) => s.status === 'connected');

  if (!liveCombo || steps.length === 0) return null;

  return (
    <section
      className="cf"
      aria-label="Combo flow"
      style={{
        background: 'var(--bg-primary)',
        border: '1px solid var(--border-color)',
        borderRadius: 14,
        boxShadow: 'var(--shadow, 0 1px 3px rgba(0,0,0,.2))',
        minWidth: 0,
        overflow: 'hidden',
      }}
    >
      <header className="cf-header">
        <div className="cf-heading">
          <span className="cf-kicker">Combo flow</span>
          <span className="cf-name">{liveCombo}</span>
          <span className="cf-strategy">{strategy}</span>
        </div>
        <div className="cf-counters">
          {counts.trying > 0 ? <span data-kind="trying">{counts.trying} trying</span> : null}
          {counts.connected > 0 ? <span data-kind="connected">{counts.connected} answered</span> : null}
          {counts.failed > 0 ? <span data-kind="failed">{counts.failed} failed</span> : null}
          {counts.idle > 0 ? <span data-kind="idle">{counts.idle} remaining</span> : null}
        </div>
      </header>

      <div className="cf-route">
        <div className="cf-chip" data-role="router" data-state={routeState}>
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" style={{ flex: 'none' }}>
            <rect x="8" y="8" width="8" height="8" rx="2" />
            <path d="M12 2v6M12 16v6M2 12h6M16 12h6" />
          </svg>
          <span>xroute</span>
        </div>
        <span className="cf-route-arrow" data-state={routeState} aria-hidden="true">
          <svg viewBox="0 0 40 12" preserveAspectRatio="none">
            <path d="M1 6 H37" />
          </svg>
          {routeState === 'trying' ? <span className="cf-dot" /> : null}
        </span>
        <div className="cf-chip" data-role="combo">
          <MenuIcon name="account_tree" className="cf-chip-icon" size={15} />
          <span className="cf-chip-text">
            <strong>{liveCombo}</strong>
            <small>
              {strategy} · {steps.length} members
            </small>
          </span>
        </div>
      </div>

      <ol className="cf-list">
        {steps.map((step, i) => (
          <li
            key={step.key}
            className="cf-row"
            data-status={step.status}
            data-used={answeredIndex < 0 || i <= answeredIndex ? 'true' : 'false'}
          >
            <span className="cf-order" aria-hidden="true">
              <span className="cf-order-disc">{i + 1}</span>
            </span>

            <div className="cf-row-card">
              <div className="cf-row-main">
                <span className="cf-avatar" style={{ '--tint': step.color } as CSSProperties}>
                  {initials(step.provider)}
                </span>
                <span className="cf-row-names">
                  <strong>{step.provider}</strong>
                  <small title={step.model || step.provider}>{step.model || '—'}</small>
                </span>
                {step.latency > 0 ? (
                  <span className="cf-latency" title="time this member took to answer">
                    {fmtLatency(step.latency)}
                  </span>
                ) : null}
                <span className="cf-status">
                  {step.status === 'connected' ? (
                    <MenuIcon name="check_circle" className="cf-ico" size={13} />
                  ) : step.status === 'failed' ? (
                    <MenuIcon name="cancel" className="cf-ico" size={13} />
                  ) : step.status === 'trying' ? (
                    <MenuIcon name="progress_activity" className="cf-ico cf-spin" size={13} />
                  ) : (
                    <MenuIcon name="radio_button_unchecked" className="cf-ico" size={13} />
                  )}
                  <span className="cf-status-text">{step.note}</span>
                </span>
              </div>

              {step.status === 'failed' && steps[i + 1] ? (
                <p className="cf-handoff">
                  <MenuIcon name="south" className="cf-ico" size={13} />
                  failed, moving to #{i + 2} {steps[i + 1].provider}
                </p>
              ) : step.status === 'connected' ? (
                <p className="cf-handoff cf-handoff-ok">
                  <MenuIcon name="check" className="cf-ico" size={13} />
                  served here — member #{i + 2} and beyond are unused
                </p>
              ) : null}
            </div>
          </li>
        ))}
      </ol>

      <footer className="cf-legend">
        <span data-kind="trying">trying</span>
        <span data-kind="connected">answered</span>
        <span data-kind="failed">failed → moves to the next one</span>
        <span data-kind="idle">not used yet</span>
      </footer>
    </section>
  );
}
