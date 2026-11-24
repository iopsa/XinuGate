// Pure helpers ported from XRoute's ProviderTopologyCard.svelte. Geometry,
// edge paths, activity matching and fit zoom follow the upstream formulas.

import type { RecentRequestBucket } from '@/utils/recentRequests';
import type { ProviderTraffic } from './types';

export type TopologyProvider = {
  id: string;
  name: string;
  color?: string;
  alias?: string;
  imageUrl?: string;
};

export type TopologyNode = TopologyProvider & {
  x: number;
  y: number;
  isActive: boolean;
  isLast: boolean;
  isError: boolean;
  path: string;
  returnPath: string;
  textIcon: string;
  color: string;
};

export type TopologyGeometry = {
  rx: number;
  ry: number;
  nodes: TopologyNode[];
};

const COMPAT_PREFIX = 'openai-compatible-';
const GENERIC_COMPAT_KEY = 'openai-compatibility';

// XinuGate names OpenAI-compatible credentials "openai-compatible-<name>",
// while the live usage feed reports the bare configured compat_name (and the
// display name may be a label such as "OpenCode (free)"). Canonicalize all of
// those forms to one comparison key so the topology can match them reliably.
const PROVIDER_KEY_ALIASES: Record<string, string> = {
  opencodefree: 'opencode',
};

/** Normalizes any provider identifier used by XinuGate's feeds into a match key. */
export function canonicalProviderKey(value?: string): string {
  const raw = (value || '').trim().toLowerCase();
  if (!raw) return '';
  if (raw === GENERIC_COMPAT_KEY) return GENERIC_COMPAT_KEY;
  const bare = raw.startsWith(COMPAT_PREFIX) ? raw.slice(COMPAT_PREFIX.length) : raw;
  const compact = bare.replace(/[^a-z0-9]+/g, '');
  if (!compact) return bare;
  return PROVIDER_KEY_ALIASES[compact] || compact;
}

export function buildTopologyGeometry(
  providers: readonly TopologyProvider[],
  activeIds: ReadonlySet<string> = new Set(),
  lastId = '',
  errorId = '',
  pulseId = ''
): TopologyGeometry {
  const count = providers.length;
  const rx = Math.max(320, (204 * count) / (2 * Math.PI));
  const ry = Math.max(200, 0.55 * rx);

  const hasPulse = Boolean(pulseId);
  const activeSet = new Set([...activeIds].map(canonicalProviderKey));
  const last = canonicalProviderKey(lastId);
  const error = canonicalProviderKey(errorId);
  const pulse = canonicalProviderKey(pulseId);
  const keySets = providers.map(
    (provider) =>
      new Set(
        [provider.id, provider.name, provider.alias].map(canonicalProviderKey).filter(Boolean)
      )
  );
  const specificActive = [...activeSet].filter(
    (key) => key !== '' && key !== GENERIC_COMPAT_KEY
  );
  // The generic executor id is only a fallback: use it when no node matched
  // a specific provider id from the same feed.
  const allowGenericActive =
    activeSet.has(GENERIC_COMPAT_KEY) &&
    !specificActive.some((key) => keySets.some((keys) => keys.has(key)));

  const nodes = providers.map((provider, index) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * index) / count;
    const x = rx * Math.cos(angle);
    const y = ry * Math.sin(angle);

    const nodeKeys = keySets[index];
    const isActive =
      specificActive.some((key) => nodeKeys.has(key)) ||
      (allowGenericActive && nodeKeys.has(GENERIC_COMPAT_KEY)) ||
      (hasPulse && nodeKeys.has(pulse));
    // A generic executor id carries no provider identity; treating it as
    // last/error would tint every OpenAI-compatible node amber/red at once.
    const isLast =
      !isActive && last !== '' && last !== GENERIC_COMPAT_KEY && nodeKeys.has(last);
    const isError =
      !isActive && error !== '' && error !== GENERIC_COMPAT_KEY && nodeKeys.has(error);

    let sourceX: number;
    let sourceY: number;
    let targetX: number;
    let targetY: number;
    let isVertical: boolean;

    if (
      Math.abs(angle + Math.PI / 2) < Math.PI / 4 ||
      Math.abs(angle - 3 * Math.PI / 2) < Math.PI / 4
    ) {
      sourceX = 0;
      sourceY = -22;
      targetX = x;
      targetY = y + 26;
      isVertical = true;
    } else if (Math.abs(angle - Math.PI / 2) < Math.PI / 4) {
      sourceX = 0;
      sourceY = 22;
      targetX = x;
      targetY = y - 26;
      isVertical = true;
    } else if (angle > -Math.PI / 2 && angle < Math.PI / 2) {
      sourceX = 65;
      sourceY = 0;
      targetX = x - 75;
      targetY = y;
      isVertical = false;
    } else {
      sourceX = -65;
      sourceY = 0;
      targetX = x + 75;
      targetY = y;
      isVertical = false;
    }

    const path = isVertical
      ? `M ${sourceX} ${sourceY} C ${sourceX} ${(sourceY + targetY) / 2}, ${targetX} ${(sourceY + targetY) / 2}, ${targetX} ${targetY}`
      : `M ${sourceX} ${sourceY} C ${(sourceX + targetX) / 2} ${sourceY}, ${(sourceX + targetX) / 2} ${targetY}, ${targetX} ${targetY}`;
    const returnPath = isVertical
      ? `M ${targetX} ${targetY} C ${targetX} ${(sourceY + targetY) / 2}, ${sourceX} ${(sourceY + targetY) / 2}, ${sourceX} ${sourceY}`
      : `M ${targetX} ${targetY} C ${(sourceX + targetX) / 2} ${targetY}, ${(sourceX + targetX) / 2} ${sourceY}, ${sourceX} ${sourceY}`;

    return {
      ...provider,
      x,
      y,
      isActive,
      isLast,
      isError,
      path,
      returnPath,
      textIcon: (provider.name || provider.id || '?').slice(0, 2).toUpperCase(),
      color: provider.color || '#6b7280',
    };
  });

  return { rx, ry, nodes };
}

