/** Plain-SVG stacked area chart ported from xroute's UsageChart.svelte. */

import { useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';
import { costIn, fmtTokens } from './format';
import type { ChartBucket, ViewMode } from './types';

const WIDTH = 640;
const HEIGHT = 200;
const MAX_SERIES = 6;
const FAMILY_COLORS = ['#6366f1', '#f59e0b', '#10b981', '#ef4444', '#8b5cf6', '#06b6d4', '#f43f5e', '#84cc16'];
const OTHER_COLOR = '#64748b';

interface Series {
  family: string;
  color: string;
  total: number;
}

const css = {
  root: { display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 },
  empty: { padding: '40px 0', textAlign: 'center', color: 'var(--text-secondary)', fontSize: 12 },
  plot: { minWidth: 0 },
  svg: { width: '100%', height: 'auto', display: 'block' },
  tooltip: {
    marginTop: 8,
    padding: '8px 12px',
    border: '1px solid var(--border-color)',
    borderRadius: 10,
    background: 'var(--bg-secondary)',
    color: 'var(--text-primary)',
    fontSize: 11,
  },
  tooltipLabel: { fontWeight: 600, color: 'var(--text-secondary)' },
  tooltipRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 4 },
  tooltipFamily: { display: 'inline-flex', alignItems: 'center', gap: 6 },
  swatch: { display: 'inline-block', width: 8, height: 8, borderRadius: 2, flex: 'none' },
  mono: { fontFamily: 'monospace' },
  monoBold: { fontFamily: 'monospace', fontWeight: 700 },
  legend: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '4px 16px',
    paddingTop: 8,
    borderTop: '1px solid var(--border-color)',
    color: 'var(--text-secondary)',
    fontSize: 11,
  },
  legendItem: { display: 'inline-flex', alignItems: 'center', gap: 6 },
  legendSwatch: { display: 'inline-block', width: 10, height: 10, borderRadius: 2, flex: 'none' },
  peak: { marginLeft: 'auto', fontFamily: 'monospace' },
  xAxis: { display: 'flex', justifyContent: 'space-between', color: 'var(--text-secondary)', fontSize: 10 },
  details: { color: 'var(--text-secondary)', fontSize: 11 },
  summary: { cursor: 'pointer', userSelect: 'none' },
  table: { width: '100%', borderCollapse: 'collapse', textAlign: 'left', marginTop: 8 },
  theadRow: { borderBottom: '1px solid var(--border-color)' },
  th: { padding: '4px 8px 4px 0', fontWeight: 600 },
  tbodyRow: { borderBottom: '1px solid var(--border-color)' },
  rowHeader: { padding: '4px 8px 4px 0', fontWeight: 400, color: 'var(--text-primary)' },
  td: { padding: '4px 8px 4px 0', fontFamily: 'monospace' },
} satisfies Record<string, CSSProperties>;

