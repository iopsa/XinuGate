/** Panel visibility/order, mirrored from xroute's usagePanel libs. */

import { useCallback, useEffect, useState } from 'react';

export type UsageSection = 'overview' | 'details' | 'cache' | 'compression';
export type PanelId = string;

export const USAGE_SECTIONS: { value: UsageSection; label: string; icon: string }[] = [
  { value: 'overview', label: 'Overview', icon: 'chart' },
  { value: 'details', label: 'Details', icon: 'list' },
  { value: 'cache', label: 'Cache Analytics', icon: 'cached' },
  { value: 'compression', label: 'Compression Analytics', icon: 'compress' },
];

export const USAGE_PANELS: Record<UsageSection, { id: string; label: string }[]> = {
  overview: [
    { id: 'overview.kpi', label: 'KPI cards' },
    { id: 'overview.topology', label: 'Provider topology map' },
    { id: 'overview.recent', label: 'Recent requests' },
    { id: 'overview.breakdown', label: 'Usage breakdown table' },
    { id: 'overview.trend', label: 'Usage trend chart' },
    { id: 'overview.comboFlow', label: 'Combo flow' },
  ],
  details: [
    { id: 'details.lifetime', label: 'Lifetime KPI cards' },
    { id: 'details.heatmap', label: 'Activity Heatmap' },
    { id: 'details.nodeHealth', label: 'Node Health' },
    { id: 'details.requests', label: 'Recent Request Details table' },
    { id: 'details.payload', label: 'Request payload modal (View)' },
  ],
  cache: [
    { id: 'cache.trend', label: 'Hourly Cache Trend' },
    { id: 'cache.provider', label: 'Prompt Cache by Provider' },
    { id: 'cache.model', label: 'Prompt Cache by Model' },
    { id: 'cache.invalidation', label: 'Cache Invalidation & Cleanup' },
    { id: 'cache.entries', label: 'Cached Entries' },
  ],
  compression: [
    { id: 'compression.trend', label: 'Hourly Token Savings Trend' },
    { id: 'compression.mode', label: 'Breakdown by Mode' },
    { id: 'compression.provider', label: 'Breakdown by Provider' },
    { id: 'compression.model', label: 'Breakdown by Model' },
    { id: 'compression.topSavers', label: 'Top 10 Biggest Token Savers' },
    { id: 'compression.receipts', label: 'Upstream Usage Receipts Telemetry' },
  ],
};

export const PANEL_LABELS: Record<string, string> = Object.values(USAGE_PANELS)
  .flat()
  .reduce<Record<string, string>>((acc, panel) => {
    acc[panel.id] = panel.label;
    return acc;
  }, {});

export const USAGE_PANEL_DEFAULT_HIDDEN = [
  'overview.comboFlow',
  'details.lifetime',
  'details.heatmap',
  'details.nodeHealth',
];

export const USAGE_PANEL_PRESETS: Record<string, string[]> = {
  default: [],
  advanced: Object.values(USAGE_PANELS).flat().map((panel) => panel.id),
  simple: [
    'overview.topology',
    'details.requests',
    'details.payload',
    'cache.invalidation',
    'cache.entries',
    'compression.topSavers',
    'compression.receipts',
  ],
  'super-lite': [
    'overview.trend',
    'overview.breakdown',
    'overview.comboFlow',
    'details.lifetime',
    'details.heatmap',
    'details.nodeHealth',
    'details.payload',
    'cache.trend',
    'cache.provider',
    'cache.model',
    'cache.invalidation',
    'cache.entries',
    'compression.trend',
    'compression.mode',
    'compression.provider',
    'compression.model',
    'compression.topSavers',
    'compression.receipts',
  ],
};

const STORAGE_KEY = 'usagePanelLayout';

interface SavedLayout {
  hidden: string[];
  order?: Partial<Record<UsageSection, string[]>>;
}

const defaults = (): SavedLayout => ({
  hidden: [...USAGE_PANEL_DEFAULT_HIDDEN],
  order: {
    overview: USAGE_PANELS.overview.map((p) => p.id),
    details: USAGE_PANELS.details.map((p) => p.id),
    cache: USAGE_PANELS.cache.map((p) => p.id),
    compression: USAGE_PANELS.compression.map((p) => p.id),
  },
});

function readLayout(): SavedLayout {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults();
    const parsed = JSON.parse(raw) as SavedLayout | string[];
    if (Array.isArray(parsed)) return { ...defaults(), hidden: parsed };
    return {
      hidden: Array.isArray(parsed.hidden) ? parsed.hidden : [],
      order: { ...defaults().order, ...(parsed.order ?? {}) },
    };
  } catch {
    return defaults();
  }
}

/** Returns the ordered, visible panel ids for a section. */
/** Pure arrangement: filter visible ids and merge the topology/recent row partners. */
function blocksForOrder(section: UsageSection, order: string[], hidden: Set<string>): string[] {
  const known = new Set(USAGE_PANELS[section].map((p) => p.id));
  const visible = order.filter((id) => known.has(id) && !hidden.has(id));
  if (section !== 'overview') return visible;
  const merged: string[] = [];
  for (const id of visible) {
    const previous = merged[merged.length - 1];
    if (
      (id === 'overview.recent' && previous === 'overview.topology') ||
      (id === 'overview.topology' && previous === 'overview.recent')
    ) {
      merged[merged.length - 1] = 'overview.topology+overview.recent';
    } else {
      merged.push(id);
    }
  }
  return merged;
}

/** Returns the ordered, visible panel ids for a section. */
export function usageBlocks(section: UsageSection): string[] {
  const layout = readLayout();
  const order = layout.order?.[section] ?? USAGE_PANELS[section].map((p) => p.id);
  return blocksForOrder(section, order, new Set(layout.hidden));
}

export function isPanelVisible(id: string): boolean {
  return !readLayout().hidden.includes(id);
}

/** React hook giving components a reactive view of the saved layout. */
export function useUsagePanels() {
  const [layout, setLayout] = useState<SavedLayout>(readLayout);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
    } catch {
      /* storage may be unavailable */
    }
  }, [layout]);

  const setPanelVisible = useCallback((id: string, visible: boolean) => {
    setLayout((current) => {
      const hidden = new Set(current.hidden);
      if (visible) hidden.delete(id);
      else hidden.add(id);
      return { ...current, hidden: [...hidden] };
    });
  }, []);

  const applyPreset = useCallback((preset: string) => {
    const hidden = USAGE_PANEL_PRESETS[preset] ?? [];
    setLayout((current) => ({ ...current, hidden: [...hidden] }));
  }, []);

  const blocks = useCallback(
    (section: UsageSection) => {
      const order = layout.order?.[section] ?? USAGE_PANELS[section].map((p) => p.id);
      return blocksForOrder(section, order, new Set(layout.hidden));
    },
    [layout]
  );

  return {
    hidden: layout.hidden,
    isPanelVisible: (id: string) => !layout.hidden.includes(id),
    setPanelVisible,
    applyPreset,
    blocks,
  };
}
