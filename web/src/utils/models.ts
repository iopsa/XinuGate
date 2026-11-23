

import { isRecord } from './helpers';

export interface ModelInfo {
  name: string;
  alias?: string;
  description?: string;
  isFree?: boolean;
}

const MODEL_DISPLAY_WORDS: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  gpt: 'GPT',
  gemini: 'Gemini',
  grok: 'Grok',
  qwen: 'Qwen',
  kimi: 'Kimi',
  glm: 'GLM',
  deepseek: 'DeepSeek',
  minimax: 'MiniMax',
  longcat: 'Longcat',
  beam: 'Beam',
  solar: 'Solar',
  muse: 'Muse',
  devin: 'Devin',
  llama: 'Llama',
  mistral: 'Mistral',
  gemma: 'Gemma',
  phi: 'Phi',
  falcon: 'Falcon',
  ernie: 'ERNIE',
  hunyuan: 'Hunyuan',
  spark: 'Spark',
  seed: 'Seed',
  tao: 'Tao',
  opus: 'Opus',
  sonnet: 'Sonnet',
  haiku: 'Haiku',
  fable: 'Fable',
  astra: 'Astra',
  swe: 'SWE',
  stepfun: 'StepFun',
  moonshot: 'Moonshot',
  opencode: 'OpenCode',
  opencodezen: 'OpenCode Zen',
  step: 'Step',
  dbrx: 'DBRX',
  command: 'Command',
  nemotron: 'Nemotron',
  codestral: 'Codestral',
  mixtral: 'Mixtral',
  pixtral: 'Pixtral',
};

const MODEL_NOISE_WORDS = new Set([
  'free',
  'latest',
  'preview',
  'experimental',
  'exp',
  'nightly',
  'stable',
  'release',
  'rc',
  'test',
  'tmp',
  'temp',
  'dedup',
  'copy',
  'demo',
  'internal',
]);

const familyVersionPattern =
  /^(qwen|kimi|glm|grok|llama|minimax|ernie|gemma|phi|mistral|falcon|longcat|beam|solar|seed|tao|stepfun|step|spark|dbrx|command|aya|nemotron)(\d+(?:\.\d+)*)$/;
const oSeriesPattern = /^o(\d+(?:\.\d+)*)$/;
const versionPrefixPattern = /^v(\d+(?:\.\d+)*)$/;
const sizeTokenPattern = /^\d+[bBmM]$/;
const hexHashPattern = /^[0-9a-f]{4,}$/;

/** Strips the vendor prefix, returning the part after the last slash. */
export const modelRoot = (raw: string | undefined | null): string => {
  const trimmed = String(raw ?? '').trim();
  const idx = trimmed.lastIndexOf('/');
  return idx >= 0 && idx + 1 < trimmed.length ? trimmed.slice(idx + 1).trim() : trimmed;
};

/**
 * Derives a human-readable display name from a raw model identifier.
 *
 * Mirrors the gateway's `internal/modelname` normalizer so the management UI
 * shows the same labels as the API responses. Explicit aliases are applied by
 * the caller (see `resolveModelDisplayName`).
 */
export function modelDisplayName(raw: string | undefined | null): string {
  const root = modelRoot(raw);
  if (!root) return String(raw ?? '').trim();

  const lower = root.toLowerCase();
  const legacy =
    legacyModelLabel(lower);
  if (legacy) return legacy;

  const words = splitModelWords(root);
  if (words.length === 0) return root;
  return renderModelWords(words);
}

/**
 * Like `modelDisplayName`, but keeps the first path segment as a vendor prefix.
 * Intermediate routing segments are dropped.
 *
 * Example: `nous/stepfun/step-3.7-flash:free` -> `nous/Step 3.7 Flash`.
 */
