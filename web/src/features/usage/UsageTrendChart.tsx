// Stacked-area trend chart, drawn as plain SVG (no chart library) — the same
// approach as 9router's UsageChart: top families + "other", Costs/Tokens
// toggle, hover/keyboard tooltip, legend with peak, and a collapsible table
// of the same numbers for screen readers. The Y axis, gridlines and X ticks
// mirror the Dashboard's ThroughputChart (five Y ticks from a nice-ceiling
// max, up to five X ticks).

import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { UsageHistoryTimePoint } from '@/services/api/usage';
import {
  chartAreaPath,
  chartYTicks,
  formatCost,
  formatTokenCount,
  isCurrentBucket,
  pickChartXTicks,
  resolveChartSeries,
  stackChartBuckets,
  type ChartMode,
} from './usageView';
import styles from './usage.module.scss';

const WIDTH = 640;
const HEIGHT = 200;
const VIEW_HEIGHT = 218;
const PLOT_LEFT = 56;
const PLOT_RIGHT = 8;
const PLOT_WIDTH = WIDTH - PLOT_LEFT - PLOT_RIGHT;

type UsageTrendChartProps = {
  timeline: readonly UsageHistoryTimePoint[];
  granularity: 'hourly' | 'daily';
  skeleton: boolean;
  exact?: boolean;
};