export function UsageChart({ buckets, viewMode }: { buckets: ChartBucket[]; viewMode: ViewMode }) {
  const [hovered, setHovered] = useState<number | null>(null);
  const [focusedPoint, setFocusedPoint] = useState(0);
  const [tableOpen, setTableOpen] = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);

  // Rank model families by period total, keep the top six and fold the rest
  // into "other" so every plotted colour has a named legend entry.
  const families = useMemo<Series[]>(() => {
    const totals = new Map<string, number>();
    for (const bucket of buckets) {
      for (const [family, tokens] of Object.entries(bucket.byModel || {})) {
        totals.set(family, (totals.get(family) || 0) + (tokens || 0));
      }
    }
    const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1]);
    const kept = ranked.slice(0, MAX_SERIES);
    const tail = ranked.slice(MAX_SERIES);
    const series: Series[] = kept.map(([family, total], i) => ({
      family,
      total,
      color: FAMILY_COLORS[i % FAMILY_COLORS.length],
    }));
    if (tail.length > 0) {
      series.push({ family: 'other', total: tail.reduce((sum, [, value]) => sum + value, 0), color: OTHER_COLOR });
    }
    return series;
  }, [buckets]);

  const keptFamilies = useMemo(() => families.slice(0, MAX_SERIES).map((s) => s.family), [families]);

  const stack = useMemo(
    () =>
      buckets.map((bucket) => {
        const values = families.map((s) =>
          s.family === 'other'
            ? Object.entries(bucket.byModel || {})
                .filter(([family]) => !keptFamilies.includes(family))
                .reduce((sum, [, value]) => sum + (value || 0), 0)
            : bucket.byModel?.[s.family] || 0
        );
        const cumulative: number[] = [];
        let acc = 0;
        for (const value of values) {
          acc += value;
          cumulative.push(acc);
        }
        return { bucket, cumulative, total: acc };
      }),
    [buckets, families, keptFamilies]
  );

  const maxTotal = useMemo(() => Math.max(1, ...stack.map((s) => s.total)), [stack]);
  const hasData = stack.some((s) => s.total > 0);
  const step = buckets.length > 1 ? WIDTH / (buckets.length - 1) : WIDTH;
  const xAt = (index: number) => (buckets.length > 1 ? index * step : WIDTH / 2);
  const yAt = (value: number) => HEIGHT - (value / maxTotal) * HEIGHT;
  const hourly = /^\d\d:\d\d$/.test(buckets[0]?.label || '');

  function areaPath(band: number): string {
    if (stack.length === 0) return '';
    const top = stack.map((s, i) => `${xAt(i)},${yAt(s.cumulative[band] || 0)}`).join(' L ');
    const bottom = stack
      .map((s, i) => {
        const idx = stack.length - 1 - i;
        const lower = band === 0 ? 0 : s.cumulative[band - 1] || 0;
        return `${xAt(idx)},${yAt(lower)}`;
      })
      .join(' L ');
    return `M ${top} L ${bottom} Z`;
  }

  function handlePointKey(event: KeyboardEvent<SVGRectElement>) {
    const index = focusedPoint;
    let next: number;
    if (event.key === 'ArrowRight') next = index + 1;
    else if (event.key === 'ArrowLeft') next = index - 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = stack.length - 1;
    else if (event.key === 'Escape') {
      event.preventDefault();
      setHovered(null);
      return;
    } else return;

    event.preventDefault();
    next = Math.max(0, Math.min(stack.length - 1, next));
    setFocusedPoint(next);
    setHovered(next);
    svgRef.current?.querySelectorAll<SVGRectElement>('rect')[next]?.focus();
  }

  const point = hovered !== null ? stack[hovered] : undefined;

  return (
    <div style={css.root} data-view-mode={viewMode}>
      {!hasData ? (
        <div style={css.empty}>No usage recorded in this period.</div>
      ) : (
        <>
          <div style={css.plot}>
            <svg ref={svgRef} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} style={css.svg} role="img" aria-label="Usage trend chart">
              {families.map((s, band) => (
                <path
                  key={s.family}
                  d={areaPath(band)}
                  fill={s.color}
                  fillOpacity="0.45"
                  stroke={s.color}
                  strokeWidth="1"
                />
              ))}
              {stack.map((s, i) => (
                <rect
                  key={i}
                  tabIndex={i === focusedPoint ? 0 : -1}
                  aria-label={`${s.bucket.label}: ${fmtTokens(s.bucket.tokens)} tokens`}
                  x={xAt(i) - step / 2}
                  y={0}
                  width={step}
                  height={HEIGHT}
                  fill="transparent"
                  onMouseEnter={() => setHovered(i)}
                  onMouseLeave={() => setHovered(null)}
                  onFocus={() => {
                    setFocusedPoint(i);
                    setHovered(i);
                  }}
                  onBlur={() => setHovered(null)}
                  onKeyDown={handlePointKey}
                />
              ))}
              {point && (
                <line
                  x1={xAt(hovered as number)}
                  x2={xAt(hovered as number)}
                  y1="0"
                  y2={HEIGHT}
                  stroke="currentColor"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                  opacity="0.35"
                />
              )}
            </svg>
            {point && (
              <div role="status" aria-live="polite" style={css.tooltip}>
                <div style={css.tooltipLabel}>{point.bucket.label}</div>
                <div style={css.tooltipRow}>
                  <span>Tokens</span>
                  <span style={css.monoBold}>{fmtTokens(point.bucket.tokens)}</span>
                </div>
                <div style={{ ...css.tooltipRow, color: 'var(--warning-color)' }}>
                  <span>Est. cost</span>
                  <span style={css.monoBold}>~{costIn(point.bucket.cost ?? 0)}</span>
                </div>
                {families.map((s, band) => {
                  const value = point.cumulative[band] - (band > 0 ? point.cumulative[band - 1] : 0);
                  return value > 0 ? (
                    <div key={s.family} style={css.tooltipRow}>
                      <span style={css.tooltipFamily}>
                        <span style={{ ...css.swatch, background: s.color }} />
                        {s.family}
                      </span>
                      <span style={css.mono}>{fmtTokens(value)}</span>
                    </div>
                  ) : null;
                })}
              </div>
            )}
          </div>

          <div style={css.legend}>
            {families.map((s) => (
              <span key={s.family} style={css.legendItem}>
                <span style={{ ...css.legendSwatch, background: s.color }} />
                {s.family}
              </span>
            ))}
            <span style={css.peak}>Peak {fmtTokens(maxTotal)}</span>
          </div>

          <div style={css.xAxis}>
            <span>{buckets[0]?.label}</span>
            <span>{buckets[buckets.length - 1]?.label}</span>
          </div>

          <details style={css.details} onToggle={(event) => setTableOpen(event.currentTarget.open)}>
            <summary style={css.summary}>View table</summary>
            {tableOpen && (
              <table style={css.table} aria-label="Usage trend table">
                <thead>
                  <tr style={css.theadRow}>
                    <th scope="col" style={css.th}>{hourly ? 'Hour' : 'Day'}</th>
                    <th scope="col" style={{ ...css.th, textAlign: 'right' }}>Tokens</th>
                    <th scope="col" style={{ ...css.th, textAlign: 'right' }}>Est. cost</th>
                  </tr>
                </thead>
                <tbody>
                  {stack.map((s, i) => (
                    <tr key={i} style={css.tbodyRow}>
                      <th scope="row" style={css.rowHeader}>{s.bucket.label}</th>
                      <td style={{ ...css.td, textAlign: 'right' }}>{fmtTokens(s.bucket.tokens)}</td>
                      <td style={{ ...css.td, textAlign: 'right' }}>~{costIn(s.bucket.cost ?? 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </details>
        </>
      )}
    </div>
  );
}