export function modelDisplayNameWithVendor(raw: string | undefined | null): string {
  const trimmed = String(raw ?? '').trim();
  const slash = trimmed.indexOf('/');
  if (slash <= 0 || slash >= trimmed.length - 1) {
    return modelDisplayName(trimmed);
  }
  return `${trimmed.slice(0, slash)}/${modelDisplayName(trimmed.slice(slash + 1))}`;
}

/**
 * Resolves the label shown in the UI: an explicit alias wins when it carries
 * information, otherwise the automatic label derived from the id is used.
 */
export function resolveModelDisplayName(
  id: string | undefined | null,
  current?: string | null
): string {
  const trimmedId = String(id ?? '').trim();
  const root = modelRoot(trimmedId);
  const currentLabel = String(current ?? '').trim();
  if (
    currentLabel &&
    currentLabel.toLowerCase() !== trimmedId.toLowerCase() &&
    currentLabel.toLowerCase() !== root.toLowerCase()
  ) {
    return withThinkingLevelSuffix(root, currentLabel);
  }
  return modelDisplayName(trimmedId);
}

function legacyModelLabel(lower: string): string | null {
  if (lower.startsWith('gemini-3.7-flash-high')) return 'Gemini 3.7 Flash (High)';
  if (lower.startsWith('gemini-3.7-flash-medium')) return 'Gemini 3.7 Flash (Medium)';
  if (lower.startsWith('gemini-3.7-flash-low')) return 'Gemini 3.7 Flash (Low)';
  if (lower.startsWith('gemini-3.5-flash-lite')) return 'Gemini 3.5 Flash Lite';
  if (lower.startsWith('gemini-3.5-flash')) return 'Gemini 3.5 Flash';
  if (lower.startsWith('gemini-3-flash')) return 'Gemini 3 Flash';
  if (lower.startsWith('gemini-2.5-pro')) return 'Gemini 2.5 Pro';
  if (lower.startsWith('gemini-2.5-flash')) return 'Gemini 2.5 Flash';
  if (lower.startsWith('claude-opus-4-8')) return 'Claude Opus 4.8';
  if (lower.startsWith('claude-sonnet-4-6-thinking')) return 'Claude Sonnet 4.6 (Thinking)';
  if (lower.startsWith('claude-sonnet-4-6')) return 'Claude Sonnet 4.6';
  if (lower.startsWith('gpt-4o-mini')) return 'GPT-4o Mini';
  if (lower.startsWith('gpt-4o')) return 'GPT-4o';
  if (lower.startsWith('o3-mini')) return 'o3-mini';
  if (lower.startsWith('o1-mini')) return 'o1-mini';
  if (lower.startsWith('o1')) return 'o1';
  if (lower === 'kimi-k3') return 'Kimi K3';
  return null;
}

function withThinkingLevelSuffix(root: string, current: string): string {
  const lower = root.trim().toLowerCase();
  if (lower.endsWith('-high') && !current.includes('High')) return `${current} (High)`;
  if (lower.endsWith('-medium') && !current.includes('Medium')) return `${current} (Medium)`;
  if (lower.endsWith('-low') && !current.includes('Low')) return `${current} (Low)`;
  return current;
}

function splitModelWords(raw: string): string[] {
  let value = raw;
  const lower = value.toLowerCase();
  for (const marker of [':free', '-free', '_free', '.free', '/free']) {
    if (lower.endsWith(marker)) {
      value = value.slice(0, value.length - marker.length);
      break;
    }
  }

  const runes = Array.from(value);
  let buffer = '';
  const words: string[] = [];
  const emit = () => {
    const word = buffer.trim();
    if (word) words.push(word);
    buffer = '';
  };

  runes.forEach((rune, index) => {
    const prev = index > 0 ? runes[index - 1] : '';
    if (['-', '_', ' ', '\t', '+', '@', ':', '/'].includes(rune)) {
      emit();
    } else if (rune === '.') {
      if (isDigit(prev) && isDigit(runes[index + 1] ?? '')) {
        buffer += rune;
      } else {
        emit();
      }
    } else if (rune >= 'A' && rune <= 'Z') {
      if (index > 0 && ((prev >= 'a' && prev <= 'z') || isDigit(prev))) {
        emit();
      }
      buffer += rune;
    } else {
      buffer += rune;
    }
  });
  emit();

  return words.map((word) => word.toLowerCase()).filter((word) => !isNoiseModelWord(word));
}

