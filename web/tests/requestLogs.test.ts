import { describe, expect, it } from 'bun:test';
import {
  buildPayloadSections,
  deriveGroupStatus,
  extractConversation,
  formatDurationMs,
  formatTokens,
  mergeGroups,
  parseSseContent,
  sortGroups,
} from '../src/lib/requestLogs';
import type { RequestLogGroup, RequestLogRow } from '../src/services/api/requestLogs';

const row = (overrides: Partial<RequestLogRow> = {}): RequestLogRow => ({
  id: 'req-1',
  timestamp: 1780000000000,
  method: 'POST',
  path: '/v1/chat/completions',
  status: 200,
  model: 'hy4-flash',
  requested_model: 'hy4-flash',
  provider: 'nous',
  account: 'auth-1',
  auth_id: 'auth-1',
  connection_id: '',
  duration_ms: 1200,
  tokens_in: 100,
  tokens_out: 50,
  cache_read: 10,
  cache_creation: 5,
  reasoning_tokens: 0,
  ttft_ms: 300,
  queue_wait_ms: 50,
  api_key_id: 'key_0123456789ab',
  api_key_name: 'sk-t…7890',
  correlation_id: 'trace-1',
  error_summary: '',
  error_type: '',
  detail_state: 'ready',
  artifact_relpath: '',
  artifact_size: 0,
  artifact_checksum: '',
  has_request_body: true,
  has_response_body: true,
  has_pipeline_details: false,
  request_summary: 'nous/hy4-flash',
  reasoning_effort_requested: '',
  response_model: 'hy4-flash',
  usage_provenance: 'usage-record',
  usage_evidence: 'breakdown:complete',
  cache_creation_tier_status: 'none',
  ttft_provenance: 'client',
  ...overrides,
});

const group = (overrides: Partial<RequestLogGroup> = {}): RequestLogGroup => ({
  correlationId: 'trace-1',
  latest: row(),
  attempts: [row()],
  attemptCount: 1,
  groupStatus: 'success',
  ...overrides,
});

describe('deriveGroupStatus', () => {
  it('reports healed when the latest succeeded after failures', () => {
    expect(
      deriveGroupStatus([
        row({ status: 200 }),
        row({ id: 'req-0', status: 500, timestamp: 1779999999000 }),
      ]),
    ).toBe('healed');
  });

  it('reports failed when the latest failed', () => {
    expect(deriveGroupStatus([row({ status: 429 }), row({ id: 'req-0', status: 500 })])).toBe(
      'failed',
    );
  });

  it('reports running while the latest is pending', () => {
    expect(deriveGroupStatus([row({ status: 0, detail_state: 'pending' })])).toBe('running');
  });

  it('reports success for clean groups', () => {
    expect(deriveGroupStatus([row({ status: 200 })])).toBe('success');
  });
});

describe('mergeGroups', () => {
  it('merges a group split across pages without duplicating attempts', () => {
    const first = group({
      latest: row({ id: 'req-a2', timestamp: 1780000002000 }),
      attempts: [row({ id: 'req-a2', timestamp: 1780000002000 })],
      attemptCount: 1,
      groupStatus: 'success',
    });
    const second = group({
      latest: row({ id: 'req-a2', timestamp: 1780000002000 }),
      attempts: [
        row({ id: 'req-a2', timestamp: 1780000002000 }),
        row({ id: 'req-a1', status: 500, timestamp: 1780000001000 }),
      ],
      attemptCount: 2,
      groupStatus: 'healed',
    });
    const merged = mergeGroups([first], [second]);
    expect(merged).toHaveLength(1);
    expect(merged[0].attempts.map((attempt) => attempt.id)).toEqual(['req-a2', 'req-a1']);
    expect(merged[0].groupStatus).toBe('healed');
    expect(merged[0].latest.id).toBe('req-a2');
  });

  it('appends new groups after existing ones', () => {
    const merged = mergeGroups([group()], [group({ correlationId: 'trace-2' })]);
    expect(merged.map((entry) => entry.correlationId)).toEqual(['trace-1', 'trace-2']);
  });
});

