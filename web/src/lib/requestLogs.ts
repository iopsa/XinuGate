import type { RequestLogGroup, RequestLogRow } from '@/services/api/requestLogs';

export type ConversationTurn = {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
};

export type PayloadSectionId =
  | 'clientRawRequest'
  | 'clientRequest'
  | 'openaiRequest'
  | 'providerRequest'
  | 'providerResponse'
  | 'clientResponse'
  | 'pipelineError';

export interface PayloadSection {
  id: PayloadSectionId;
  /** JSON or raw text to render; null when the section has no content. */
  body: string | null;
  /** Explanatory note shown when the section never appears or is derived. */
  note?: string;
}

export type RequestLogsSortKey = 'timestamp' | 'duration_ms' | 'ttft_ms' | 'tokens' | 'status';
export type SortDirection = 'asc' | 'desc';

/** Merge a newly loaded page of groups into the existing list (Load More).
 * Groups are keyed by correlationId; attempts dedup by row id and stay
 * newest-first. A group that spans pages keeps its latest attempt. */
export function mergeGroups(
  existing: RequestLogGroup[],
  incoming: RequestLogGroup[],
): RequestLogGroup[] {
  const merged = [...existing];
  const indexById = new Map(merged.map((group, index) => [group.correlationId, index]));
  for (const group of incoming) {
    const index = indexById.get(group.correlationId);
    if (index === undefined) {
      indexById.set(group.correlationId, merged.length);
      merged.push({ ...group, attempts: [...group.attempts] });
      continue;
    }
    const target = merged[index];
    const seen = new Set(target.attempts.map((row) => row.id));
    const extra = group.attempts.filter((row) => !seen.has(row.id));
    if (extra.length === 0) continue;
    const attempts = [...target.attempts, ...extra].sort((a, b) => b.timestamp - a.timestamp);
    merged[index] = {
      ...target,
      latest: attempts[0],
      attempts,
      attemptCount: attempts.length,
      groupStatus: deriveGroupStatus(attempts),
    };
  }
  return merged;
}

/** Recompute a group status from newest-first attempts (same rule as the
 * server: running while the latest is pending, failed when the latest
 * failed, healed when the latest succeeded after earlier failures). */
export function deriveGroupStatus(attempts: RequestLogRow[]): RequestLogGroup['groupStatus'] {
  if (attempts.length === 0) return 'success';
  const latest = attempts[0];
  if (latest.detail_state === 'pending') return 'running';
  if (latest.status >= 400 || latest.status === 0) return 'failed';
  for (const attempt of attempts.slice(1)) {
    if (attempt.status >= 400 || attempt.status === 0) return 'healed';
  }
  return 'success';
}

function sortValue(row: RequestLogRow, key: RequestLogsSortKey): number {
  switch (key) {
    case 'timestamp':
      return row.timestamp;
    case 'duration_ms':
      return row.duration_ms;
    case 'ttft_ms':
      return row.ttft_ms;
    case 'tokens':
      return row.tokens_in + row.tokens_out;
    case 'status':
      return row.status;
  }
}

