/** Usage breakdown table ported from xroute's UsageBreakdownTable.svelte. */

import { useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { costIn } from './format';
import { fmt, providerDisplayName, TABLE_OPTIONS, timeAgo } from './types';
import type { StatsData, TableView, UsageItem, ViewMode } from './types';

type SortKey =
  | 'name'
  | 'provider'
  | 'requests'
  | 'cost'
  | 'promptTokens'
  | 'completionTokens'
  | 'cachedTokens'
  | 'lastUsed';

interface ProcessedUsageRow extends UsageItem {
  key: string;
  label: string;
  totalTokens: number;
}

const css = {
  root: { display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 8 },
  controls: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  select: {
    padding: '6px 12px',
    border: '1px solid var(--border-color)',
    borderRadius: 8,
    background: 'var(--bg-primary)',
    color: 'var(--text-primary)',
    fontSize: 14,
    fontWeight: 600,
    cursor: 'pointer',
  },
  toggle: {
    display: 'inline-flex',
    gap: 2,
    padding: 4,
    border: '1px solid var(--border-color)',
    borderRadius: 12,
    background: 'var(--bg-primary)',
  },
  toggleBtn: {
    padding: '4px 12px',
    border: 0,
    borderRadius: 8,
    background: 'transparent',
    color: 'var(--text-secondary)',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
  },
  toggleBtnActive: { background: 'var(--primary-color)', color: '#fff' },
  card: {
    border: '1px solid var(--border-color)',
    borderRadius: 8,
    background: 'var(--bg-primary)',
    overflow: 'hidden',
  },
  empty: { padding: 32, textAlign: 'center', color: 'var(--text-secondary)', fontSize: 14 },
  tableWrap: { width: '100%', overflowX: 'auto' },
  table: { width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 12 },
  thead: { background: 'var(--bg-secondary)', borderBottom: '1px solid var(--border-color)', textTransform: 'uppercase', fontWeight: 600 },
  th: { padding: '12px 16px' },
  sortBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    width: '100%',
    padding: 0,
    border: 0,
    background: 'none',
    fontSize: 10,
    fontWeight: 600,
    letterSpacing: '0.05em',
    textTransform: 'uppercase',
    cursor: 'pointer',
  },
  arrow: { fontSize: 9 },
  tr: { borderBottom: '1px solid var(--border-color)' },
  td: { padding: '12px 16px' },
  nameCell: {
    padding: '12px 16px',
    fontFamily: 'monospace',
    fontWeight: 500,
    color: 'var(--text-primary)',
  },
  nameInner: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 },
  nameText: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  providerInner: { display: 'flex', alignItems: 'center', gap: 6 },
  badge: {
    padding: '2px 8px',
    border: '1px solid var(--border-color)',
    borderRadius: 999,
    background: 'var(--bg-secondary)',
    color: 'var(--text-secondary)',
    fontSize: 11,
  },
  mark: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 16,
    height: 16,
    flex: 'none',
    border: '1px solid var(--border-color)',
    borderRadius: 4,
    background: 'var(--bg-secondary)',
    color: 'var(--primary-color)',
    fontSize: 9,
    fontWeight: 700,
  },
  numCell: {
    padding: '12px 16px',
    textAlign: 'right',
    fontFamily: 'monospace',
    fontWeight: 600,
    color: 'var(--text-primary)',
  },
  numCost: {
    padding: '12px 16px',
    textAlign: 'right',
    fontFamily: 'monospace',
    fontWeight: 700,
    color: 'var(--warning-color)',
  },
  numInput: { padding: '12px 16px', textAlign: 'right', fontFamily: 'monospace', color: 'var(--primary-color)' },
  numOutput: { padding: '12px 16px', textAlign: 'right', fontFamily: 'monospace', color: 'var(--success-color)' },
  numCached: {
    padding: '12px 16px',
    textAlign: 'right',
    fontFamily: 'monospace',
    color: 'var(--info-color, var(--primary-color))',
  },
  mutedCell: {
    padding: '12px 16px',
    textAlign: 'right',
    color: 'var(--text-secondary)',
    whiteSpace: 'nowrap',
    fontSize: 11,
  },
} satisfies Record<string, CSSProperties>;

function ProviderMark({ provider }: { provider: string }) {
  return <span style={css.mark}>{provider.charAt(0).toUpperCase()}</span>;
}

function rowLabel(tableView: TableView, key: string, item: UsageItem): string {
  switch (tableView) {
    case 'account':
      return item.accountName || key;
    case 'apiKey':
      return item.keyName || key;
    case 'endpoint':
      return item.endpoint || key;
    case 'provider':
      return providerDisplayName(key);
    default:
      return item.rawModel || key;
  }
}

