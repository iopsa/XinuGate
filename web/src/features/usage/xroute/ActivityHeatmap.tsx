/** GitHub-style activity heatmap ported from xroute's ActivityHeatmap.svelte. */

import { useMemo } from 'react';
import type { CSSProperties } from 'react';
import { fmtTokens } from './format';
import type { UsageDailyPoint } from './types';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const LEVEL_COLORS = [
  'var(--bg-tertiary)',
  'color-mix(in srgb, var(--primary-color) 25%, var(--bg-tertiary))',
  'color-mix(in srgb, var(--primary-color) 50%, var(--bg-tertiary))',
  'color-mix(in srgb, var(--primary-color) 75%, var(--bg-tertiary))',
  'var(--primary-color)',
];

interface Week {
  month: string;
  cells: (UsageDailyPoint | null)[];
}

function monthName(month: number): string {
  return ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][month];
}

const css = {
  empty: { padding: '24px 0', textAlign: 'center', color: 'var(--text-secondary)', fontSize: 14 },
  root: { display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 },
  scroll: { minWidth: 0, overflowX: 'auto' },
  grid: { display: 'flex', gap: 3, minWidth: 'max-content' },
  weekdays: { display: 'flex', flexDirection: 'column', gap: 3, paddingTop: 15, width: 28, flex: 'none', userSelect: 'none' },
  weekday: { height: 12, lineHeight: '12px', color: 'var(--text-secondary)', fontSize: 9 },
  week: { display: 'flex', flexDirection: 'column', gap: 3 },
  month: { height: 12, lineHeight: '12px', color: 'var(--text-secondary)', fontSize: 9, whiteSpace: 'nowrap', userSelect: 'none' },
  cell: { width: 12, height: 12, borderRadius: 2 },
  footer: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, color: 'var(--text-secondary)', fontSize: 10 },
  legend: { display: 'inline-flex', alignItems: 'center', gap: 4 },
  swatch: { width: 10, height: 10, borderRadius: 2 },
} satisfies Record<string, CSSProperties>;

export function ActivityHeatmap({
  daily,
  currentStreak,
}: {
  daily: UsageDailyPoint[];
  currentStreak: number;
}) {
  const byDate = useMemo(() => new Map(daily.map((d) => [d.date, d])), [daily]);
  const maxRequests = useMemo(() => Math.max(1, ...daily.map((d) => d.requests)), [daily]);

  const weeks = useMemo<Week[]>(() => {
    if (daily.length === 0) return [];
    const keys = [...byDate.keys()].sort();
    const start = new Date(`${keys[0]}T00:00:00Z`);
    const end = new Date(`${keys[keys.length - 1]}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
    const out: Week[] = [];
    const cursor = new Date(start);
    let lastMonth = -1;
    while (cursor <= end) {
      const cells: (UsageDailyPoint | null)[] = [];
      let month = '';
      for (let dow = 0; dow < 7; dow++) {
        const key = cursor.toISOString().slice(0, 10);
        cells.push(byDate.get(key) || null);
        const currentMonth = cursor.getUTCMonth();
        if (currentMonth !== lastMonth) {
          if (month === '') month = monthName(currentMonth);
          lastMonth = currentMonth;
        }
        cursor.setUTCDate(cursor.getUTCDate() + 1);
      }
      out.push({ month, cells });
    }
    return out;
  }, [daily, byDate]);

  const levelOf = (point: UsageDailyPoint | null): number => {
    if (!point || point.requests === 0) return 0;
    return Math.min(4, Math.ceil((point.requests / maxRequests) * 4));
  };

  const tooltip = (point: UsageDailyPoint | null): string =>
    point
      ? `${point.date}: ${point.requests.toLocaleString()} requests, ${fmtTokens(point.tokens)} tokens`
      : 'No activity';

  if (weeks.length === 0) {
    return <p style={css.empty}>No activity in the selected period</p>;
  }

  return (
    <div style={css.root}>
      <div style={css.scroll}>
        <div style={css.grid}>
          <div style={css.weekdays}>
            {WEEKDAYS.map((weekday, i) => (
              <div key={weekday} style={css.weekday}>{i % 2 === 1 ? weekday : ''}</div>
            ))}
          </div>
          {weeks.map((week, weekIndex) => (
            <div key={weekIndex} style={css.week}>
              <div style={css.month}>{week.month}</div>
              {week.cells.map((cell, dayIndex) => (
                <div
                  key={dayIndex}
                  style={{ ...css.cell, background: LEVEL_COLORS[levelOf(cell)] }}
                  title={tooltip(cell)}
                />
              ))}
            </div>
          ))}
        </div>
      </div>
      <div style={css.footer}>
        <span>{currentStreak > 0 ? `${currentStreak}-day streak` : 'No active streak'}</span>
        <span style={css.legend}>
          Less
          {LEVEL_COLORS.map((color, i) => (
            <span key={i} style={{ ...css.swatch, background: color }} />
          ))}
          More
        </span>
      </div>
    </div>
  );
}