function isNoiseModelWord(word: string): boolean {
  if (!word) return true;
  if (MODEL_NOISE_WORDS.has(word)) return true;
  if (sizeTokenPattern.test(word)) return true;
  if (hexHashPattern.test(word) && /\d/.test(word)) return true;
  if (/^\d+$/.test(word) && word.length >= 4) return true;
  return false;
}

function renderModelWords(words: string[]): string {
  const out: string[] = [];
  for (const word of words) {
    const family = familyVersionPattern.exec(word);
    if (family) {
      out.push(MODEL_DISPLAY_WORDS[family[1]], family[2]);
      continue;
    }
    const oSeries = oSeriesPattern.exec(word);
    if (oSeries) {
      out.push(`o${oSeries[1]}`);
      continue;
    }
    const version = versionPrefixPattern.exec(word);
    if (version) {
      out.push(version[1]);
      continue;
    }
    out.push(MODEL_DISPLAY_WORDS[word] ?? titleModelWord(word));
  }
  return out.join(' ');
}

function titleModelWord(word: string): string {
  if (!word) return '';
  const first = word.charAt(0);
  return first >= 'a' && first <= 'z'
    ? first.toUpperCase() + word.slice(1)
    : word;
}

function isDigit(value: string): boolean {
  return value >= '0' && value <= '9';
}

const MODEL_CATEGORIES = [
  { id: 'devin', label: 'Devin', patterns: [] },
  { id: 'meta', label: 'Muse', patterns: [/\bmuse(?:[-/\s]|$)/i] },
  { id: 'gpt', label: 'GPT', patterns: [/gpt/i, /\bo\d\b/i, /\bo\d+\.?/i, /\bchatgpt/i] },
  { id: 'claude', label: 'Claude', patterns: [/claude/i] },
  { id: 'gemini', label: 'Gemini', patterns: [/gemini/i, /\bgai\b/i] },
  { id: 'kimi', label: 'Kimi', patterns: [/kimi/i] },
  { id: 'qwen', label: 'Qwen', patterns: [/qwen/i] },
  { id: 'glm', label: 'GLM', patterns: [/glm/i, /chatglm/i] },
  { id: 'grok', label: 'Grok', patterns: [/grok/i] },
  { id: 'deepseek', label: 'DeepSeek', patterns: [/deepseek/i] },
  { id: 'minimax', label: 'MiniMax', patterns: [/minimax/i, /abab/i] },
];

const matchCategory = (text: string) => {
  for (const category of MODEL_CATEGORIES) {
    if (category.patterns.some((pattern) => pattern.test(text))) {
      return category.id;
    }
  }
  return null;
};

const isZeroPrice = (value: unknown): boolean => {
  const normalized = String(value ?? '').trim();
  if (normalized === '' || normalized.toLowerCase() === 'null' || normalized.toLowerCase() === 'undefined') {
    return false;
  }
  const num = Number(normalized);
  return !isNaN(num) && num === 0;
};

/**
 * Universal free-model fallback for provider ids whose endpoint does not
 * expose pricing. Covers suffixes like `-free`, `:free`, `_free`, `.free`,
 * `/free` and exact word `free`.
 */
export const isFreeModelId = (name: string | undefined | null): boolean => {
  const trimmed = String(name ?? '').trim();
  if (!trimmed) return false;
  return /(?:[-/:_\\s.]free)$/i.test(trimmed) || /\bfree\b/i.test(trimmed);
};

