import { TRAFFIC_BUCKET_MINUTES } from './types';


const PROVIDER_LABELS: Record<string, string> = {
  gemini: 'Gemini',
  'gemini-interactions': 'Interactions API',
  aistudio: 'AI Studio',
  codex: 'Codex',
  claude: 'Claude',
  devin: 'Devin',
  meta: 'Muse (Meta)',
  xai: 'xAI',
  vertex: 'Vertex AI',
  openai: 'OpenAI Compatible',
  'openai-compatibility': 'OpenAI Compatible',
  qwen: 'Qwen',
  kimi: 'Kimi',
  iflow: 'iFlow',
  antigravity: 'Antigravity',
};


const OPENAI_COMPAT_PREFIX = 'openai-compatible-';

const OPENAI_COMPAT_LABELS: Record<string, string> = {
  opencodefree: 'OpenCode (free)',
  'opencode-free': 'OpenCode (free)',
  'geminiapi-paid': 'GeminiAPI-PAID',
  'geminiapi-freetier': 'GeminiAPI-FreeTier',
  nvidia: 'NVIDIA',
  nous: 'Nous',
  atria: 'Atria',
};


export function providerLabel(id: string, unknownLabel: string): string {
  if (id === 'unknown' || !id) return unknownLabel;
  if (PROVIDER_LABELS[id]) return PROVIDER_LABELS[id];
  const lower = id.toLowerCase();
  if (lower.startsWith(OPENAI_COMPAT_PREFIX)) {
    const suffix = id.slice(OPENAI_COMPAT_PREFIX.length);
    const suffixLower = suffix.toLowerCase();
    if (OPENAI_COMPAT_LABELS[suffixLower]) {
      return OPENAI_COMPAT_LABELS[suffixLower];
    }
    if (suffix) {
      return suffix.charAt(0).toUpperCase() + suffix.slice(1);
    }
  }
  return id.charAt(0).toUpperCase() + id.slice(1);
}

export interface WindowParts {
  hours: number;
  minutes: number;
}


export function splitWindowMinutes(totalMinutes: number): WindowParts {
  const safe = Math.max(0, Math.round(totalMinutes));
  return { hours: Math.floor(safe / 60), minutes: safe % 60 };
}


export function bucketsToMinutes(bucketCount: number): number {
  return bucketCount * TRAFFIC_BUCKET_MINUTES;
}

export type MeterTone = 'good' | 'warning' | 'critical' | 'idle';


export function toneForSuccessRate(rate: number | null): MeterTone {
  if (rate === null) return 'idle';
  if (rate >= 95) return 'good';
  if (rate >= 80) return 'warning';
  return 'critical';
}


const STEP_LADDER = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10] as const;


export function niceCeil(value: number): number {
  if (value <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const normalized = value / magnitude;
  const step = STEP_LADDER.find((candidate) => normalized <= candidate) ?? 10;
  return step * magnitude;
}


export function axisMax(peak: number, intervals: number): number {
  if (peak <= 0 || intervals <= 0) return Math.max(1, intervals);
  const step = Math.max(1, Math.ceil(niceCeil(peak / intervals)));
  return step * intervals;
}

// Short model id for the Live Requests table: strip the provider path
// (after the last "/") and a trailing ":variant" suffix, e.g.
// "nous/tencent/hy4-flash:free" -> "hy4-flash". The full id stays in the
// row's tooltip.
export function shortModelId(model: string): string {
  let short = model.trim();
  const slash = short.lastIndexOf('/');
  if (slash >= 0) short = short.slice(slash + 1);
  const colon = short.indexOf(':');
  if (colon >= 0) short = short.slice(0, colon);
  return short.trim();
}
