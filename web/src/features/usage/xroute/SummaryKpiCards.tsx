/** KPI summary cards ported from xroute's SummaryKpiCards.svelte. */

import type { CSSProperties } from 'react';
import { costIn, fmtTokens } from './format';
import type { StatsData } from './types';

const css = {
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
    gap: 16,
    minWidth: 0,
  },
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    minWidth: 0,
    padding: '12px 16px',
    border: '1px solid var(--border-color)',
    borderRadius: 14,
    background: 'var(--bg-primary)',
    boxShadow: 'var(--shadow-soft, 0 1px 3px rgba(0,0,0,0.08))',
  },
  label: {
    color: 'var(--text-secondary)',
    fontSize: 14,
    fontWeight: 600,
    textTransform: 'uppercase',
  },
  value: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: 24,
    fontWeight: 700,
  },
  caption: { color: 'var(--text-secondary)', fontSize: 10 },
} satisfies Record<string, CSSProperties>;

export function SummaryKpiCards({ stats = {} }: { stats?: StatsData }) {
  const cards: { label: string; value: string; color: string; caption?: string }[] = [
    { label: 'Total Requests', value: fmtTokens(stats.totalRequests), color: 'var(--text-primary)' },
    { label: 'Total Input Tokens', value: fmtTokens(stats.totalPromptTokens), color: 'var(--primary-color)' },
    {
      label: 'Cached Tokens',
      value: fmtTokens(stats.totalCachedTokens),
      color: 'var(--info-color, var(--primary-color))',
    },
    { label: 'Output Tokens', value: fmtTokens(stats.totalCompletionTokens), color: 'var(--success-color)' },
    {
      label: 'Est. Cost',
      value: `~${costIn(stats.totalCost ?? 0)}`,
      color: 'var(--warning-color)',
      caption: 'Estimated, not actual billing',
    },
  ];

  return (
    <div style={css.grid}>
      {cards.map((card) => (
        <div key={card.label} style={css.card}>
          <span style={css.label}>{card.label}</span>
          <span style={{ ...css.value, color: card.color }} title={card.caption ? undefined : card.value}>
            {card.value}
          </span>
          {card.caption && <span style={css.caption}>{card.caption}</span>}
        </div>
      ))}
    </div>
  );
}
