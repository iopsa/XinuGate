/** Types and helpers mirrored from xroute's analytics page. */

export type Period = string;

export const PERIODS: { value: string; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: '24h', label: 'Last 24 hours' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: '60d', label: 'Last 60 days' },
  { value: 'all', label: 'All time' },
];

export const TABLE_OPTIONS = [
  { value: 'model', label: 'Usage by Model' },
  { value: 'provider', label: 'Usage by Provider' },
  { value: 'account', label: 'Usage by Account' },
  { value: 'apiKey', label: 'Usage by API Key' },
  { value: 'endpoint', label: 'Usage by Endpoint' },
] as const;

export type TableView = (typeof TABLE_OPTIONS)[number]['value'];
export type ViewMode = 'costs' | 'tokens';

export function periodLabel(value: string): string {
  const preset = PERIODS.find((item) => item.value === value);
  if (preset) return preset.label;
  return value;
}

export function normalizeCustomPeriod(raw: string): string | null {
  const match = /^(\d{1,5})([dh])$/.exec(raw.trim().toLowerCase());
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return `${amount}${match[2]}`;
}

export interface UsageItem {
  requests: number;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  cost: number;
  lastUsed?: string;
  rawModel?: string;
  accountName?: string;
  keyName?: string;
  endpoint?: string;
  provider?: string;
  key?: string;
}

export interface ActiveRequestItem {
  model: string;
  provider: string;
  account?: string;
  count?: number;
  requestedModel?: string;
  comboName?: string;
}

export interface RecentRequestItem {
  timestamp: string;
  model: string;
  provider: string;
  promptTokens: number;
  completionTokens: number;
  cachedTokens?: number;
  latencyMs?: number;
  status?: string;
  tokens?: unknown;
  comboName?: string;
}

export interface StatsData {
  totalRequests?: number;
  totalPromptTokens?: number;
  totalCompletionTokens?: number;
  totalCachedTokens?: number;
  totalCost?: number;
  byProvider?: Record<string, UsageItem>;
  byModel?: Record<string, UsageItem>;
  byAccount?: Record<string, UsageItem>;
  byApiKey?: Record<string, UsageItem>;
  byEndpoint?: Record<string, UsageItem>;
  activeRequests?: ActiveRequestItem[];
  recentRequests?: RecentRequestItem[];
  errorProvider?: string;
  pending?: number;
}

export interface ChartBucket {
  label: string;
  tokens: number;
  cost: number;
  byModel: Record<string, number>;
}

export interface UsageDailyPoint {
  date: string;
  requests: number;
  tokens: number;
  cost: number;
}

export interface NodeHealth {
  name?: string;
  model?: string;
  provider: string;
  requests: number;
  errors?: number;
  successRate?: number;
  avgLatencyMs?: number;
  avgTtftMs?: number;
  avgSpeed?: number;
  hasPerfData?: boolean;
  score?: number | null;
  promptTokens?: number;
  completionTokens?: number;
  cost?: number;
  lastUsed?: string;
}

export interface DashboardData {
  lifetime: {
    totalRequests: number;
    totalTokens: number;
    peakTokens: number;
    peakDate: string;
    currentStreak: number;
    longestStreak: number;
    topModel: { model: string; provider?: string; tokens: number } | null;
    cacheHitRate: number | null;
  };
  daily: UsageDailyPoint[];
  nodes: NodeHealth[];
  models: NodeHealth[];
}

export interface FallbackAttempt {
  connectionId?: string;
  account?: string;
  provider?: string;
  model?: string;
  statusCode?: number;
  error?: string;
  latencyMs?: number;
}

export interface RequestDetailItem {
  id?: string;
  status?: string;
  timestamp?: string;
  startedAt?: string;
  endedAt?: string;
  provider?: string;
  model?: string;
  requestedModel?: string;
  connectionId?: string;
  connName?: string;
  connEmail?: string;
  account?: string;
  apiKey?: string;
  combo?: string;
  protocol?: string;
  cacheSource?: string;
  cost?: number;
  error?: unknown;
  attempts?: FallbackAttempt[];
  latency?: { total?: number; ttft?: number };
  tokens?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    cached_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
    reasoning_tokens?: number;
    original_input_tokens?: number;
    compressed_input_tokens?: number;
    saved_tokens?: number;
    saved_percent?: number;
  };
  request?: { messages?: unknown[] };
  response?: { content?: unknown; error?: unknown; status?: string };
}

export function providerDisplayName(id: string, nodes?: { id: string; name?: string }[]): string {
  const node = nodes?.find(
    (item) => item.id === id || item.id.toLowerCase() === id.trim().toLowerCase()
  );
  return node?.name || id;
}

export const fmt = (value: number | undefined | null): string =>
  (typeof value === 'number' && Number.isFinite(value) ? value : 0).toLocaleString();

export function cachedTokensFor(item: RequestDetailItem): number {
  const tokens = item.tokens;
  if (!tokens) return 0;
  return (
    tokens.cache_read_input_tokens ??
    tokens.cached_tokens ??
    0
  );
}

export function timeAgo(timestamp: string | undefined): string {
  if (!timestamp) return '—';
  const then = Date.parse(timestamp);
  if (Number.isNaN(then)) return '—';
  const seconds = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function formatDuration(ms: number | undefined): string {
  if (!ms || ms <= 0) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

export function calculateTPS(item: RequestDetailItem): number {
  const tokens = item.tokens?.completion_tokens ?? 0;
  const ms = item.latency?.total ?? 0;
  return ms > 0 ? Math.round(tokens / (ms / 1000)) : 0;
}

const STATUS_REASONS: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  402: 'Payment Required',
  403: 'Forbidden',
  404: 'Not Found',
  408: 'Request Timeout',
  409: 'Conflict',
  422: 'Unprocessable Entity',
  429: 'Too Many Requests',
  499: 'Client Closed',
  500: 'Internal Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
};

export function formatDetailStatus(item: RequestDetailItem): string {
  const raw = (item.status || '').trim();
  const code = Number(raw);
  if (Number.isFinite(code) && STATUS_REASONS[code]) return `${code} ${STATUS_REASONS[code]}`;
  if (!raw) return 'Error';
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

export function extractDetailError(item: RequestDetailItem): string {
  const error = item.error ?? item.response?.error;
  if (!error) return '';
  if (typeof error === 'string') return error;
  if (typeof error === 'object') {
    const record = error as Record<string, unknown>;
    return String(record.message ?? record.error ?? JSON.stringify(error));
  }
  return String(error);
}