export function UsageTrendChart({
  timeline,
  granularity,
  skeleton,
  exact = false,
}: UsageTrendChartProps) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<ChartMode>('tokens');
  const [hovered, setHovered] = useState<number | null>(null);
  const [focusedPoint, setFocusedPoint] = useState(0);
  const [tableOpen, setTableOpen] = useState(false);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const fmt = (value: number) => formatTokenCount(value, exact);

  // In Costs mode with no priced families the series falls back to the
  // token ranking, so the chart draws a flat zero line (with a note) instead
  // of the empty state.
  const { series, hasTokens, allFree } = useMemo(
    () => resolveChartSeries(timeline, mode),
    [timeline, mode]
  );
  const stack = useMemo(
    () => stackChartBuckets(timeline, series, mode, granularity),
    [timeline, series, mode, granularity]
  );
  const maxTotal = useMemo(() => Math.max(0, ...stack.map((point) => point.total)), [stack]);
  const { yMax, ticks: yTicks } = useMemo(() => chartYTicks(maxTotal), [maxTotal]);
  const hasData = hasTokens;
  const xTicks = useMemo(() => pickChartXTicks(stack.length), [stack.length]);
  const step = stack.length > 1 ? PLOT_WIDTH / (stack.length - 1) : PLOT_WIDTH;
  const lastPartial =
    stack.length > 0 && isCurrentBucket(stack[stack.length - 1].hour, granularity);

  const xAt = (index: number) => PLOT_LEFT + (stack.length > 1 ? index * step : PLOT_WIDTH / 2);
  const yAt = (value: number) => HEIGHT - (value / yMax) * HEIGHT;
  const formatTick = (value: number) => (mode === 'tokens' ? fmt(value) : formatCost(value));

  const moveFocus = (next: number) => {
    const clamped = Math.max(0, Math.min(stack.length - 1, next));
    setFocusedPoint(clamped);
    setHovered(clamped);
    svgRef.current?.querySelectorAll('rect')[clamped]?.focus();
  };

  const handlePointKey = (event: React.KeyboardEvent<SVGRectElement>) => {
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
    moveFocus(next);
  };

  const hoveredPoint = hovered !== null ? stack[hovered] : null;
  const hoveredIsPartial = hovered !== null && hovered === stack.length - 1 && lastPartial;

  if (skeleton) {
    return (
      <section className={styles.card}>
        <header className={styles.cardHeader}>
          <div>
            <h2>{t('usage.trend_title')}</h2>
            <p>{t('usage.trend_description')}</p>
          </div>
        </header>
        <div className={styles.chartSkeleton} role="status" aria-label={t('common.loading')} />
      </section>
    );
  }

  return (
    <section className={styles.card}>
      <header className={styles.cardHeader}>
        <div>
          <h2>{t('usage.trend_title')}</h2>
          <p>{t('usage.trend_description')}</p>
        </div>
        <div className={styles.chartToggle} role="group" aria-label={t('usage.trend_title')}>
          {(['tokens', 'costs'] as const).map((value) => (
            <button
              key={value}
              type="button"
              className={[styles.toggleBtn, mode === value && styles.toggleActive]
                .filter(Boolean)
                .join(' ')}
              aria-pressed={mode === value}
              onClick={() => setMode(value)}
            >
              {t(value === 'tokens' ? 'usage.chart_mode_tokens' : 'usage.chart_mode_costs')}
            </button>
          ))}
        </div>
      </header>
      {allFree && <p className={styles.freeNote}>{t('usage.chart_all_free')}</p>}
      {timeline.length === 0 || !hasData ? (
        <p className={styles.empty}>{t('usage.chart_empty')}</p>
      ) : (
        <div className={styles.chartStack}>
          <svg
            ref={svgRef}
            viewBox={`0 0 ${WIDTH} ${VIEW_HEIGHT}`}
            className={styles.chartSvg}
            role="img"
            aria-label={t('usage.trend_title')}
          >
            {yTicks.map((tick) => (
              <g key={tick.ratio} aria-hidden="true">
                <line
                  className={tick.value === 0 ? styles.gridlineBase : styles.gridline}
                  x1={PLOT_LEFT}
                  x2={WIDTH - PLOT_RIGHT}
                  y1={yAt(tick.value)}
                  y2={yAt(tick.value)}
                />
                <text
                  className={styles.yTick}
                  x={PLOT_LEFT - 8}
                  // The top tick sits at y=0; without the clamp its label
                  // (middle baseline) is half clipped by the SVG viewport.
                  y={Math.max(8, yAt(tick.value))}
                  textAnchor="end"
                  dominantBaseline="middle"
                >
                  {formatTick(tick.value)}
                </text>
              </g>
            ))}
            <g transform={`translate(${PLOT_LEFT} 0)`}>
              {series.map((entry, band) => (
                <path
                  key={entry.family}
                  d={chartAreaPath(stack, band, PLOT_WIDTH, HEIGHT, yMax)}
                  fill={entry.color}
                  fillOpacity={0.45}
                  stroke={entry.color}
                  strokeWidth={1}
                />
              ))}
            </g>
            {lastPartial && (
              <line
                className={styles.partialMarker}
                x1={xAt(stack.length - 1)}
                x2={xAt(stack.length - 1)}
                y1={0}
                y2={HEIGHT}
                aria-hidden="true"
              />
            )}
            {stack.map((point, index) => (
              <rect
                key={point.hour}
                tabIndex={index === focusedPoint ? 0 : -1}
                aria-label={`${point.label}: ${mode === 'tokens' ? fmt(point.total) : formatCost(point.total)}${index === stack.length - 1 && lastPartial ? ` (${t('usage.chart_partial')})` : ''}`}
                x={xAt(index) - step / 2}
                y={0}
                width={step}
                height={HEIGHT}
                fill="transparent"
                onMouseEnter={() => setHovered(index)}
                onMouseLeave={() => setHovered(null)}
                onFocus={() => {
                  setFocusedPoint(index);
                  setHovered(index);
                }}
                onBlur={() => setHovered(null)}
                onKeyDown={handlePointKey}
              />
            ))}
            {hovered !== null && hoveredPoint && (
              <line
                x1={xAt(hovered)}
                x2={xAt(hovered)}
                y1={0}
                y2={HEIGHT}
                stroke="currentColor"
                strokeWidth={1}
                strokeDasharray="3 3"
                opacity={0.35}
              />
            )}
            {xTicks.map((index) => (
              <text
                key={stack[index].hour}
                className={styles.xTick}
                x={xAt(index)}
                y={HEIGHT + 14}
                textAnchor={index === 0 ? 'start' : index === stack.length - 1 ? 'end' : 'middle'}
                aria-hidden="true"
              >
                {stack[index].label}
              </text>
            ))}
          </svg>
          {hoveredPoint && (
            <div className={styles.chartTooltip} role="status" aria-live="polite">
              <div className={styles.tooltipLabel}>
                {hoveredPoint.label}
                {hoveredIsPartial ? ` (${t('usage.chart_partial')})` : ''}
              </div>
              <div className={styles.tooltipRow}>
                <span>
                  {mode === 'tokens' ? t('usage.chart_mode_tokens') : t('usage.chart_mode_costs')}
                </span>
                <strong>
                  {mode === 'tokens' ? fmt(hoveredPoint.total) : formatCost(hoveredPoint.total)}
                </strong>
              </div>
              {mode === 'tokens' && hoveredPoint.cost > 0 && (
                <div className={styles.tooltipRow}>
                  <span>{t('usage.kpi_cost')}</span>
                  <strong>{formatCost(hoveredPoint.cost)}</strong>
                </div>
              )}
              {series.map((entry, band) => {
                const value = hoveredPoint.values[band] ?? 0;
                if (value <= 0) return null;
                return (
                  <div key={entry.family} className={styles.tooltipRow}>
                    <span className={styles.tooltipFamily}>
                      <i style={{ background: entry.color }} />
                      {entry.family}
                    </span>
                    <span>{mode === 'tokens' ? fmt(value) : formatCost(value)}</span>
                  </div>
                );
              })}
            </div>
          )}
          <div className={styles.chartLegend}>
            {series.map((entry) => (
              <span key={entry.family}>
                <i style={{ background: entry.color }} />
                {entry.family}
              </span>
            ))}
            <span className={styles.peakLabel}>
              {t('usage.chart_peak')} {mode === 'tokens' ? fmt(maxTotal) : formatCost(maxTotal)}
            </span>
          </div>
          <details
            className={styles.viewTable}
            open={tableOpen}
            onToggle={(event) => setTableOpen((event.target as HTMLDetailsElement).open)}
          >
            <summary>{t('usage.chart_view_table')}</summary>
            {tableOpen && (
              <table aria-label={t('usage.trend_title')}>
                <thead>
                  <tr>
                    <th scope="col">
                      {granularity === 'hourly' ? t('usage.chart_hour') : t('usage.chart_day')}
                    </th>
                    <th scope="col">{t('usage.chart_mode_tokens')}</th>
                    <th scope="col">{t('usage.kpi_cost')}</th>
                  </tr>
                </thead>
                <tbody>
                  {stack.map((point) => (
                    <tr key={point.hour}>
                      <th scope="row">{point.label}</th>
                      <td>{fmt(point.tokens)}</td>
                      <td>{formatCost(point.cost)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </details>
        </div>
      )}
    </section>
  );
}
