/** Node Health table ported from xroute's NodeHealthTable.svelte. */

import { useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import type { NodeHealth } from './types';

type ScoreVariant = 'success' | 'warning' | 'error';

function scoreVariant(score: number): ScoreVariant {
  if (score >= 90) return 'success';
  if (score >= 70) return 'warning';
  return 'error';
}

function fmtLatency(ms: number | null | undefined): string {
  if (ms == null) return '—';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function fmtSpeed(tps: number | null | undefined): string {
  if (tps == null || Number.isNaN(tps)) return '—';
  return `${tps.toLocaleString()} tok/s`;
}

function fmtLastUsed(iso: string | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function cleanName(value: string | undefined): string {
  return String(value ?? '').trim().replace(/\s+/g, ' ');
}

function rateColor(rate: number | undefined): string {
  if ((rate ?? 0) >= 90) return 'var(--success-color)';
  if ((rate ?? 0) >= 70) return 'var(--warning-color)';
  return 'var(--error-color)';
}

const badgeColors: Record<ScoreVariant, CSSProperties> = {
  success: {
    borderColor: 'color-mix(in srgb, var(--success-color) 45%, transparent)',
    background: 'color-mix(in srgb, var(--success-color) 12%, transparent)',
    color: 'var(--success-color)',
  },
  warning: {
    borderColor: 'color-mix(in srgb, var(--warning-color) 45%, transparent)',
    background: 'color-mix(in srgb, var(--warning-color) 12%, transparent)',
    color: 'var(--warning-color)',
  },
  error: {
    borderColor: 'color-mix(in srgb, var(--error-color) 45%, transparent)',
    background: 'color-mix(in srgb, var(--error-color) 12%, transparent)',
    color: 'var(--error-color)',
  },
};

const css = {
  empty: { padding: '24px 0', textAlign: 'center', color: 'var(--text-secondary)', fontSize: 14 },
  tableWrap: { width: '100%', overflowX: 'auto' },
  table: { width: '100%', minWidth: 760, borderCollapse: 'collapse', textAlign: 'left', fontSize: 12 },
  thead: {
    background: 'var(--bg-secondary)',
    borderBottom: '1px solid var(--border-color)',
    color: 'var(--text-secondary)',
    textTransform: 'uppercase',
    fontSize: 10,
    fontWeight: 600,
    letterSpacing: '0.05em',
  },
  th: { padding: '10px 12px' },
  thRight: { padding: '10px 12px', textAlign: 'right' },
  thCenter: { padding: '10px 12px', textAlign: 'center' },
  tr: { borderBottom: '1px solid var(--border-color)', cursor: 'pointer' },
  childTr: { borderBottom: '1px solid var(--border-color)', background: 'color-mix(in srgb, var(--bg-primary) 40%, transparent)' },
  td: { padding: '10px 12px' },
  nameCell: { padding: '10px 12px', minWidth: 0 },
  nameInner: { display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 },
  chevron: { flex: 'none', color: 'var(--text-secondary)', fontSize: 16, lineHeight: 1 },
  name: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500, color: 'var(--text-primary)' },
  tdRight: { padding: '10px 12px', textAlign: 'right', fontFamily: 'monospace', color: 'var(--text-primary)' },
  cellCenter: { padding: '10px 12px', textAlign: 'center' },
  muted: { padding: '10px 12px', textAlign: 'right', color: 'var(--text-secondary)', whiteSpace: 'nowrap' },
  badge: {
    display: 'inline-block',
    padding: '2px 8px',
    border: '1px solid transparent',
    borderRadius: 999,
    fontSize: 11,
    fontWeight: 600,
  },
  childName: { padding: '8px 12px 8px 40px', minWidth: 0 },
  childModel: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500, color: 'var(--text-primary)' },
  childProvider: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text-secondary)', fontSize: 10 },
  childRight: { padding: '8px 12px', textAlign: 'right', fontFamily: 'monospace', color: 'var(--text-primary)' },
  childCenter: { padding: '8px 12px', textAlign: 'center' },
  childMuted: { padding: '8px 12px', textAlign: 'right', color: 'var(--text-secondary)', whiteSpace: 'nowrap' },
  noModels: { padding: '12px 24px', color: 'var(--text-secondary)', fontStyle: 'italic' },
} satisfies Record<string, CSSProperties>;

