import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { requestLogsApi, type RequestLogDetailResponse } from '@/services/api/requestLogs';
import {
  buildPayloadSections,
  extractConversation,
  formatDurationMs,
  formatTokens,
  type PayloadSection,
} from '@/lib/requestLogs';
import styles from './RequestLogDetailModal.module.scss';

type DetailTab = 'overview' | 'conversation' | 'payloads';

interface RequestLogDetailModalProps {
  id: string | null;
  orderedIds: string[];
  onClose: () => void;
  onNavigate: (id: string) => void;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      document.body.removeChild(area);
      return true;
    } catch {
      return false;
    }
  }
}

function formatTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  return new Date(ms).toLocaleString();
}

function statusClass(status: number): string {
  if (status >= 200 && status < 400) return styles.statusOk;
  if (status === 0) return styles.statusPending;
  return styles.statusError;
}

export function RequestLogDetailModal({
  id,
  orderedIds,
  onClose,
  onNavigate,
}: RequestLogDetailModalProps) {
  const { t } = useTranslation();
  const [detail, setDetail] = useState<RequestLogDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<DetailTab>('overview');
  const [copied, setCopied] = useState('');

  const index = id === null ? -1 : orderedIds.indexOf(id);
  const hasPrev = index > 0;
  const hasNext = index >= 0 && index < orderedIds.length - 1;

  useEffect(() => {
    if (id === null) {
      setDetail(null);
      setError('');
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError('');
    setTab('overview');
    requestLogsApi
      .fetchDetail(id)
      .then((data) => {
        if (!cancelled) setDetail(data);
      })
      .catch(() => {
        if (!cancelled) setError(t('requestLogs.detail_load_failed'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id, t]);

  const turns = useMemo(
    () => (detail ? extractConversation(detail.artifact) : []),
    [detail],
  );
  const sections = useMemo(
    () => (detail ? buildPayloadSections(detail.artifact) : []),
    [detail],
  );

  const handleCopy = useCallback(async (key: string, text: string) => {
    if (await copyText(text)) {
      setCopied(key);
      window.setTimeout(() => setCopied((current) => (current === key ? '' : current)), 1500);
    }
  }, []);

  const handleCopyAll = useCallback(() => {
    const text = sections
      .filter((section) => section.body !== null)
      .map((section) => `=== ${section.id} ===\n${section.body ?? ''}`)
      .join('\n\n');
    void handleCopy('all', text);
  }, [sections, handleCopy]);

  const row = detail?.log;
  const title = row
    ? `${row.model || row.requested_model || t('requestLogs.detail_title')} · ${row.status || '—'}`
    : t('requestLogs.detail_title');

  return (
    <Modal
      open={id !== null}
      title={title}
      onClose={onClose}
      width={960}
      footer={
        <div className={styles.footer}>
          <Button
            variant="ghost"
            size="sm"
            disabled={!hasPrev}
            onClick={() => hasPrev && onNavigate(orderedIds[index - 1])}
          >
            ← {t('requestLogs.prev')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={!hasNext}
            onClick={() => hasNext && onNavigate(orderedIds[index + 1])}
          >
            {t('requestLogs.next')} →
          </Button>
        </div>
      }
    >
      {loading && <p className={styles.muted}>{t('requestLogs.loading')}</p>}
      {error !== '' && <p className={styles.error}>{error}</p>}
      {detail && row && (
        <div className={styles.body}>
          <div className={styles.meta}>
            <span className={`${styles.status} ${statusClass(row.status)}`}>{row.status || '—'}</span>
            <span>{formatTime(row.timestamp)}</span>
            <span>{row.provider}</span>
            <span className={styles.muted}>{row.correlation_id}</span>
          </div>

          <div className={styles.tabs} role="tablist">
            {(['overview', 'conversation', 'payloads'] as DetailTab[]).map((key) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                className={`${styles.tab} ${tab === key ? styles.tabActive : ''}`}
                onClick={() => setTab(key)}
              >
                {t(`requestLogs.tab_${key}`)}
                {key === 'conversation' && turns.length > 0 ? ` (${turns.length})` : ''}
              </button>
            ))}
          </div>

          {tab === 'overview' && (
            <div className={styles.overview}>
              <dl className={styles.grid}>
                <div><dt>{t('requestLogs.started')}</dt><dd>{formatTime(row.timestamp)}</dd></div>
                <div><dt>{t('requestLogs.ended')}</dt><dd>{formatTime(row.timestamp + row.duration_ms)}</dd></div>
                <div><dt>{t('requestLogs.duration')}</dt><dd>{formatDurationMs(row.duration_ms)}</dd></div>
                <div>
                  <dt>{t('requestLogs.ttft')}</dt>
                  <dd>
                    {formatDurationMs(row.ttft_ms)}
                    {row.ttft_provenance ? ` (${row.ttft_provenance})` : ''}
                  </dd>
                </div>
                <div><dt>{t('requestLogs.tokens_in')}</dt><dd>{formatTokens(row.tokens_in)}</dd></div>
                <div><dt>{t('requestLogs.tokens_out')}</dt><dd>{formatTokens(row.tokens_out)}</dd></div>
                <div><dt>{t('requestLogs.cache_read')}</dt><dd>{formatTokens(row.cache_read)}</dd></div>
                <div><dt>{t('requestLogs.cache_creation')}</dt><dd>{formatTokens(row.cache_creation)}</dd></div>
                <div><dt>{t('requestLogs.reasoning')}</dt><dd>{formatTokens(row.reasoning_tokens)}</dd></div>
                <div><dt>{t('requestLogs.queue_wait')}</dt><dd>{formatDurationMs(row.queue_wait_ms)}</dd></div>
                <div><dt>{t('requestLogs.model')}</dt><dd>{row.model || '—'}</dd></div>
                <div><dt>{t('requestLogs.requested')}</dt><dd>{row.requested_model || '—'}</dd></div>
                <div><dt>{t('requestLogs.provider')}</dt><dd>{row.provider || '—'}</dd></div>
                <div><dt>{t('requestLogs.account')}</dt><dd>{row.account || '—'}</dd></div>
                <div><dt>{t('requestLogs.api_key')}</dt><dd>{row.api_key_name || '—'}</dd></div>
                <div><dt>{t('requestLogs.conversation')}</dt><dd>{row.correlation_id}</dd></div>
                <div><dt>{t('requestLogs.detail_state')}</dt><dd>{detail.detailState}</dd></div>
                <div><dt>{t('requestLogs.group_status')}</dt><dd>{detail.groupStatus}</dd></div>
              </dl>

              {row.error_summary !== '' && (
                <div className={styles.errorBox}>
                  <strong>{row.error_type || t('requestLogs.error')}</strong>
                  <pre>{row.error_summary}</pre>
                </div>
              )}

              {detail.attempts.length > 1 && (
                <div className={styles.related}>
                  <h3>{t('requestLogs.related_requests')}</h3>
                  <ul>
                    {detail.attempts.map((attempt, attemptIndex) => (
                      <li key={attempt.id}>
                        <button
                          type="button"
                          className={styles.relatedButton}
                          onClick={() => onNavigate(attempt.id)}
                        >
                          <span className={`${styles.status} ${statusClass(attempt.status)}`}>
                            {attempt.status || '—'}
                          </span>
                          <span>
                            {t('requestLogs.attempt', { n: detail.attempts.length - attemptIndex })}
                          </span>
                          <span className={styles.muted}>{formatTime(attempt.timestamp)}</span>
                          <span className={styles.muted}>{formatDurationMs(attempt.duration_ms)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {tab === 'conversation' && (
            <div className={styles.conversation}>
              {turns.length === 0 ? (
                <EmptyState
                  title={t('requestLogs.conversation_empty')}
                  description={t('requestLogs.conversation_empty_hint')}
                />
              ) : (
                turns.map((turn, turnIndex) => (
                  <div key={turnIndex} className={`${styles.turn} ${styles[`turn_${turn.role}`] ?? ''}`}>
                    <div className={styles.turnRole}>{turn.role}</div>
                    <pre className={styles.turnContent}>{turn.content}</pre>
                  </div>
                ))
              )}
            </div>
          )}

          {tab === 'payloads' && (
            <div className={styles.payloads}>
              <div className={styles.payloadsActions}>
                <Button variant="secondary" size="sm" onClick={handleCopyAll}>
                  {copied === 'all' ? t('requestLogs.copied') : t('requestLogs.copy_all')}
                </Button>
                {detail.detailState !== 'ready' && (
                  <span className={styles.muted}>
                    {t('requestLogs.detail_state_note', { state: detail.detailState })}
                  </span>
                )}
              </div>
              {sections.map((section: PayloadSection) => (
                <section key={section.id} className={styles.section}>
                  <header className={styles.sectionHeader}>
                    <h3>{t(`requestLogs.payload_${section.id}`)}</h3>
                    {section.body !== null && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleCopy(section.id, section.body ?? '')}
                      >
                        {copied === section.id ? t('requestLogs.copied') : t('requestLogs.copy')}
                      </Button>
                    )}
                  </header>
                  {section.note === 'never-appears' && (
                    <p className={styles.muted}>{t('requestLogs.payload_client_request_note')}</p>
                  )}
                  {section.note === 'translated-request' && (
                    <p className={styles.muted}>{t('requestLogs.payload_openai_request_note')}</p>
                  )}
                  {section.body !== null ? (
                    <pre className={styles.payloadBody}>{section.body}</pre>
                  ) : (
                    section.note !== 'never-appears' && (
                      <p className={styles.muted}>{t('requestLogs.payload_empty')}</p>
                    )
                  )}
                </section>
              ))}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
