/** Port of xroute's analytics/RequestDetailsTab.svelte (Details section table + payload modal). */
import { useState, type CSSProperties, type ReactNode } from 'react';
import type { DashboardData, RequestDetailItem } from './types';
import {
  cachedTokensFor,
  calculateTPS,
  fmt,
  formatDetailStatus,
  extractDetailError,
  formatDuration,
  providerDisplayName,
  timeAgo,
} from './types';
import { costIn } from './format';
import { isPanelVisible } from './usagePanel';
import { UsageDashboard, XGlyph } from './UsageDashboard';

const text: CSSProperties = { color: 'var(--text-primary)' };
const muted: CSSProperties = { color: 'var(--text-tertiary)' };
const success: CSSProperties = { color: 'var(--success-color)' };
const danger: CSSProperties = { color: 'var(--danger-color)' };
const info: CSSProperties = { color: 'var(--info-color)' };
const cyan: CSSProperties = { color: '#22d3ee' };
const purple: CSSProperties = { color: '#a78bfa' };

const card: CSSProperties = {
  background: 'var(--bg-primary)',
  border: '1px solid var(--border-color)',
  borderRadius: 'var(--radius-md)',
  overflow: 'hidden',
};

const head: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  padding: '12px 20px',
  borderBottom: '1px solid var(--border-color)',
  background: 'var(--bg-tertiary)',
};

const button: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 4,
  padding: '4px 10px',
  border: '1px solid var(--border-color)',
  borderRadius: 'var(--radius-sm)',
  background: 'var(--bg-primary)',
  color: 'var(--text-primary)',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
};

const th: CSSProperties = {
  padding: '12px 16px',
  color: 'var(--text-tertiary)',
  fontSize: 10,
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.05em',
  whiteSpace: 'nowrap',
};

const td: CSSProperties = { padding: '12px 16px', fontSize: 11 };

const tile: CSSProperties = {
  padding: 12,
  borderRadius: 'var(--radius-sm)',
  border: '1px solid var(--border-color)',
  background: 'var(--bg-tertiary)',
};

const tileLabel: CSSProperties = {
  fontSize: 10,
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: '0.05em',
  color: 'var(--text-tertiary)',
};

const chip: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: '2px 8px',
  borderRadius: 'var(--radius-full)',
  fontSize: 12,
  fontWeight: 700,
};

function copyText(value: string): void {
  try {
    void navigator.clipboard?.writeText(value);
  } catch {
    /* clipboard may be unavailable */
  }
}

function formatLocalTimestamp(value: string | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
}

function resolveAccount(item: RequestDetailItem | null | undefined): { name: string; email?: string } {
  if (!item) return { name: 'Default' };
  if (item.account) {
    if (item.account.includes('@')) return { name: item.connName || item.account, email: item.account };
    return { name: item.account, email: item.connEmail };
  }
  if (item.connName) return { name: item.connName, email: item.connEmail };
  if (item.connEmail) return { name: item.connEmail, email: item.connEmail };
  if (item.connectionId) return { name: item.connectionId };
  return { name: 'Default' };
}

function hasPayloadData(item: RequestDetailItem | null): boolean {
  if (!item) return false;
  return Boolean(
    item.tokens || item.latency || item.request || item.response ||
    item.attempts || item.startedAt || item.endedAt || item.error
  );
}

function MetricTile({ label, value, valueStyle, title }: {
  label: string;
  value: ReactNode;
  valueStyle?: CSSProperties;
  title?: string;
}) {
  return (
    <div style={tile}>
      <div style={tileLabel}>{label}</div>
      <div style={{ ...text, ...valueStyle, fontFamily: 'var(--font-mono, monospace)', fontSize: 14, fontWeight: 700, marginTop: 4 }} title={title}>
        {value}
      </div>
    </div>
  );
}

