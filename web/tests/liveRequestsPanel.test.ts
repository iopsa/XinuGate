import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const pageSource = readFileSync(
  new URL('../src/features/dashboard/DashboardPage.tsx', import.meta.url),
  'utf8'
);
const hookSource = readFileSync(
  new URL('../src/features/dashboard/hooks/useDailyUsage.ts', import.meta.url),
  'utf8'
);
const scssSource = readFileSync(
  new URL('../src/features/dashboard/dashboard.module.scss', import.meta.url),
  'utf8'
);

// Structural guards in the style of loginMobileLayout.test.ts: bun's harness
// has no DOM, so the panel's render shape and the hook's visibility handling
// are pinned at the source level. The runtime behaviour itself is verified
// against staging (hidden-tab scenario + scroll), not here.
describe('Live Requests panel: header always renders', () => {
  test('the table and thead render unconditionally, not behind the empty check', () => {
    // The old shape hid the whole table (thead included) behind
    // `recentRequests.length === 0 ? <p emptyNote> : <table>`, so an empty
    // panel showed no column headers at all.
    expect(pageSource).not.toContain(
      `<p className={styles.emptyNote}>{t('dashboard.live_requests_empty')}</p>`
    );
    expect(pageSource).toContain('<table className={styles.liveRequestsTable}>');
    expect(pageSource).toContain('<thead>');
    expect(pageSource).toContain('dashboard.live_requests_col_provider');
    expect(pageSource).toContain('dashboard.live_requests_col_model');
    expect(pageSource).toContain('dashboard.live_requests_col_tokens');
    expect(pageSource).toContain('dashboard.live_requests_col_time');
  });

  test('the empty state is a tbody row spanning all four columns', () => {
    expect(pageSource).toContain('<td colSpan={4} className={styles.liveRequestsEmpty}>');
    expect(pageSource).toContain(`{t('dashboard.live_requests_empty')}`);
  });

  test('the table sits in a scroll container capped near ten rows', () => {
    expect(pageSource).toContain('<div className={styles.liveRequestsScroll}>');
    expect(scssSource).toContain('.liveRequestsScroll {');
    expect(scssSource).toContain('max-height: 384px;');
    expect(scssSource).toContain('overflow-y: auto;');
  });

  test('the column header sticks while the list scrolls', () => {
    expect(scssSource).toContain('position: sticky;');
    expect(scssSource).toContain('top: 0;');
  });
});

describe('Live Requests stream: stays alive while the tab is hidden', () => {
  test('nothing in the hook reads document.hidden or subscribes to tab visibility', () => {
    // Regression guard for the hidden-tab bug: aborting the SSE stream when
    // the tab hid dropped every request that finished in the background, and
    // the panel has no backfill, so those rows were lost forever.
    expect(hookSource).not.toContain('document.hidden');
    expect(hookSource).not.toContain("addEventListener('visibilitychange'");
    expect(hookSource).not.toContain("removeEventListener('visibilitychange'");
  });

  test('the 3s reconnect timer is scheduled unconditionally after a drop', () => {
    expect(hookSource).toContain(
      'reconnectTimer = setTimeout(() => void connect(), STREAM_RECONNECT_MS);'
    );
    expect(hookSource).not.toContain('if (!document.hidden) {');
  });

  test('unmount still aborts the stream and the midnight reset is untouched', () => {
    expect(hookSource).toContain('controller?.abort();');
    expect(hookSource).toContain('wibDateString(prev[0].timestamp) !== dailyDate');
  });
});

describe('Live Requests backfill: replay frames only feed the row list', () => {
  test('the hook handles "replay" frames separately from live events', () => {
    // A replayed row must never touch the aggregates: the snapshot already
    // contains those requests, so replaying them as "event" would
    // double-count totals. The hook normalises the frame to an event for
    // parsing, then only appends it to the row list.
    expect(hookSource).toContain("type === 'replay'");
    expect(hookSource).toContain(
      'setRecentRequests((prev) => appendRecentRequest(prev, replayed));'
    );
  });

  test('the replay branch runs before the aggregate path', () => {
    const replayAt = hookSource.indexOf("type === 'replay'");
    const aggregateAt = hookSource.indexOf('lastSeqRef.current = Math.max');
    expect(replayAt).toBeGreaterThan(-1);
    expect(aggregateAt).toBeGreaterThan(-1);
    expect(replayAt).toBeLessThan(aggregateAt);
  });
});

describe('Live Requests token column: compact with exact numbers on hover', () => {
  test('the cell uses the compact headline format, not full toLocaleString', () => {
    expect(pageSource).toContain('formatHeadline(event.inputTokens)');
    expect(pageSource).toContain('formatHeadline(event.outputTokens)');
    // The old cell rendered the full numbers inline; the new one only
    // keeps them in the title attribute.
    expect(pageSource).not.toContain("{event.inputTokens.toLocaleString()} /{' '}");
  });

  test('the exact numbers stay available as the cell title', () => {
    expect(pageSource).toContain(
      'event.inputTokens.toLocaleString()} / ${event.outputTokens.toLocaleString()}'
    );
  });
});

describe('Live Requests panel: mobile horizontal scroll', () => {
  test('the table gets a floor width under the mobile breakpoint so wide token counts scroll instead of overlapping the Time cell', () => {
    // Regression guard for the mobile overlap: at 360px "13,722 / 64"
    // overflowed its 24% cell and painted over the Time cell (both cells
    // are nowrap with no overflow guard). The 480px floor leaves the
    // widest realistic token pair (~103px at 24%) room; the runtime
    // overlap itself is measured against staging, not here.
    const mediaQuery = scssSource.match(
      /@media \(max-width: 640px\) \{[\s\S]*?\.liveRequestsTable \{[\s\S]*?min-width: 480px;/
    );
    expect(mediaQuery).not.toBeNull();
  });

  test('the scroll wrapper allows horizontal overflow', () => {
    expect(scssSource).toContain('overflow-x: auto;');
  });
});