export function topologyFitZoom(
  rx: number,
  ry: number,
  containerWidth: number,
  containerHeight: number
): number {
  if (!containerWidth || !containerHeight) return 0.85;
  const requiredWidth = 2 * rx + 220;
  const requiredHeight = 2 * ry + 120;
  const scaleX = (containerWidth - 32) / requiredWidth;
  const scaleY = (containerHeight - 32) / requiredHeight;
  return Math.min(1.05, Math.max(0.15, Math.min(scaleX, scaleY)));
}

export type TopologyActivity = {
  activeIds: Set<string>;
  lastId: string;
  errorId: string;
};

const bucketTotal = (bucket?: RecentRequestBucket): number =>
  (bucket?.success ?? 0) + (bucket?.failed ?? 0);

// XRoute receives in-flight requests from its stats API. XinuGate stores
// 10-minute buckets, so the freshest non-empty bucket is used as "live" and
// the most recently used provider becomes the amber "last" provider.
export function topologyActivityFromProviders(
  providers: readonly ProviderTraffic[]
): TopologyActivity {
  let lastIndex = -1;
  providers.forEach((provider) => {
    provider.buckets.forEach((bucket, index) => {
      if (bucketTotal(bucket) > 0 && index > lastIndex) lastIndex = index;
    });
  });

  const activeIds = new Set<string>();
  if (lastIndex >= 0) {
    providers.forEach((provider) => {
      if (bucketTotal(provider.buckets[lastIndex]) > 0) activeIds.add(provider.id);
    });
  }

  let lastIndexForProvider = -1;
  let lastId = '';
  providers.forEach((provider) => {
    provider.buckets.forEach((bucket, index) => {
      if (bucketTotal(bucket) > 0 && index > lastIndexForProvider) {
        lastIndexForProvider = index;
        lastId = provider.id;
      }
    });
  });

  const errorProvider = providers.find((provider) => provider.failure > 0);

  return {
    activeIds,
    lastId,
    errorId: errorProvider?.id ?? '',
  };
}

export type RecentRow = {
  time: string;
  success: number;
  failed: number;
};

const SLOT_MS = 10 * 60 * 1000;

const parseTime = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return null;
};

export function recentRequestRows(
  buckets: readonly RecentRequestBucket[],
  limit = 5,
  now: number = Date.now(),
  slotMs: number = SLOT_MS
): RecentRow[] {
  const withIndex = buckets
    .map((bucket, index) => ({ bucket, index }))
    .filter(({ bucket }) => bucketTotal(bucket) > 0);
  const latest = withIndex.slice(-limit);
  const total = buckets.length;

  return latest.reverse().map(({ bucket, index }) => {
    const parsed = parseTime(bucket.time);
    const timestamp =
      parsed ?? Math.floor((now - (total - 1 - index) * slotMs) / 60_000) * 60_000;
    return {
      time: new Date(timestamp).toISOString(),
      success: bucket.success,
      failed: bucket.failed,
    };
  });
}

/** XRoute's `fmt()` — thousands separators. */
export function fmt(value?: number): string {
  return (value || 0).toLocaleString();
}

/** XRoute's `timeAgo()` with an injectable clock. */
export function timeAgo(timestamp?: string, now: number = Date.now()): string {
  if (!timestamp) return 'just now';
  const parsed = Date.parse(timestamp);
  if (Number.isNaN(parsed)) return 'just now';
  const diff = Math.floor((now - parsed) / 1000);
  if (diff < 60) return `${Math.max(1, diff)}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}