const isFreeByPricing = (entry: Record<string, unknown>): boolean | undefined => {
  const pricing = entry.pricing;
  if (isRecord(pricing)) {
    const prompt = pricing.prompt ?? pricing.input;
    const completion = pricing.completion ?? pricing.output;
    if (prompt !== undefined || completion !== undefined) {
      const hasPrompt = String(prompt ?? '').trim() !== '';
      const hasCompletion = String(completion ?? '').trim() !== '';
      if (hasPrompt || hasCompletion) {
        return isZeroPrice(prompt) && isZeroPrice(completion);
      }
    }
  }
  return isFreeByCost(entry);
};

/**
 * Console-style pricing v2: `cost: { text: { input: { price }, output: {
 * price } } }` as served by the OpenCode (zen/console) catalog. Observing
 * both prices is required; anything else stays unknown so the suffix
 * fallback can still decide.
 */
const isFreeByCost = (entry: Record<string, unknown>): boolean | undefined => {
  const cost = entry.cost;
  if (!isRecord(cost)) return undefined;
  const text = cost.text;
  if (!isRecord(text)) return undefined;
  const input = text.input;
  const output = text.output;
  if (!isRecord(input) || !isRecord(output)) return undefined;
  const inputPrice = input.price;
  const outputPrice = output.price;
  const hasInput = String(inputPrice ?? '').trim() !== '';
  const hasOutput = String(outputPrice ?? '').trim() !== '';
  if (!hasInput && !hasOutput) return undefined;
  return isZeroPrice(inputPrice) && isZeroPrice(outputPrice);
};

export function normalizeModelList(payload: unknown, { dedupe = false } = {}): ModelInfo[] {
  const toModel = (entry: unknown): ModelInfo | null => {
    if (typeof entry === 'string') {
      return { name: entry };
    }
    if (!isRecord(entry)) {
      return null;
    }
    const name = entry.id || entry.name || entry.model || entry.value;
    if (!name) return null;

    const alias = entry.alias || entry.display_name || entry.displayName;
    const description = entry.description || entry.note || entry.comment;
    const model: ModelInfo = { name: String(name) };
    if (alias && alias !== name) {
      model.alias = String(alias);
    }
    if (description) {
      model.description = String(description);
    }
    const free = isFreeByPricing(entry);
    if (free !== undefined) {
      model.isFree = free;
    }
    return model;
  };

  let models: (ModelInfo | null)[] = [];

  if (Array.isArray(payload)) {
    models = payload.map(toModel);
  } else if (isRecord(payload)) {
    if (Array.isArray(payload.data)) {
      models = payload.data.map(toModel);
    } else if (Array.isArray(payload.models)) {
      models = payload.models.map(toModel);
    }
  }

  const normalized = models.filter(Boolean) as ModelInfo[];
  if (!dedupe) {
    return normalized;
  }

  const seen = new Set<string>();
  return normalized.filter((model) => {
    const key = (model?.name || '').toLowerCase();
    if (!key || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

export interface ModelGroup {
  id: string;
  label: string;
  items: ModelInfo[];
}

export function classifyModels(
  models: ModelInfo[] = [],
  { otherLabel = 'Other' } = {}
): ModelGroup[] {
  const groups: ModelGroup[] = MODEL_CATEGORIES.map((category) => ({
    id: category.id,
    label: category.label,
    items: [],
  }));

  const otherGroup: ModelGroup = { id: 'other', label: otherLabel, items: [] };

  models.forEach((model) => {
    const name = (model?.name || '').toString();
    const alias = (model?.alias || '').toString();
    const haystack = `${name} ${alias}`.toLowerCase();
    const matchedId = /^devin\//i.test(name) ? 'devin' : matchCategory(haystack);
    const target = matchedId ? groups.find((group) => group.id === matchedId) : null;

    if (target) {
      target.items.push(model);
    } else {
      otherGroup.items.push(model);
    }
  });

  const populatedGroups = groups.filter((group) => group.items.length > 0);
  if (otherGroup.items.length) {
    populatedGroups.push(otherGroup);
  }

  return populatedGroups;
}
