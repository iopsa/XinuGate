import { apiClient } from './client';
import { useAuthStore } from '@/stores/useAuthStore';
import { computeApiUrlV8 } from '@/utils/connection';

export type RequestLogStatusFilter = 'all' | 'success' | 'error' | 'pending';

export interface RequestLogRow {
  id: string;
  timestamp: number;
  method: string;
  path: string;
  status: number;
  model: string;
  requested_model: string;
  provider: string;
  account: string;
  auth_id: string;
  connection_id: string;
  duration_ms: number;
  tokens_in: number;
  tokens_out: number;
  cache_read: number;
  cache_creation: number;
  reasoning_tokens: number;
  ttft_ms: number;
  queue_wait_ms: number;
  api_key_id: string;
  api_key_name: string;
  correlation_id: string;
  error_summary: string;
  error_type: string;
  detail_state: string;
  artifact_relpath: string;
  artifact_size: number;
  artifact_checksum: string;
  has_request_body: boolean;
  has_response_body: boolean;
  has_pipeline_details: boolean;
  request_summary: string;
  reasoning_effort_requested: string;
  response_model: string;
  usage_provenance: string;
  usage_evidence: string;
  cache_creation_tier_status: string;
  ttft_provenance: string;
}

export type RequestLogGroupStatus = 'healed' | 'failed' | 'running' | 'success';

export interface RequestLogGroup {
  correlationId: string;
  latest: RequestLogRow;
  attempts: RequestLogRow[];
  attemptCount: number;
  groupStatus: RequestLogGroupStatus;
}

export interface RequestLogStats {
  total: number;
  running: number;
  success: number;
  error: number;
  keys: number;
}

export interface RequestLogsListResponse {
  success: boolean;
  logs: RequestLogGroup[];
  nextCursor?: string;
  total: number;
  stats: RequestLogStats;
}

export interface RequestLogAccountFilter {
  id: string;
  name: string;
}

export interface RequestLogFiltersResponse {
  success: boolean;
  providers: string[];
  models: string[];
  accounts: RequestLogAccountFilter[];
  apiKeys: RequestLogAccountFilter[];
}

export interface RequestLogDetailResponse {
  success: boolean;
  log: RequestLogRow;
  attempts: RequestLogRow[];
  artifact: unknown;
  detailState: string;
  groupStatus: RequestLogGroupStatus;
}

export interface RequestLogExportResponse {
  success: boolean;
  range: string;
  count: number;
  truncated: boolean;
  logs: RequestLogRow[];
}

export type RequestLogExportRange = '1h' | '6h' | '12h' | '24h';

export interface FetchRequestLogsParams {
  q?: string;
  status?: RequestLogStatusFilter;
  correlationId?: string;
  provider?: string;
  model?: string;
  account?: string;
  apiKey?: string;
  limit?: number;
  cursor?: string;
}

// v8 endpoints live outside the apiClient baseURL (which already points at
// /v0/management), so build the full v8 URL per call like configFileApi does.
function v8Url(path: string): string {
  const base = computeApiUrlV8(useAuthStore.getState().apiBase);
  return base ? `${base}${path}` : `/v8/management${path}`;
}

const baseUrl = (): string => v8Url('/observability/request-logs');

export const requestLogsApi = {
  fetchLogs: (params: FetchRequestLogsParams = {}): Promise<RequestLogsListResponse> => {
    const query = new URLSearchParams();
    if (params.q) query.set('q', params.q);
    if (params.status && params.status !== 'all') query.set('status', params.status);
    if (params.correlationId) query.set('correlationId', params.correlationId);
    if (params.provider) query.set('provider', params.provider);
    if (params.model) query.set('model', params.model);
    if (params.account) query.set('account', params.account);
    if (params.apiKey) query.set('apiKey', params.apiKey);
    if (params.limit !== undefined) query.set('limit', String(params.limit));
    if (params.cursor) query.set('cursor', params.cursor);
    const suffix = query.toString();
    return apiClient.get<RequestLogsListResponse>(`${baseUrl()}${suffix ? `?${suffix}` : ''}`);
  },

  fetchFilters: (): Promise<RequestLogFiltersResponse> =>
    apiClient.get<RequestLogFiltersResponse>(`${baseUrl()}/filters`),

  fetchDetail: (id: string): Promise<RequestLogDetailResponse> =>
    apiClient.get<RequestLogDetailResponse>(`${baseUrl()}/${encodeURIComponent(id)}`),

  exportLogs: (
    range: RequestLogExportRange = '24h',
    limit = 10000,
  ): Promise<RequestLogExportResponse> =>
    apiClient.get<RequestLogExportResponse>(
      `${baseUrl()}/export?range=${range}&limit=${limit}`,
    ),

  purge: (all = false, olderThanHours?: number): Promise<{ success: boolean; deleted: number }> => {
    const query = new URLSearchParams();
    if (all) query.set('all', 'true');
    else if (olderThanHours !== undefined) query.set('olderThanHours', String(olderThanHours));
    const suffix = query.toString();
    return apiClient.delete<{ success: boolean; deleted: number }>(
      `${baseUrl()}${suffix ? `?${suffix}` : ''}`,
    );
  },
};
