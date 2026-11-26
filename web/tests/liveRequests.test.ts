import { describe, expect, test } from 'bun:test';
import {
  MAX_RECENT_REQUESTS,
  appendRecentRequest,
  wibTimeString,
} from '../src/features/dashboard/dailyTraffic';
import { shortModelId } from '../src/features/dashboard/utils';
import { formatCompactNumber } from '../src/utils/format';
import type { UsageStreamEvent } from '../src/services/api/usage';

// 2026-11-25 00:00 WIB (17:00 UTC 2026-11-24).
const DAY_START = 1795539600;

function eventFixture(overrides: Partial<UsageStreamEvent> = {}): UsageStreamEvent {
  return {
    type: 'event',
    seq: 1,
    timestamp: DAY_START + 23 * 3600 + 1800, // 23:30 WIB
    provider: 'nous',
    model: 'tencent/hy4-flash:free',
    family: 'hy4',
    requests: 1,
    failed: 0,
    inputTokens: 31,
    outputTokens: 16,
    cachedTokens: 0,
    totalTokens: 47,
    costUsd: 0,
    ...overrides,
  };
}

describe('wibTimeString', () => {
  test('midnight WIB is 00.00, not midnight UTC', () => {
    expect(wibTimeString(DAY_START)).toBe('00.00');
    expect(wibTimeString(DAY_START - 1)).toBe('23.59');
    expect(wibTimeString(DAY_START + 86399)).toBe('23.59');
    expect(wibTimeString(DAY_START + 86400)).toBe('00.00');
  });

  test('formats hours and minutes without seconds', () => {
    expect(wibTimeString(DAY_START + 3600 + 60 + 5)).toBe('01.01');
    expect(wibTimeString(DAY_START + 12 * 3600 + 34 * 60 + 56)).toBe('12.34');
  });
});

describe('formatCompactNumber (token column)', () => {
  test('renders large token counts compactly so the column stays narrow', () => {
    // The token column is 24% of a half-width panel: "1.250.000 / 980.000"
    // overflows it, so the cell shows the compact form and keeps the exact
    // numbers in the title attribute for hover. (1.250.000 itself is
    // avoided here: its 1.25 tie rounds differently across JS engines —
    // "1.2M" in Chrome, "1.3M" in Bun — so the test uses unambiguous values.)
    expect(formatCompactNumber(137183)).toBe('137K');
    expect(formatCompactNumber(250000)).toBe('250K');
    expect(formatCompactNumber(1240000)).toBe('1.2M');
    expect(formatCompactNumber(1300000)).toBe('1.3M');
  });

  test('small counts stay exact', () => {
    expect(formatCompactNumber(0)).toBe('0');
    expect(formatCompactNumber(31)).toBe('31');
    expect(formatCompactNumber(999)).toBe('999');
  });
});

describe('shortModelId', () => {
  test('strips provider path and :variant suffix', () => {
    expect(shortModelId('nous/tencent/hy4-flash:free')).toBe('hy4-flash');
    expect(shortModelId('tencent/hy4-flash:free')).toBe('hy4-flash');
    expect(shortModelId('gpt-4o')).toBe('gpt-4o');
    expect(shortModelId('model:free')).toBe('model');
    expect(shortModelId('a/b/c:free')).toBe('c');
    expect(shortModelId('  nous/x:free  ')).toBe('x');
    expect(shortModelId('')).toBe('');
  });
});

describe('appendRecentRequest', () => {
  test('prepends newest first, keeping arrival order', () => {
    const first = eventFixture({ seq: 1, timestamp: DAY_START + 3600 });
    const second = eventFixture({ seq: 2, timestamp: DAY_START + 7200 });
    const list = appendRecentRequest(appendRecentRequest([], first), second);

    expect(list).toHaveLength(2);
    expect(list[0].seq).toBe(2);
    expect(list[1].seq).toBe(1);
  });

  test('dedupes by seq (a replayed event is ignored)', () => {
    const list = appendRecentRequest([eventFixture({ seq: 1 })], eventFixture({ seq: 1 }));
    expect(list).toHaveLength(1);
    expect(list[0].seq).toBe(1);

    const other = eventFixture({ seq: 2, model: 'other/model:free' });
    const grown = appendRecentRequest(list, other);
    const replayed = appendRecentRequest(grown, eventFixture({ seq: 1 }));
    expect(replayed).toHaveLength(2);
    expect(replayed[0].seq).toBe(2);
  });

  test('caps the list at MAX_RECENT_REQUESTS, dropping the oldest', () => {
    let list: UsageStreamEvent[] = [];
    for (let seq = 1; seq <= MAX_RECENT_REQUESTS + 5; seq += 1) {
      list = appendRecentRequest(list, eventFixture({ seq, timestamp: DAY_START + seq }));
    }

    expect(MAX_RECENT_REQUESTS).toBe(30);
    expect(list).toHaveLength(30);
    expect(list[0].seq).toBe(MAX_RECENT_REQUESTS + 5);
    expect(list[29].seq).toBe(6);
  });

  test('a new WIB day starts the list over with that event', () => {
    const yesterday = appendRecentRequest(
      [],
      eventFixture({ seq: 1, timestamp: DAY_START - 3600 }),
    );
    expect(yesterday).toHaveLength(1);

    const today = appendRecentRequest(
      yesterday,
      eventFixture({ seq: 2, timestamp: DAY_START + 60 }),
    );
    expect(today).toHaveLength(1);
    expect(today[0].seq).toBe(2);
  });

  test('a stale event from an earlier WIB day never replaces today’s list', () => {
    const today = appendRecentRequest([], eventFixture({ seq: 5, timestamp: DAY_START + 60 }));
    const stale = appendRecentRequest(
      today,
      eventFixture({ seq: 6, timestamp: DAY_START - 60 }),
    );

    expect(stale).toHaveLength(1);
    expect(stale[0].seq).toBe(5);
  });

  test('input list is not mutated', () => {
    const list = [eventFixture({ seq: 1 })];
    const next = appendRecentRequest(list, eventFixture({ seq: 2 }));

    expect(next).toHaveLength(2);
    expect(list).toHaveLength(1);
  });
});
