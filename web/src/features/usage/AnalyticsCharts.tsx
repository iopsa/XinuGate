// Charts for the rebuilt Usage Overview (Omniroute §4.4–§4.8), all hand-rolled
// SVG like the existing charts — no chart library. The heatmap is not
// clickable (Omniroute parity); the model-over-time chart caps at the top 8
// models + "other" (see analyticsView.ts).

import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  buildHeatmap,
  formatCostPrecise,
  heatLevel,
  rankModelSeries,
  stackModelSeries,
  type DonutSegment,
} from './analyticsView';
import {
  chartAreaPath,
  chartYTicks,
  formatCost,
  formatTokenCount,
  pickChartXTicks,
} from './usageView';
import type { UsageAnalytics } from '@/services/api/usage';
import styles from './usage.module.scss';

const DONUT_CIRCUMFERENCE = 2 * Math.PI * 42;

// ---------------------------------------------------------------------------
// Activity heatmap + Most Active Day + Weekly (§4.4).
// ---------------------------------------------------------------------------

export function ActivityHeatmap({ data, exact }: { data: UsageAnalytics; exact: boolean }) {
  const { t } = useTranslation();
  const heatmap = useMemo(() => buildHeatmap(data.activityMap), [data.activityMap]);
  const fmt = (value: number) => formatTokenCount(value, exact);
  const cells = useMemo(() => heatmap.weeks.flat(), [heatmap]);

  const mostActiveLabel =
    heatmap.mostActive7d === null
      ? t('usage.analytics_most_active_empty')
      : new Date(`${heatmap.mostActive7d.date}T12:00:00`).toLocaleDateString('en-US', {
          weekday: 'long',
          month: 'short',
          day: 'numeric',
        });

  return (
    <section className={styles.card}>
      <header className={styles.cardHeader}>
        <div>
          <h2>{t('usage.analytics_heatmap_title')}</h2>
          <p>
            {t('usage.analytics_heatmap_summary', {
              days: heatmap.activeDays,
              tokens: fmt(heatmap.totalTokens),
            })}
          </p>
        </div>
      </header>
      <div className={styles.heatmapScroll}>
        <div
          className={styles.heatmapGrid}
          role="img"
          aria-label={t('usage.analytics_heatmap_title')}
        >
          {cells.map((cell, index) =>
            cell === null ? (
              <span key={index} className={styles.heatmapCellEmpty} />
            ) : (
              <span
                key={cell.date}
                className={`${styles.heatmapCell} ${styles[`heatmapLevel${cell.level}` as keyof typeof styles]}`}
                title={`${cell.date}: ${fmt(cell.tokens)}`}
              />
            )
          )}
        </div>
      </div>
      <div className={styles.heatmapLegend}>
        <span>{t('usage.analytics_heatmap_less')}</span>
        {[0, 1, 2, 3, 4].map((level) => (
          <i
            key={level}
            className={`${styles.heatmapCell} ${styles[`heatmapLevel${level}` as keyof typeof styles]}`}
          />
        ))}
        <span>{t('usage.analytics_heatmap_more')}</span>
      </div>
      <div className={styles.heatmapWidgets}>
        <div className={styles.heatmapWidget}>
          <span>{t('usage.analytics_most_active')}</span>
          <strong>{mostActiveLabel}</strong>
          {heatmap.mostActive7d !== null && (
            <em title={fmt(heatmap.mostActive7d.tokens)}>{fmt(heatmap.mostActive7d.tokens)}</em>
          )}
        </div>
        <div className={styles.heatmapWidget}>
          <span>{t('usage.analytics_weekly')}</span>
          <div className={styles.weeklyBoxes}>
            {heatmap.weekly.map((day) => (
              <div
                key={day.date}
                className={styles.weeklyBox}
                title={`${day.date}: ${fmt(day.tokens)}`}
              >
                <i
                  className={`${styles.heatmapCell} ${styles[`heatmapLevel${heatLevel(day.tokens, heatmap.maxTokens)}` as keyof typeof styles]}`}
                />
                <span>{day.weekday}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Daily Trend: stacked Input+Output bars per day + Cost line on a right $
// axis, shown only when some day has cost > 0 (§4.5).
// ---------------------------------------------------------------------------

const TREND_WIDTH = 640;
const TREND_HEIGHT = 200;
const TREND_VIEW_HEIGHT = 218;
const TREND_LEFT = 56;
const TREND_RIGHT = 44;
const TREND_PLOT = TREND_WIDTH - TREND_LEFT - TREND_RIGHT;

export function DailyTrendChart({ data, exact }: { data: UsageAnalytics; exact: boolean }) {
  const { t } = useTranslation();
  const [hovered, setHovered] = useState<number | null>(null);
  const points = data.dailyTrend;
  const fmt = (value: number) => formatTokenCount(value, exact);
  const hasCost = useMemo(() => points.some((point) => point.cost > 0), [points]);
  const maxTotal = useMemo(
    () => Math.max(0, ...points.map((point) => point.promptTokens + point.completionTokens)),
    [points]
  );
  const maxCost = useMemo(() => Math.max(0, ...points.map((point) => point.cost)), [points]);
  const { yMax, ticks: yTicks } = useMemo(() => chartYTicks(maxTotal), [maxTotal]);
  const xTicks = useMemo(() => pickChartXTicks(points.length, 6), [points.length]);
  const hasData = maxTotal > 0;
  const barWidth = points.length > 0 ? (TREND_PLOT / points.length) * 0.7 : 0;

  const xAt = (index: number) =>
    TREND_LEFT + (points.length > 1 ? (index * TREND_PLOT) / (points.length - 1) : TREND_PLOT / 2);
  const yAt = (value: number) => TREND_HEIGHT - (yMax > 0 ? (value / yMax) * TREND_HEIGHT : 0);
  const costYAt = (value: number) =>
    TREND_HEIGHT - (maxCost > 0 ? (value / maxCost) * TREND_HEIGHT : 0);
  const shortDate = (iso: string) => {
    const [, month, day] = iso.split('-');
    return `${month}-${day}`;
  };

  const hoveredPoint = hovered !== null ? points[hovered] : null;
  // SVG polyline points are space-separated "x,y" pairs (path "M … L …"
  // syntax is invalid here and logs a rendering error).
  const costLine =
    hasCost && points.length > 1
      ? points
          .map(
            (point, index) =>
              `${Math.round(xAt(index) * 100) / 100},${Math.round(costYAt(point.cost) * 100) / 100}`
          )
          .join(' ')
      : '';

  return (
    <section className={styles.card}>
      <header className={styles.cardHeader}>
        <div>
          <h2>{t('usage.analytics_trend_title')}</h2>
          <p>{t('usage.analytics_trend_description')}</p>
        </div>
      </header>
      {!hasData ? (
        <p className={styles.empty}>{t('usage.chart_empty')}</p>
      ) : (
        <div className={styles.chartStack}>
          <svg
            viewBox={`0 0 ${TREND_WIDTH} ${TREND_VIEW_HEIGHT}`}
            className={styles.chartSvg}
            role="img"
            aria-label={t('usage.analytics_trend_title')}
          >
            {yTicks.map((tick) => (
              <g key={tick.ratio} aria-hidden="true">
                <line
                  className={tick.value === 0 ? styles.gridlineBase : styles.gridline}
                  x1={TREND_LEFT}
                  x2={TREND_WIDTH - TREND_RIGHT}
                  y1={yAt(tick.value)}
                  y2={yAt(tick.value)}
                />
                <text
                  className={styles.yTick}
                  x={TREND_LEFT - 8}
                  y={Math.max(8, yAt(tick.value))}
                  textAnchor="end"
                  dominantBaseline="middle"
                >
                  {fmt(tick.value)}
                </text>
              </g>
            ))}
            {hasCost && (
              <text
                className={styles.yTick}
                x={TREND_WIDTH - TREND_RIGHT + 6}
                y={10}
                textAnchor="start"
              >
                {formatCost(maxCost)}
              </text>
            )}
            {points.map((point, index) => {
              const inputHeight = yMax > 0 ? (point.promptTokens / yMax) * TREND_HEIGHT : 0;
              const outputHeight = yMax > 0 ? (point.completionTokens / yMax) * TREND_HEIGHT : 0;
              return (
                <g key={point.date}>
                  <rect
                    className={styles.trendBarInput}
                    x={xAt(index) - barWidth / 2}
                    y={TREND_HEIGHT - inputHeight}
                    width={barWidth}
                    height={Math.max(0, inputHeight)}
                  />
                  <rect
                    className={styles.trendBarOutput}
                    x={xAt(index) - barWidth / 2}
                    y={TREND_HEIGHT - inputHeight - outputHeight}
                    width={barWidth}
                    height={Math.max(0, outputHeight)}
                  />
                  <rect
                    x={xAt(index) - barWidth / 2 - 2}
                    y={0}
                    width={barWidth + 4}
                    height={TREND_HEIGHT}
                    fill="transparent"
                    onMouseEnter={() => setHovered(index)}
                    onMouseLeave={() => setHovered(null)}
                  />
                </g>
              );
            })}
            {costLine !== '' && (
              <polyline
                points={costLine}
                fill="none"
                stroke="var(--viz-warning, #d99a3c)"
                strokeWidth={1.5}
              />
            )}
            {xTicks.map((index) => (
              <text
                key={points[index].date}
                className={styles.xTick}
                x={xAt(index)}
                y={TREND_HEIGHT + 14}
                textAnchor={index === 0 ? 'start' : index === points.length - 1 ? 'end' : 'middle'}
                aria-hidden="true"
              >
                {shortDate(points[index].date)}
              </text>
            ))}
          </svg>
          {hoveredPoint && (
            <div className={styles.chartTooltip} role="status" aria-live="polite">
              <div className={styles.tooltipLabel}>{hoveredPoint.date}</div>
              <div className={styles.tooltipRow}>
                <span>{t('usage.col_input')}</span>
                <strong>{fmt(hoveredPoint.promptTokens)}</strong>
              </div>
              <div className={styles.tooltipRow}>
                <span>{t('usage.col_output')}</span>
                <strong>{fmt(hoveredPoint.completionTokens)}</strong>
              </div>
              {hoveredPoint.cost > 0 && (
                <div className={styles.tooltipRow}>
                  <span>{t('usage.kpi_cost')}</span>
                  <strong>{formatCostPrecise(hoveredPoint.cost)}</strong>
                </div>
              )}
            </div>
          )}
          <div className={styles.chartLegend}>
            <span>
              <i className={styles.dotInput} />
              {t('usage.col_input')}
            </span>
            <span>
              <i className={styles.dotOutput} />
              {t('usage.col_output')}
            </span>
            {hasCost && <span>{t('usage.kpi_cost')}</span>}
          </div>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Generic donut card (§4.5 cost by provider, §4.8 by account / by API key).
// ---------------------------------------------------------------------------

export function DonutCard({
  title,
  description,
  segments,
  formatValue,
  emptyText,
}: {
  title: string;
  description?: string;
  segments: DonutSegment[];
  formatValue: (value: number) => string;
  emptyText: string;
}) {
  const total = segments.reduce((sum, segment) => sum + segment.value, 0);
  const parts = useMemo(
    () =>
      segments.map((segment, index) => {
        const length = total > 0 ? (segment.value / total) * DONUT_CIRCUMFERENCE : 0;
        const before = segments
          .slice(0, index)
          .reduce(
            (sum, previous) =>
              sum + (total > 0 ? (previous.value / total) * DONUT_CIRCUMFERENCE : 0),
            0
          );
        return { ...segment, length, dashOffset: -before };
      }),
    [segments, total]
  );

  return (
    <section className={styles.card}>
      <header className={styles.cardHeader}>
        <div>
          <h2>{title}</h2>
          {description ? <p>{description}</p> : null}
        </div>
      </header>
      {segments.length === 0 ? (
        <p className={styles.empty}>{emptyText}</p>
      ) : (
        <div className={styles.breakdown}>
          <div className={styles.donut}>
            <svg viewBox="0 0 100 100" role="img" aria-label={title}>
              <circle className={styles.donutTrack} cx="50" cy="50" r="42" />
              {parts.map((part) =>
                part.length <= 0 ? null : (
                  <circle
                    key={part.label}
                    cx="50"
                    cy="50"
                    r="42"
                    stroke={part.color}
                    strokeDasharray={`${part.length} ${DONUT_CIRCUMFERENCE - part.length}`}
                    strokeDashoffset={part.dashOffset}
                    transform="rotate(-90 50 50)"
                  />
                )
              )}
            </svg>
            <div className={styles.donutCenter}>
              <strong>{formatValue(total)}</strong>
              <span>{title}</span>
            </div>
          </div>
          <div className={styles.segments}>
            {parts.map((part) => (
              <div key={part.label} className={styles.segment}>
                <div className={styles.segmentHead}>
                  <i style={{ background: part.color, width: 8, height: 8, borderRadius: 2 }} />
                  <span title={part.label}>{part.label}</span>
                  <strong title={formatValue(part.value)}>{formatValue(part.value)}</strong>
                  <em>{total > 0 ? `${((part.value / total) * 100).toFixed(1)}%` : '—'}</em>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Service Tier Breakdown (§4.6): exactly one standard row by convention.
// ---------------------------------------------------------------------------

export function ServiceTierCard({ data, exact }: { data: UsageAnalytics; exact: boolean }) {
  const { t } = useTranslation();
  const rows = data.byServiceTier;
  if (rows.length === 0) return null;
  const totalRequests = data.summary.totalRequests;
  const totalCost = data.summary.totalCost;
  return (
    <section className={styles.card}>
      <header className={styles.cardHeader}>
        <div>
          <h2>{t('usage.analytics_tier_title')}</h2>
          <p>{t('usage.analytics_tier_description')}</p>
        </div>
      </header>
      {rows.map((row) => {
        const share = totalRequests > 0 ? (row.requests / totalRequests) * 100 : 0;
        const costShare = totalCost > 0 ? (row.cost / totalCost) * 100 : 0;
        return (
          <div key={row.serviceTier} className={styles.tierRow}>
            <div className={styles.tierHead}>
              <i className={styles.dot_standard} />
              <span className={styles.tierLabel}>
                {row.serviceTier.charAt(0).toUpperCase() + row.serviceTier.slice(1)}
              </span>
              <strong>
                {t('usage.analytics_tier_requests', {
                  count: row.requests,
                  tokens: formatTokenCount(row.totalTokens, exact),
                })}
              </strong>
              <em>{formatCost(row.cost)}</em>
            </div>
            <div className={styles.tierSub}>
              <span>{t('usage.analytics_tier_cost_share', { pct: costShare.toFixed(1) })}</span>
            </div>
            <div className={styles.segmentTrack}>
              <span className={styles.fill_standard} style={{ width: `${share}%` }} />
            </div>
          </div>
        );
      })}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Model Usage Over Time: stacked area per model (§4.7), 240px.
// ---------------------------------------------------------------------------

const MOT_WIDTH = 640;
const MOT_HEIGHT = 240;
const MOT_VIEW_HEIGHT = 258;
const MOT_LEFT = 56;
const MOT_RIGHT = 8;
const MOT_PLOT = MOT_WIDTH - MOT_LEFT - MOT_RIGHT;

export function ModelOverTimeChart({ data, exact }: { data: UsageAnalytics; exact: boolean }) {
  const { t } = useTranslation();
  const [hovered, setHovered] = useState<number | null>(null);
  const [focusedPoint, setFocusedPoint] = useState(0);
  const { series, otherTotal } = useMemo(() => rankModelSeries(data), [data]);
  const stack = useMemo(() => stackModelSeries(data, series), [data, series]);
  const fmt = (value: number) => formatTokenCount(value, exact);

  // Cumulative bands for chartAreaPath (same shape as the family chart).
  const areaPoints = useMemo(
    () =>
      stack.map((point, index) => {
        const cumulative: number[] = [];
        let acc = 0;
        for (const value of point.values) {
          acc += value;
          cumulative.push(acc);
        }
        return {
          hour: index,
          label: point.date,
          total: point.total,
          tokens: point.total,
          cost: 0,
          values: point.values,
          cumulative,
        };
      }),
    [stack]
  );
  const maxTotal = useMemo(() => Math.max(0, ...stack.map((point) => point.total)), [stack]);
  const { yMax, ticks: yTicks } = useMemo(() => chartYTicks(maxTotal), [maxTotal]);
  const xTicks = useMemo(() => pickChartXTicks(stack.length, 6), [stack.length]);
  const hasData = maxTotal > 0;
  const step = stack.length > 1 ? MOT_PLOT / (stack.length - 1) : MOT_PLOT;

  const xAt = (index: number) => MOT_LEFT + (stack.length > 1 ? index * step : MOT_PLOT / 2);
  const yAt = (value: number) => MOT_HEIGHT - (yMax > 0 ? (value / yMax) * MOT_HEIGHT : 0);
  const shortDate = (iso: string) => {
    const [, month, day] = iso.split('-');
    return `${month}/${day}`;
  };

  const hoveredPoint = hovered !== null ? areaPoints[hovered] : null;
  const moveFocus = (next: number) => {
    const clamped = Math.max(0, Math.min(stack.length - 1, next));
    setFocusedPoint(clamped);
    setHovered(clamped);
  };
  const handlePointKey = (event: React.KeyboardEvent<SVGRectElement>) => {
    let next: number;
    if (event.key === 'ArrowRight') next = focusedPoint + 1;
    else if (event.key === 'ArrowLeft') next = focusedPoint - 1;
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

  return (
    <section className={styles.card}>
      <header className={styles.cardHeader}>
        <div>
          <h2>{t('usage.analytics_model_over_time_title')}</h2>
          <p>{t('usage.analytics_model_over_time_description')}</p>
        </div>
      </header>
      {!hasData ? (
        <p className={styles.empty}>{t('usage.chart_empty')}</p>
      ) : (
        <div className={styles.chartStack}>
          <svg
            viewBox={`0 0 ${MOT_WIDTH} ${MOT_VIEW_HEIGHT}`}
            className={styles.chartSvg}
            role="img"
            aria-label={t('usage.analytics_model_over_time_title')}
          >
            {yTicks.map((tick) => (
              <g key={tick.ratio} aria-hidden="true">
                <line
                  className={tick.value === 0 ? styles.gridlineBase : styles.gridline}
                  x1={MOT_LEFT}
                  x2={MOT_WIDTH - MOT_RIGHT}
                  y1={yAt(tick.value)}
                  y2={yAt(tick.value)}
                />
                <text
                  className={styles.yTick}
                  x={MOT_LEFT - 8}
                  y={Math.max(8, yAt(tick.value))}
                  textAnchor="end"
                  dominantBaseline="middle"
                >
                  {fmt(tick.value)}
                </text>
              </g>
            ))}
            <g transform={`translate(${MOT_LEFT} 0)`}>
              {series.map((entry, band) => (
                <path
                  key={entry.name}
                  d={chartAreaPath(areaPoints, band, MOT_PLOT, MOT_HEIGHT, yMax)}
                  fill={entry.color}
                  fillOpacity={0.4}
                  stroke={entry.color}
                  strokeWidth={1.5}
                />
              ))}
            </g>
            {stack.map((point, index) => (
              <rect
                key={point.date}
                tabIndex={index === focusedPoint ? 0 : -1}
                aria-label={`${point.date}: ${fmt(point.total)}`}
                x={xAt(index) - step / 2}
                y={0}
                width={step}
                height={MOT_HEIGHT}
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
                y2={MOT_HEIGHT}
                stroke="currentColor"
                strokeWidth={1}
                strokeDasharray="3 3"
                opacity={0.35}
              />
            )}
            {xTicks.map((index) => (
              <text
                key={stack[index].date}
                className={styles.xTick}
                x={xAt(index)}
                y={MOT_HEIGHT + 14}
                textAnchor={index === 0 ? 'start' : index === stack.length - 1 ? 'end' : 'middle'}
                aria-hidden="true"
              >
                {shortDate(stack[index].date)}
              </text>
            ))}
          </svg>
          {hoveredPoint && (
            <div className={styles.chartTooltip} role="status" aria-live="polite">
              <div className={styles.tooltipLabel}>{hoveredPoint.label}</div>
              <div className={styles.tooltipRow}>
                <span>{t('usage.col_total')}</span>
                <strong>{fmt(hoveredPoint.total)}</strong>
              </div>
              {series.map((entry, band) => {
                const value = hoveredPoint.values[band] ?? 0;
                if (value <= 0) return null;
                return (
                  <div key={entry.name} className={styles.tooltipRow}>
                    <span className={styles.tooltipFamily}>
                      <i style={{ background: entry.color }} />
                      {entry.name}
                    </span>
                    <span>{fmt(value)}</span>
                  </div>
                );
              })}
            </div>
          )}
          <div className={`${styles.chartLegend} ${styles.legendScroll}`}>
            {series.map((entry) => (
              <span key={entry.name} title={`${entry.name}: ${fmt(entry.total)}`}>
                <i style={{ background: entry.color }} />
                {entry.name}
              </span>
            ))}
            {otherTotal > 0 && (
              <span className={styles.peakLabel}>
                {t('usage.analytics_model_other', {
                  count: data.modelNames.length - series.length + 1,
                })}
              </span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