/** Client-side sort of loaded groups by their latest attempt. */
export function sortGroups(
  groups: RequestLogGroup[],
  key: RequestLogsSortKey,
  direction: SortDirection,
): RequestLogGroup[] {
  const factor = direction === 'asc' ? 1 : -1;
  return [...groups].sort(
    (a, b) => (sortValue(a.latest, key) - sortValue(b.latest, key)) * factor,
  );
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function formatTokens(n: number): string {
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('en-US');
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function asArray(value: unknown): unknown[] | null {
  return Array.isArray(value) ? value : null;
}

function messageText(content: unknown): string {
  if (typeof content === 'string') return content;
  const parts = asArray(content);
  if (!parts) return '';
  const texts: string[] = [];
  for (const part of parts) {
    const record = asRecord(part);
    if (!record) continue;
    if (typeof record.text === 'string') {
      texts.push(record.text);
    } else if (record.type === 'image_url') {
      texts.push('[image]');
    } else if (typeof record.type === 'string') {
      texts.push(`[${record.type}]`);
    }
  }
  return texts.join('');
}

function choiceText(choice: unknown): string {
  const record = asRecord(choice);
  if (!record) return '';
  const message = asRecord(record.message);
  if (message) return messageText(message.content);
  const delta = asRecord(record.delta);
  if (delta) return messageText(delta.content);
  return '';
}

/** Concatenate assistant text from SSE `data:` lines. Non-JSON lines and
 * the `[DONE]` terminator are skipped. */
export function parseSseContent(text: string): string {
  let out = '';
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice('data:'.length).trim();
    if (payload === '' || payload === '[DONE]') continue;
    try {
      const parsed: unknown = JSON.parse(payload);
      const choices = asArray(asRecord(parsed)?.choices);
      if (!choices) continue;
      for (const choice of choices) {
        out += choiceText(choice);
      }
    } catch {
      // A truncated or non-JSON data line carries no text.
    }
  }
  return out;
}

function assistantTextFromResponseBody(responseBody: unknown): string {
  if (typeof responseBody === 'string') {
    return responseBody.includes('data:') ? parseSseContent(responseBody) : responseBody;
  }
  const record = asRecord(responseBody);
  if (!record) return '';
  const choices = asArray(record.choices);
  if (choices) {
    return choices.map(choiceText).join('');
  }
  if (typeof record.content === 'string') return record.content;
  return '';
}

/** Build the Conversation tab turns from an artifact: user turns from
 * requestBody.messages plus the assistant text from responseBody (plain
 * JSON choices, a content field, or streamed SSE data lines). */
export function extractConversation(artifact: unknown): ConversationTurn[] {
  const record = asRecord(artifact);
  if (!record) return [];
  const turns: ConversationTurn[] = [];
  const messages = asArray(asRecord(record.requestBody)?.messages);
  if (messages) {
    for (const message of messages) {
      const item = asRecord(message);
      if (!item || typeof item.role !== 'string') continue;
      const role = item.role as ConversationTurn['role'];
      if (role !== 'user' && role !== 'assistant' && role !== 'system' && role !== 'tool') {
        continue;
      }
      const content = messageText(item.content);
      if (content !== '') turns.push({ role, content });
    }
  }
  const assistant = assistantTextFromResponseBody(record.responseBody);
  if (assistant !== '') turns.push({ role: 'assistant', content: assistant });
  return turns;
}

function prettyBody(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value === '' ? null : value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function upstreamBodies(
  artifact: Record<string, unknown>,
  key: 'upstreamRequests' | 'upstreamResponses',
): string | null {
  const attempts = asArray(artifact[key]);
  if (!attempts || attempts.length === 0) return null;
  const parts: string[] = [];
  attempts.forEach((attempt, index) => {
    const item = asRecord(attempt);
    if (!item) return;
    const body = prettyBody(item.body);
    const status = typeof item.status === 'number' ? ` (status ${item.status})` : '';
    parts.push(`=== Attempt ${index + 1}${status} ===\n${body ?? '(empty)'}`);
  });
  return parts.length > 0 ? parts.join('\n\n') : null;
}

/** Build the seven Payloads sections from an artifact. The "Client
 * Request" section never appears for new artifacts — not even in
 * Omniroute — so it is present with that note instead of being omitted,
 * keeping the tab identical in shape to the reference. */
export function buildPayloadSections(artifact: unknown): PayloadSection[] {
  const record = asRecord(artifact) ?? {};
  const requests = upstreamBodies(record, 'upstreamRequests');
  const responses = upstreamBodies(record, 'upstreamResponses');
  const firstRequest = asArray(record.upstreamRequests)?.[0];
  const error = asRecord(record.error);
  const pipelineError =
    typeof record.pipelineError === 'string' && record.pipelineError !== ''
      ? record.pipelineError
      : error && typeof error.summary === 'string' && error.summary !== ''
        ? error.summary
        : null;
  return [
    { id: 'clientRawRequest', body: prettyBody(record.requestBody) },
    {
      id: 'clientRequest',
      body: null,
      note: 'never-appears',
    },
    {
      id: 'openaiRequest',
      body: prettyBody(asRecord(firstRequest)?.body),
      note: 'translated-request',
    },
    { id: 'providerRequest', body: requests },
    { id: 'providerResponse', body: responses },
    { id: 'clientResponse', body: prettyBody(record.responseBody) },
    { id: 'pipelineError', body: pipelineError },
  ];
}