function badge(score: number) {
  const variant = scoreVariant(score);
  return (
    <span style={{ ...css.badge, ...badgeColors[variant] }}>{score}</span>
  );
}

export function NodeHealthTable({ nodes, models }: { nodes: NodeHealth[]; models: NodeHealth[] }) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  const ranked = useMemo(
    () => nodes.filter((node): node is NodeHealth & { score: number } => node.score != null),
    [nodes]
  );

  function toggle(name: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }

  const modelsFor = (node: NodeHealth) => models.filter((model) => model.provider === node.provider);

  if (ranked.length === 0) {
    return <p style={css.empty}>No nodes with 50+ requests in this period</p>;
  }

  return (
    <div style={css.tableWrap}>
      <table style={css.table}>
        <thead style={css.thead}>
          <tr>
            <th style={css.th}>Name</th>
            <th style={css.thCenter}>Health</th>
            <th style={css.thRight}>Success</th>
            <th style={css.thRight}>Avg TTFT</th>
            <th style={css.thRight}>Avg Latency</th>
            <th style={css.thRight}>Avg Speed</th>
            <th style={css.thRight}>Requests</th>
            <th style={css.thRight}>Last Used</th>
          </tr>
        </thead>
        <tbody>
          {ranked.map((node) => {
            const open = expanded.has(node.provider);
            const children = modelsFor(node);
            return (
              <FragmentRow
                key={node.provider}
                open={open}
                node={node}
                children={children}
                onToggle={() => toggle(node.provider)}
              />
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function FragmentRow({
  open,
  node,
  children,
  onToggle,
}: {
  open: boolean;
  node: NodeHealth & { score: number };
  children: NodeHealth[];
  onToggle: () => void;
}) {
  return (
    <>
      <tr style={css.tr} onClick={onToggle} aria-expanded={open}>
        <td style={css.nameCell}>
          <div style={css.nameInner}>
            <span style={css.chevron} aria-hidden="true">{open ? '▾' : '▸'}</span>
            <span style={css.name} title={cleanName(node.name)}>{cleanName(node.name)}</span>
          </div>
        </td>
        <td style={css.cellCenter}>{badge(node.score)}</td>
        <td style={{ ...css.tdRight, textAlign: 'right', color: rateColor(node.successRate) }}>
          {node.successRate}%
        </td>
        <td style={css.tdRight}>{fmtLatency(node.avgTtftMs)}</td>
        <td style={css.tdRight}>{fmtLatency(node.avgLatencyMs)}</td>
        <td style={css.tdRight}>{fmtSpeed(node.avgSpeed)}</td>
        <td style={css.tdRight}>{node.requests.toLocaleString()}</td>
        <td style={css.muted}>{fmtLastUsed(node.lastUsed)}</td>
      </tr>
      {open &&
        (children.length === 0 ? (
          <tr>
            <td colSpan={8} style={css.noModels}>No models with 10+ requests under this node</td>
          </tr>
        ) : (
          children.map((model) => (
            <tr key={`${model.provider}|${model.model}`} style={css.childTr}>
              <td style={css.childName}>
                <div style={css.childModel} title={cleanName(model.model)}>{cleanName(model.model)}</div>
                <div style={css.childProvider}>{cleanName(model.provider)}</div>
              </td>
              <td style={css.childCenter}>
                {model.score != null ? badge(model.score) : <span style={{ color: 'var(--text-secondary)' }}>—</span>}
              </td>
              <td style={{ ...css.childRight, textAlign: 'right', color: rateColor(model.successRate) }}>
                {model.successRate}%
              </td>
              <td style={css.childRight}>{fmtLatency(model.avgTtftMs)}</td>
              <td style={css.childRight}>{fmtLatency(model.avgLatencyMs)}</td>
              <td style={css.childRight}>{fmtSpeed(model.avgSpeed)}</td>
              <td style={css.childRight}>{model.requests.toLocaleString()}</td>
              <td style={css.childMuted}>{fmtLastUsed(model.lastUsed)}</td>
            </tr>
          ))
        ))}
    </>
  );
}
