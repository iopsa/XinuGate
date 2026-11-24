// Provider metadata and artwork mirrored from XRoute's
// `web/src/lib/providers.ts` + `getIconPath()` (components/connections/types.ts).
// All images are imported so Vite inlines them into the single-file panel.

import routerLogo from '@/assets/xinugate-logo.svg';
import { providerLabel } from './utils';
import anthropicIcon from '@/assets/xroute/providers/anthropic-m.png';
import antigravityIcon from '@/assets/xroute/providers/antigravity.png';
import claudeIcon from '@/assets/xroute/providers/claude.png';
import codexIcon from '@/assets/xroute/providers/codex.png';
import geminiIcon from '@/assets/xroute/providers/gemini.png';
import glmIcon from '@/assets/xroute/providers/glm.png';
import iflowIcon from '@/assets/xroute/providers/iflow.png';
import kimiIcon from '@/assets/xroute/providers/kimi.png';
import nvidiaIcon from '@/assets/xroute/providers/nvidia.png';
import oaiCcIcon from '@/assets/xroute/providers/oai-cc.png';
import oaiResponsesIcon from '@/assets/xroute/providers/oai-r.png';
import openaiIcon from '@/assets/xroute/providers/openai.png';
import opencodeIcon from '@/assets/xroute/providers/opencode.png';
import opencodeZenIcon from '@/assets/xroute/providers/opencode-zen.png';
import qwenIcon from '@/assets/xroute/providers/qwen.png';
import vertexIcon from '@/assets/xroute/providers/vertex.png';
import xaiIcon from '@/assets/xroute/providers/xai.png';

export type ProviderMeta = {
  id: string;
  name: string;
  color: string;
  alias?: string;
  imageUrl: string;
  textIcon: string;
};

type CatalogEntry = {
  name: string;
  color: string;
  alias?: string;
  image?: string;
};

const CATALOG: Record<string, CatalogEntry> = {
  opencode: { name: 'OpenCode Free', color: '#E87040', alias: 'oc', image: opencodeIcon },
  'opencode-zen': { name: 'OpenCode Zen', color: '#E87040', image: opencodeZenIcon },
  gemini: { name: 'Gemini', color: '#4285F4', alias: 'gemini', image: geminiIcon },
  'gemini-cli': { name: 'Gemini CLI', color: '#4285F4', alias: 'gc', image: geminiIcon },
  claude: { name: 'Claude Code', color: '#D97757', alias: 'cc', image: claudeIcon },
  codex: { name: 'OpenAI Codex', color: '#3B82F6', alias: 'cx', image: codexIcon },
  antigravity: { name: 'Antigravity', color: '#F59E0B', alias: 'ag', image: antigravityIcon },
  qwen: { name: 'Qwen', color: '#8B3DFE', image: qwenIcon },
  kimi: { name: 'Kimi', color: '#1E3A8A', alias: 'kimi', image: kimiIcon },
  iflow: { name: 'iFlow AI', color: '#6366F1', alias: 'if', image: iflowIcon },
  nvidia: { name: 'NVIDIA NIM', color: '#76B900', alias: 'nvidia', image: nvidiaIcon },
  vertex: { name: 'Vertex AI', color: '#4285F4', alias: 'vx', image: vertexIcon },
  xai: { name: 'xAI (Grok)', color: '#1DA1F2', image: xaiIcon },
  openai: { name: 'OpenAI', color: '#10A37F', alias: 'openai', image: openaiIcon },
  glm: { name: 'GLM', color: '#8B3DFE', image: glmIcon },
};

// XinuGate uses a few ids XRoute does not know; map them to the same artwork.
const ID_ALIASES: Record<string, string> = {
  opencodefree: 'opencode',
  'opencode-free': 'opencode',
  'opencode-zen': 'opencode-zen',
  aistudio: 'gemini',
  'gemini-interactions': 'gemini',
  interactions: 'gemini',
  'gemini-web': 'gemini',
  'chatgpt-web': 'openai',
  meta: 'openai',
  muse: 'openai',
  geminiapi: 'gemini',
  nvidia: 'nvidia',
};

// XinuGate has no dedicated provider templates for these ids — they are
// OpenAI-compatible credentials. Show XinuGate's own label and the generic
// OpenAI-compatible artwork instead of borrowing another project's branding.
const OPENAI_COMPAT_IDS = new Set([
  'nous',
  'atria',
  'opencodefree',
  'opencode-free',
  'geminiapi-paid',
  'geminiapi-freetier',
  'nvidia',
  'openai',
  'openai-compatibility',
]);

export const ROUTER_ICON = routerLogo;

/** Mirrors XRoute's getIconPath(). */
export function getIconPath(providerId?: string | null, apiType?: string): string {
  if (!providerId) return oaiCcIcon;
  const id = providerId.trim();
  const lower = id.toLowerCase();
  if (lower.startsWith('openai-compatible')) {
    return apiType === 'responses' ? oaiResponsesIcon : oaiCcIcon;
  }
  if (lower.startsWith('anthropic-compatible') || lower.includes('anthropic')) {
    return anthropicIcon;
  }
  const mapped = ID_ALIASES[lower] || (CATALOG[lower] ? lower : '');
  if (mapped && CATALOG[mapped]?.image) return CATALOG[mapped].image!;
  const byAlias = Object.entries(CATALOG).find(([, entry]) => entry.alias === lower);
  if (byAlias?.[1].image) return byAlias[1].image!;
  return apiType === 'responses' ? oaiResponsesIcon : oaiCcIcon;
}

/** Resolves the display fields XRoute passes into ProviderTopologyCard. */
export function getProviderMeta(providerId: string, displayName?: string): ProviderMeta {
  const normalized = providerId.trim().toLowerCase();
  const mapped = ID_ALIASES[normalized] || normalized;
  const entry = CATALOG[mapped] || CATALOG[normalized];
  const isCompat =
    OPENAI_COMPAT_IDS.has(normalized) ||
    normalized.startsWith('openai-compatible') ||
    normalized === 'openai-compatibility';
  const name = displayName || (isCompat ? providerLabel(providerId, providerId) : entry?.name) || providerId;
  return {
    id: providerId,
    name,
    color: isCompat ? '#a78bfa' : entry?.color || '#6b7280',
    // The SSE feed still reports the executor id "openai-compatibility" for
    // last/error providers, so keep it as an alias for matching.
    alias: isCompat ? 'openai-compatibility' : entry?.alias,
    imageUrl: isCompat ? oaiCcIcon : getIconPath(providerId),
    textIcon: (name || providerId || '?').slice(0, 2).toUpperCase(),
  };
}