describe('sortGroups', () => {
  it('sorts by latest duration both ways', () => {
    const slow = group({ latest: row({ duration_ms: 5000 }), attempts: [row({ duration_ms: 5000 })] });
    const fast = group({
      correlationId: 'trace-2',
      latest: row({ id: 'req-2', duration_ms: 100 }),
      attempts: [row({ id: 'req-2', duration_ms: 100 })],
    });
    expect(sortGroups([slow, fast], 'duration_ms', 'asc').map((entry) => entry.correlationId)).toEqual([
      'trace-2',
      'trace-1',
    ]);
    expect(sortGroups([slow, fast], 'duration_ms', 'desc').map((entry) => entry.correlationId)).toEqual([
      'trace-1',
      'trace-2',
    ]);
  });
});

describe('parseSseContent', () => {
  it('concatenates delta content and skips DONE and junk', () => {
    const sse = [
      'event: message',
      'data: {"choices":[{"delta":{"content":"Hel"}}]}',
      '',
      'data: {"choices":[{"delta":{"content":"lo"}}]}',
      'data: not json',
      'data: [DONE]',
      '',
    ].join('\n');
    expect(parseSseContent(sse)).toBe('Hello');
  });
});

describe('extractConversation', () => {
  it('builds turns from messages plus a JSON assistant reply', () => {
    const artifact = {
      requestBody: {
        model: 'hy4-flash',
        messages: [
          { role: 'system', content: 'Be brief.' },
          { role: 'user', content: 'Hi' },
          { role: 'user', content: [{ type: 'text', text: 'Again' }, { type: 'image_url' }] },
        ],
      },
      responseBody: { choices: [{ message: { role: 'assistant', content: 'Hello!' } }] },
    };
    expect(extractConversation(artifact)).toEqual([
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'Hi' },
      { role: 'user', content: 'Again[image]' },
      { role: 'assistant', content: 'Hello!' },
    ]);
  });

  it('reads the assistant text from a streamed SSE response body', () => {
    const artifact = {
      requestBody: { messages: [{ role: 'user', content: 'Hi' }] },
      responseBody:
        'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\ndata: {"choices":[{"delta":{"content":"lo"}}]}\n\ndata: [DONE]\n',
    };
    expect(extractConversation(artifact)).toEqual([
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello' },
    ]);
  });

  it('returns no turns without messages or a reply', () => {
    expect(extractConversation({})).toEqual([]);
    expect(extractConversation(null)).toEqual([]);
  });
});

describe('buildPayloadSections', () => {
  it('returns seven sections with the never-appearing Client Request note', () => {
    const artifact = {
      requestBody: { model: 'hy4-flash' },
      responseBody: { choices: [] },
      upstreamRequests: [{ index: 1, status: 200, body: { model: 'hy4-flash' } }],
      upstreamResponses: [{ index: 1, status: 200, body: { id: 'chatcmpl-1' } }],
      error: { summary: 'rate limit exceeded', type: 'rate_limited', status: 429 },
      pipelineError: 'upstream 429',
    };
    const sections = buildPayloadSections(artifact);
    expect(sections.map((section) => section.id)).toEqual([
      'clientRawRequest',
      'clientRequest',
      'openaiRequest',
      'providerRequest',
      'providerResponse',
      'clientResponse',
      'pipelineError',
    ]);
    const byId = Object.fromEntries(sections.map((section) => [section.id, section]));
    expect(byId.clientRequest.body).toBeNull();
    expect(byId.clientRequest.note).toBe('never-appears');
    expect(byId.openaiRequest.body).toContain('hy4-flash');
    expect(byId.providerRequest.body).toContain('Attempt 1 (status 200)');
    expect(byId.providerResponse.body).toContain('chatcmpl-1');
    expect(byId.pipelineError.body).toBe('upstream 429');
  });

  it('falls back to the error summary for the pipeline section', () => {
    const sections = buildPayloadSections({
      error: { summary: 'boom', type: 'server_error', status: 500 },
    });
    expect(sections.find((section) => section.id === 'pipelineError')?.body).toBe('boom');
  });
});

describe('formatters', () => {
  it('formats durations and token counts', () => {
    expect(formatDurationMs(250)).toBe('250 ms');
    expect(formatDurationMs(1500)).toBe('1.50 s');
    expect(formatDurationMs(-1)).toBe('—');
    expect(formatTokens(1234567)).toBe('1,234,567');
  });
});
