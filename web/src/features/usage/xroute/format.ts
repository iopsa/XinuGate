/** Number/currency helpers mirrored from xroute's analytics page. */

const COMPACT_KEY = 'compactUnits';

export function isCompactUnitsEnabled(): boolean {
  try {
    return window.localStorage.getItem(COMPACT_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setCompactUnits(enabled: boolean): void {
  try {
    window.localStorage.setItem(COMPACT_KEY, enabled ? '1' : '0');
  } catch {
    /* storage may be unavailable */
  }
}

export function fmtTokens(
  value: number | undefined | null,
  locale = 'en',
  force = false
): string {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  if (force || !isCompactUnitsEnabled()) return Math.round(n).toLocaleString();
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (locale === 'zh') {
    if (abs >= 1e8) return `${sign}${(abs / 1e8).toFixed(2)}亿`;
    if (abs >= 1e4) return `${sign}${(abs / 1e4).toFixed(2)}万`;
  }
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K`;
  return String(Math.round(abs) * (n < 0 ? -1 : 1));
}

export function costIn(usd: number | undefined, decimals = 2): string {
  const value = typeof usd === 'number' && Number.isFinite(usd) ? usd : 0;
  return `$${value.toFixed(decimals)}`;
}

/** xroute uses "model|provider" keys; split them for display. */
export function modelTail(model: string): string {
  return model.split('|')[0].trim();
}

export function modelFamilyName(model: string): string {
  let name = modelTail(model).toLowerCase();
  const slash = name.lastIndexOf('/');
  if (slash >= 0) name = name.slice(slash + 1);
  name = name.replace(/^[0-9a-f]{8}[-_]?/i, '');
  name = name.replace(/-(?:free|batch|online|search|preview|nitro|thinking|flash)$/i, '');
  const families: Record<string, string> = {
    qmodel: 'qwen',
    dmodel: 'deepseek',
    ultimate: 'claude',
    performance: 'claude',
    gpt: 'gpt',
    claude: 'claude',
    gemini: 'gemini',
  };
  return families[name] ?? name;
}