function InfoTile({ label, value, valueStyle, title, span }: {
  label: string;
  value: ReactNode;
  valueStyle?: CSSProperties;
  title?: string;
  span?: boolean;
}) {
  return (
    <div style={{ ...tile, gridColumn: span ? '1 / -1' : undefined }}>
      <div style={tileLabel}>{label}</div>
      <div style={{ ...text, ...valueStyle, fontFamily: 'var(--font-mono, monospace)', fontSize: 12, marginTop: 4 }} title={title}>
        {value}
      </div>
    </div>
  );
}

export function RequestDetailsTab({
  details,
  detailsTotal,
  detailsPage,
  detailsLoading,
  detailsError = '',
  onPageChange,
  onRefresh,
  dashboard = null,
}: {
  details: RequestDetailItem[];
  detailsTotal: number;
  detailsPage: number;
  detailsLoading: boolean;
  detailsError?: string;
  onPageChange: (p: number) => void;
  onRefresh: () => void;
  dashboard?: DashboardData | null;
}) {
  const [selectedDetail, setSelectedDetail] = useState<RequestDetailItem | null>(null);
  const [searchFilter, setSearchFilter] = useState('');

  const displayDetails = details.filter((item) => {
    const q = searchFilter.trim().toLowerCase();
    if (!q) return true;
    const acc = resolveAccount(item).name.toLowerCase();
    return (
      acc.includes(q) ||
      (item.provider || '').toLowerCase().includes(q) ||
      (item.model || '').toLowerCase().includes(q) ||
      (item.id || '').toLowerCase().includes(q)
    );
  });

  const showPayload = isPanelVisible('details.payload');
  const acc = resolveAccount(selectedDetail);

  const openDetail = (item: RequestDetailItem): void => {
    if (!showPayload) return;
    setSelectedDetail(item);
  };

  const closeDetail = (): void => {
    setSelectedDetail(null);
  };

  return (
    <>
      <UsageDashboard dashboard={dashboard} />

      {isPanelVisible('details.requests') && (
        <div style={{ ...card, marginTop: 24 }}>
          <div style={{ ...head, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <div>
              <h2 style={{ ...text, fontSize: 14, fontWeight: 700, margin: 0 }}>Recent Request Details</h2>
              <p style={{ ...muted, fontSize: 12, margin: 0 }}>Total recorded: {detailsTotal.toLocaleString()} requests</p>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div style={{ position: 'relative' }}>
                <span style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', display: 'inline-flex', opacity: 0.6 }}>
                  <XGlyph name="search" size={15} />
                </span>
                <input
                  type="text"
                  placeholder="Filter model, account, provider..."
                  value={searchFilter}
                  onChange={(event) => setSearchFilter(event.target.value)}
                  style={{
                    width: 224,
                    padding: '4px 12px 4px 32px',
                    border: '1px solid var(--border-color)',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--bg-primary)',
                    color: 'var(--text-primary)',
                    fontSize: 12,
                  }}
                />
              </div>
              <button type="button" onClick={onRefresh} disabled={detailsLoading} style={{ ...button, opacity: detailsLoading ? 0.6 : 1 }}>
                <XGlyph name="refresh" size={14} color="var(--text-primary)" />
                Refresh
              </button>
            </div>
          </div>

          {detailsError && (
            <div role="alert" style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '12px 20px', borderBottom: '1px solid var(--danger-color)', background: 'var(--bg-error-light)' }}>
              <span style={danger}><XGlyph name="error" size={18} /></span>
              <div style={{ minWidth: 0, flex: 1 }}>
                <p style={{ ...danger, fontSize: 12, fontWeight: 600, margin: 0 }}>Failed to load request history</p>
                <p style={{ ...muted, fontSize: 11, marginTop: 2, overflowWrap: 'anywhere' }}>{detailsError}</p>
              </div>
            </div>
          )}

          {detailsLoading ? (
            <div style={{ ...muted, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: 48, fontSize: 14 }}>
              <style>{'@keyframes xroute-spin{to{transform:rotate(360deg)}}'}</style>
              <span style={{ width: 16, height: 16, borderRadius: '50%', border: '2px solid var(--border-color)', borderTopColor: 'var(--primary-color)', animation: 'xroute-spin 0.9s linear infinite' }} />
              Loading request history...
            </div>
          ) : displayDetails.length === 0 ? (
            <div style={{ ...muted, padding: 48, textAlign: 'center', fontSize: 14 }}>
              {detailsError
                ? 'Nothing to show: the read failed, so the request history is unknown.'
                : searchFilter
                  ? `No requests match filter "${searchFilter}".`
                  : 'No request details recorded yet.'}
            </div>
          ) : (
            <>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 12 }}>
                  <thead>
                    <tr style={{ background: 'var(--bg-tertiary)', borderBottom: '1px solid var(--border-color)' }}>
                      <th style={{ ...th, width: 8 }} />
                      <th style={th}>Time</th>
                      <th style={th}>Account</th>
                      <th style={th}>Provider</th>
                      <th style={th}>Model</th>
                      <th style={{ ...th, textAlign: 'right' }}>TTFT</th>
                      <th style={{ ...th, textAlign: 'right' }}>Duration</th>
                      <th style={{ ...th, textAlign: 'right' }}>Prompt</th>
                      <th style={{ ...th, textAlign: 'right' }}>Completion</th>
                      <th style={{ ...th, textAlign: 'right' }}>Cached</th>
                      <th style={{ ...th, textAlign: 'right' }}>Cost</th>
                      {showPayload && <th style={{ ...th, textAlign: 'right' }}>Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {displayDetails.map((item, index) => {
                      const itemAccount = resolveAccount(item);
                      const ok = item.status === 'success' || item.status === 'ok';
                      return (
                        <tr
                          key={item.id || `${item.timestamp || ''}-${index}`}
                          onClick={() => openDetail(item)}
                          style={{ borderBottom: '1px solid var(--border-color)', cursor: 'pointer' }}
                        >
                          <td style={td}>
                            <span style={{ display: 'block', width: 8, height: 8, borderRadius: '50%', background: ok ? 'var(--success-color)' : 'var(--danger-color)' }} />
                          </td>
                          <td style={{ ...td, ...muted, whiteSpace: 'nowrap' }}>{timeAgo(item.timestamp)}</td>
                          <td style={td}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: 130, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={itemAccount.email ? `${itemAccount.name} (${itemAccount.email})` : itemAccount.name}>
                              <XGlyph name="person" size={13} />
                              <span style={{ fontWeight: 500 }}>{itemAccount.name}</span>
                            </span>
                          </td>
                          <td style={{ ...td, ...text }}>{providerDisplayName(item.provider || '', undefined)}</td>
                          <td style={{ ...td, ...muted, fontFamily: 'var(--font-mono, monospace)' }}>
                            <span style={{ display: 'block', maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={item.model}>{item.model}</span>
                          </td>
                          <td style={{ ...td, textAlign: 'right' }}>
                            {item.latency?.ttft && item.latency.ttft > 0 ? formatDuration(item.latency.ttft) : '—'}
                          </td>
                          <td style={{ ...td, ...text, textAlign: 'right', fontWeight: 500 }}>{formatDuration(item.latency?.total)}</td>
                          <td style={{ ...td, textAlign: 'right' }}>
                            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
                              <span>{fmt(item.tokens?.prompt_tokens)}</span>
                              {Boolean(item.tokens?.saved_tokens) && (
                                <span title={`Saved ${fmt(item.tokens?.saved_tokens)} tokens`}>
                                  <span style={{ ...success, ...chip, fontSize: 10, padding: '0 6px' }}>
                                    {item.tokens?.saved_percent ? `-${item.tokens.saved_percent}% RTK` : `saved ${fmt(item.tokens?.saved_tokens)}`}
                                  </span>
                                </span>
                              )}
                            </div>
                          </td>
                          <td style={{ ...td, ...success, textAlign: 'right' }}>{fmt(item.tokens?.completion_tokens)}</td>
                          <td style={{ ...td, ...info, textAlign: 'right' }}>{fmt(cachedTokensFor(item))}</td>
                          <td style={{ ...td, ...success, textAlign: 'right', fontFamily: 'var(--font-mono, monospace)' }}>
                            {item.cost ? costIn(item.cost, 4) : '—'}
                          </td>
                          {showPayload && (
                            <td style={{ ...td, textAlign: 'right' }}>
                              <button
                                type="button"
                                onClick={(event) => { event.stopPropagation(); openDetail(item); }}
                                style={{ border: 0, background: 'transparent', color: 'var(--primary-color)', fontSize: 12, fontWeight: 600, textDecoration: 'none', cursor: 'pointer' }}
                              >
                                View
                              </button>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {detailsTotal > 50 && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', borderTop: '1px solid var(--border-color)', background: 'var(--bg-tertiary)', ...muted, fontSize: 12 }}>
                  <div>Showing {details.length} of {detailsTotal.toLocaleString()} requests (Page {detailsPage})</div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button type="button" disabled={detailsPage <= 1} onClick={() => onPageChange(detailsPage - 1)} style={{ ...button, opacity: detailsPage <= 1 ? 0.5 : 1 }}>Previous</button>
                    <button type="button" disabled={detailsPage * 50 >= detailsTotal} onClick={() => onPageChange(detailsPage + 1)} style={{ ...button, opacity: detailsPage * 50 >= detailsTotal ? 0.5 : 1 }}>Next</button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {selectedDetail && showPayload && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 50, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(3px)' }}>
          <div style={{ width: '100%', maxWidth: 1024, maxHeight: '90vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', borderRadius: 16, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', boxShadow: '0 24px 60px rgba(0,0,0,0.4)' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 24px', borderBottom: '1px solid var(--border-color)', background: 'var(--bg-tertiary)' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <span style={{ width: 10, height: 10, borderRadius: '50%', flex: 'none', background: selectedDetail.status === 'success' || selectedDetail.status === 'ok' ? 'var(--success-color)' : 'var(--danger-color)' }} />
                <h3 style={{ ...text, fontSize: 16, fontWeight: 700, margin: 0 }}>{selectedDetail.model}</h3>
                <span style={{ ...chip, ...muted, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', fontWeight: 500 }}>
                  {providerDisplayName(selectedDetail.provider || '', undefined)}
                </span>
                <span style={{ ...chip, ...text, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', fontWeight: 500 }} title={acc.email ? `${acc.name} (${acc.email})` : acc.name}>
                  <XGlyph name="person" size={13} /> {acc.name}
                </span>
                {selectedDetail.combo && (
                  <span style={{ ...chip, ...purple, border: '1px solid rgba(167,139,250,0.3)', background: 'rgba(167,139,250,0.1)', fontFamily: 'var(--font-mono, monospace)', fontSize: 11 }}>
                    <XGlyph name="layers" size={12} /> {selectedDetail.combo}
                  </span>
                )}
              </div>
              <button type="button" onClick={closeDetail} aria-label="Close" style={{ border: 0, background: 'transparent', color: 'var(--text-tertiary)', cursor: 'pointer', padding: 4 }}>
                <XGlyph name="close" size={20} />
              </button>
            </div>

            <div style={{ flex: 1, overflowY: 'auto', padding: 24, fontSize: 12, display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 12 }}>
                <MetricTile
                  label="Duration"
                  value={formatDuration(selectedDetail.latency?.total)}
                  title={selectedDetail.latency?.total ? `${selectedDetail.latency.total}ms` : undefined}
                />
                <MetricTile
                  label="TTFT"
                  value={selectedDetail.latency?.ttft && selectedDetail.latency.ttft > 0 ? formatDuration(selectedDetail.latency.ttft) : '— (non-stream)'}
                  title={selectedDetail.latency?.ttft ? `${selectedDetail.latency.ttft}ms` : undefined}
                />
                <MetricTile label="Speed" value={calculateTPS(selectedDetail) || '—'} valueStyle={{ ...success }} />
                <MetricTile
                  label="Status"
                  value={formatDetailStatus(selectedDetail)}
                  valueStyle={selectedDetail.status === 'success' || selectedDetail.status === 'ok' ? success : danger}
                />
              </div>

              {selectedDetail.status !== 'success' && selectedDetail.status !== 'ok' && extractDetailError(selectedDetail) && (
                <div style={{ padding: 14, borderRadius: 'var(--radius-md)', border: '1px solid var(--danger-color)', background: 'var(--bg-error-light)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ ...danger, display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <XGlyph name="error" size={15} /> Error Details
                    </span>
                    <button type="button" onClick={() => copyText(extractDetailError(selectedDetail))} title="Copy Error Message" style={{ border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', padding: 2 }}>
                      <XGlyph name="copy" size={13} />
                    </button>
                  </div>
                  <div style={{ color: 'var(--danger-color)', fontSize: 12, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap', userSelect: 'all' }}>
                    {extractDetailError(selectedDetail)}
                  </div>
                </div>
              )}

              {selectedDetail.tokens && (() => {
                const promptTokens = selectedDetail.tokens.prompt_tokens ?? 0;
                const cacheRead = cachedTokensFor(selectedDetail);
                const savedTokens = selectedDetail.tokens.saved_tokens ?? 0;
                const fromTokens = savedTokens > 0 ? promptTokens + savedTokens : promptTokens;
                const savedPct = fromTokens > 0 ? Math.round((savedTokens / fromTokens) * 100) : 0;
                const compTokens = selectedDetail.tokens.completion_tokens ?? 0;
                const reasoningTokens = selectedDetail.tokens.reasoning_tokens ?? 0;
                return (
                  <>
                    <div style={{ ...tile, display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={tileLabel}>Input</div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                        <span style={{ ...chip, background: 'rgba(59,130,246,0.2)', color: 'var(--text-primary)' }}>Total In: {fmt(promptTokens)}</span>
                        {cacheRead > 0 && (
                          <span style={{ ...chip, ...cyan, background: 'rgba(6,182,212,0.2)' }}>
                            Cache Read: {fmt(cacheRead)}
                            {promptTokens > 0 && <span style={{ opacity: 0.85, fontSize: 11 }}> ({Math.min(100, Math.round((cacheRead / promptTokens) * 100))}%)</span>}
                          </span>
                        )}
                        <span style={{ ...chip, ...muted, background: 'var(--bg-tertiary)', fontWeight: 400 }}>
                          Cache Write: {selectedDetail.tokens.cache_creation_input_tokens ? fmt(selectedDetail.tokens.cache_creation_input_tokens) : 'N/A'}
                        </span>
                        {savedTokens > 0 && (
                          <span style={{ ...chip, ...purple, background: 'rgba(167,139,250,0.2)' }}>
                            Compressed: {fmt(fromTokens)} → {fmt(promptTokens)} ({savedPct}% saved)
                          </span>
                        )}
                      </div>
                    </div>
                    <div style={{ ...tile, display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={tileLabel}>Output</div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                        <span style={{ ...chip, ...success, background: 'rgba(16,185,129,0.2)' }}>Total Out: {fmt(compTokens)}</span>
                        {reasoningTokens > 0 && (
                          <span style={{ ...chip, background: 'rgba(245,158,11,0.2)', color: 'var(--warning-color)' }}>Reasoning: {fmt(reasoningTokens)}</span>
                        )}
                      </div>
                    </div>
                  </>
                );
              })()}

              {selectedDetail.attempts && selectedDetail.attempts.length > 1 && (
                <div style={{ ...tile, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={tileLabel}>Account Failover Trail ({selectedDetail.attempts.length} attempts)</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                    {selectedDetail.attempts.map((attempt, index) => (
                      <span key={`${attempt.connectionId || attempt.account || 'attempt'}-${index}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        {index > 0 && <XGlyph name="arrow" size={16} />}
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '6px 10px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-color)', background: 'var(--bg-primary)' }}>
                          <span style={{ ...chip, fontSize: 10, ...(attempt.statusCode === 200 ? success : danger) }}>
                            {attempt.statusCode ?? '—'}
                          </span>
                          <span style={{ fontWeight: 500 }}>{attempt.account || attempt.connectionId}</span>
                          {attempt.latencyMs != null && <span style={muted}>({attempt.latencyMs}ms)</span>}
                          {attempt.error && <span style={{ ...muted, maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{attempt.error}</span>}
                        </span>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
                <InfoTile label="Started At" value={formatLocalTimestamp(selectedDetail.startedAt || selectedDetail.timestamp)} />
                <InfoTile label="Ended At" value={formatLocalTimestamp(selectedDetail.endedAt)} />
                <InfoTile label="Requested Model" value={selectedDetail.requestedModel || selectedDetail.model} />
                <InfoTile label="Req Protocol" value={selectedDetail.protocol || 'OpenAI-Chat'} />
                <InfoTile
                  label="Cache Source"
                  value={selectedDetail.cacheSource || (cachedTokensFor(selectedDetail) > 0 ? 'Upstream (Provider)' : 'None')}
                  valueStyle={cyan}
                />
                <InfoTile label="Account" value={acc.name} />
                <InfoTile label="API Key" value={selectedDetail.apiKey || 'Default'} />
                <InfoTile label="Combo" value={selectedDetail.combo || 'Direct (None)'} valueStyle={purple} />
                <InfoTile label="Est. Cost" value={costIn(selectedDetail.cost ?? 0, 4)} valueStyle={success} />
                {selectedDetail.id && (
                  <InfoTile
                    label="Request ID"
                    value={
                      <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span style={{ overflowWrap: 'anywhere', userSelect: 'all' }}>{selectedDetail.id}</span>
                        <button type="button" onClick={() => copyText(selectedDetail.id || '')} title="Copy Request ID" style={{ border: 0, background: 'transparent', color: 'var(--text-quaternary)', cursor: 'pointer', padding: 2, flex: 'none' }}>
                          <XGlyph name="copy" size={14} />
                        </button>
                      </span>
                    }
                    span
                  />
                )}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 8, borderTop: '1px solid var(--border-color)' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', ...muted, fontSize: 12 }}>
                  <span style={{ ...text, fontSize: 10, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Payload</span>
                  <button type="button" onClick={() => copyText(JSON.stringify(selectedDetail, null, 2))} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, border: 0, background: 'transparent', color: 'var(--text-tertiary)', cursor: 'pointer', fontSize: 12 }}>
                    <XGlyph name="copy" size={13} /> copy json
                  </button>
                </div>
                {hasPayloadData(selectedDetail) ? (
                  <pre style={{ ...text, fontFamily: 'var(--font-mono, monospace)', fontSize: 11, padding: 12, borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-color)', background: 'var(--bg-tertiary)', maxHeight: 240, overflow: 'auto', whiteSpace: 'pre-wrap' }}>
                    {JSON.stringify(selectedDetail, null, 2)}
                  </pre>
                ) : (
                  <div role="alert" style={{ ...muted, padding: 16, borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-color)', background: 'var(--bg-tertiary)', fontSize: 12 }}>
                    The full payload could not be loaded.
                  </div>
                )}
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '12px 24px', borderTop: '1px solid var(--border-color)', background: 'var(--bg-tertiary)' }}>
              <button type="button" onClick={closeDetail} style={button}>Close</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
