import { describe, expect, it } from 'bun:test';
import { logsTabSearch, resolveLogsTab } from '../src/lib/logsTabs';

describe('resolveLogsTab', () => {
  it('defaults to console for missing, empty or unknown values', () => {
    expect(resolveLogsTab(null)).toBe('console');
    expect(resolveLogsTab('')).toBe('console');
    expect(resolveLogsTab('console')).toBe('console');
    expect(resolveLogsTab('bogus')).toBe('console');
  });

  it('selects requests only for the exact value', () => {
    expect(resolveLogsTab('requests')).toBe('requests');
  });
});

describe('logsTabSearch', () => {
  it('always carries the tab param', () => {
    expect(logsTabSearch('console')).toBe('tab=console');
    expect(logsTabSearch('requests')).toBe('tab=requests');
  });

  it('preserves an open detail id', () => {
    expect(logsTabSearch('requests', 'abc-123')).toBe('tab=requests&id=abc-123');
    expect(logsTabSearch('console', null)).toBe('tab=console');
  });
});