export function UsageBreakdownTable({ stats = {} }: { stats?: StatsData }) {
  const [tableView, setTableView] = useState<TableView>('model');
  const [viewMode, setViewMode] = useState<ViewMode>('costs');
  const [sortKey, setSortKey] = useState<SortKey>('requests');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  function toggleSort(key: SortKey) {
    if (sortKey === key) {
      setSortDir(sortDir === 'asc' ? 'desc' : 'asc');
      return;
    }
    setSortKey(key);
    setSortDir(key === 'name' || key === 'provider' ? 'asc' : 'desc');
  }

  const tableData = useMemo<ProcessedUsageRow[]>(() => {
    let sourceMap: Record<string, UsageItem> = {};
    if (tableView === 'model') sourceMap = stats.byModel || {};
    else if (tableView === 'provider') sourceMap = stats.byProvider || {};
    else if (tableView === 'account') sourceMap = stats.byAccount || {};
    else if (tableView === 'apiKey') sourceMap = stats.byApiKey || {};
    else if (tableView === 'endpoint') sourceMap = stats.byEndpoint || {};

    const rows = Object.entries(sourceMap).map(([key, item]) => ({
      key,
      ...item,
      provider: tableView === 'provider' ? item.provider || key : item.provider,
      label: rowLabel(tableView, key, item),
      totalTokens: (item.promptTokens || 0) + (item.completionTokens || 0),
    }));

    const dir = sortDir === 'asc' ? 1 : -1;
    return rows.sort((a, b) => {
      switch (sortKey) {
        case 'name':
          return dir * a.label.localeCompare(b.label);
        case 'provider':
          return dir * (a.provider || '').localeCompare(b.provider || '');
        case 'cost':
          return dir * ((a.cost || 0) - (b.cost || 0));
        case 'promptTokens':
          return dir * ((a.promptTokens || 0) - (b.promptTokens || 0));
        case 'completionTokens':
          return dir * ((a.completionTokens || 0) - (b.completionTokens || 0));
        case 'cachedTokens':
          return dir * ((a.cachedTokens || 0) - (b.cachedTokens || 0));
        case 'lastUsed':
          return dir * (a.lastUsed || '').localeCompare(b.lastUsed || '');
        default:
          return dir * ((a.requests || 0) - (b.requests || 0));
      }
    });
  }, [stats, tableView, sortKey, sortDir]);

  const nameHeader =
    tableView === 'model'
      ? 'Model'
      : tableView === 'provider'
        ? 'Provider'
        : tableView === 'account'
          ? 'Account'
          : tableView === 'apiKey'
            ? 'Key Name'
            : 'Endpoint';

  function arrow(key: SortKey): string {
    if (sortKey !== key) return '↕';
    return sortDir === 'asc' ? '↑' : '↓';
  }

  const sortHeader = (col: SortKey, label: string, align: 'left' | 'right' = 'left') => {
    const ariaSort = sortKey === col ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none';
    return (
      <th key={col} style={css.th} aria-sort={ariaSort}>
        <button
          type="button"
          style={{
            ...css.sortBtn,
            justifyContent: align === 'right' ? 'flex-end' : 'flex-start',
            color: sortKey === col ? 'var(--text-primary)' : 'var(--text-secondary)',
          }}
          onClick={() => toggleSort(col)}
        >
          {label}
          <span style={css.arrow}>{arrow(col)}</span>
        </button>
      </th>
    );
  };

  return (
    <div style={css.root}>
      <div style={css.controls}>
        <select
          style={css.select}
          value={tableView}
          onChange={(event) => setTableView(event.target.value as TableView)}
        >
          {TABLE_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>{opt.label}</option>
          ))}
        </select>
        <div style={css.toggle}>
          <button
            type="button"
            style={{ ...css.toggleBtn, ...(viewMode === 'costs' ? css.toggleBtnActive : {}) }}
            onClick={() => setViewMode('costs')}
          >
            Costs
          </button>
          <button
            type="button"
            style={{ ...css.toggleBtn, ...(viewMode === 'tokens' ? css.toggleBtnActive : {}) }}
            onClick={() => setViewMode('tokens')}
          >
            Tokens
          </button>
        </div>
      </div>

      <div style={css.card}>
        {tableData.length === 0 ? (
          <div style={css.empty}>No usage recorded for this period.</div>
        ) : (
          <div style={css.tableWrap}>
            <table style={css.table}>
              <thead style={css.thead}>
                <tr>
                  {sortHeader('name', nameHeader)}
                  {tableView !== 'provider' && sortHeader('provider', 'Provider')}
                  {sortHeader('requests', 'Requests', 'right')}
                  {viewMode === 'costs' ? (
                    sortHeader('cost', 'Total Cost', 'right')
                  ) : (
                    <>
                      {sortHeader('promptTokens', 'In Tokens', 'right')}
                      {sortHeader('completionTokens', 'Out Tokens', 'right')}
                      {sortHeader('cachedTokens', 'Cached Tokens', 'right')}
                    </>
                  )}
                  {sortHeader('lastUsed', 'Last Used', 'right')}
                </tr>
              </thead>
              <tbody>
                {tableData.map((row) => (
                  <tr key={row.key} style={css.tr}>
                    <td style={css.nameCell}>
                      <div style={css.nameInner}>
                        {row.provider && <ProviderMark provider={row.provider} />}
                        <span style={css.nameText}>{row.label}</span>
                      </div>
                    </td>
                    {tableView !== 'provider' && (
                      <td style={css.td}>
                        <div style={css.providerInner}>
                          {row.provider && <ProviderMark provider={row.provider} />}
                          <span style={css.badge}>{row.provider || 'unknown'}</span>
                        </div>
                      </td>
                    )}
                    <td style={css.numCell}>{fmt(row.requests)}</td>
                    {viewMode === 'costs' ? (
                      <td style={css.numCost}>{costIn(row.cost ?? 0)}</td>
                    ) : (
                      <>
                        <td style={css.numInput}>{fmt(row.promptTokens)}</td>
                        <td style={css.numOutput}>{fmt(row.completionTokens)}</td>
                        <td style={css.numCached}>{fmt(row.cachedTokens)}</td>
                      </>
                    )}
                    <td style={css.mutedCell}>{timeAgo(row.lastUsed)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
