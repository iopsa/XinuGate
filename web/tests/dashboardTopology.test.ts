import { describe, expect, test } from 'bun:test';
import {
  buildTopologyGeometry,
  canonicalProviderKey,
  fmt,
  recentRequestRows,
  timeAgo,
  topologyActivityFromProviders,
  topologyFitZoom,
} from '@/features/dashboard/topology';
import { getIconPath, getProviderMeta } from '@/features/dashboard/providerConfig';
import type { ProviderTraffic } from '@/features/dashboard/types';

const provider = (
  id: string,
  total: number,
  failure = 0,
  buckets: ProviderTraffic['buckets'] = []
): ProviderTraffic => ({
  id,
  credentials: 1,
  success: total - failure,
  failure,
  total,
  successRate: 100,
  buckets,
});

describe('XRoute topology geometry', () => {
  test('empty providers produce no nodes', () => {
    expect(buildTopologyGeometry([])).toEqual({ rx: 320, ry: 200, nodes: [] });
  });

  test('nodes follow the upstream ellipse and bezier paths', () => {
    const items = [
      { id: 'opencode', name: 'OpenCode Free', color: '#E87040', alias: 'oc' },
      { id: 'claude', name: 'Claude Code', color: '#D97757' },
      { id: 'nous', name: 'Nous', color: '#a78bfa' },
    ];
    const { rx, ry, nodes } = buildTopologyGeometry(items);

    // rx = max(320, 204*3 / 2π) = 320; ry = max(200, 0.55*320) = 200
    expect(rx).toBe(320);
    expect(ry).toBe(200);
    expect(nodes.length).toBe(3);
    expect(nodes[0].x).toBeCloseTo(0, 5);
    expect(nodes[0].y).toBeCloseTo(-200, 5);
    expect(new Set(nodes.map((node) => `${node.x}:${node.y}`)).size).toBe(3);
    expect(nodes.every((node) => node.path.includes(' C ') && node.returnPath.includes(' C '))).toBe(
      true
    );
    expect(nodes[0].textIcon).toBe('OP');
  });

  test('active / last / error match ids, names and aliases', () => {
    const items = [
      { id: 'opencode', name: 'OpenCode Free', color: '#E87040', alias: 'oc' },
      { id: 'claude', name: 'Claude Code', color: '#D97757' },
    ];
    const { nodes } = buildTopologyGeometry(items, new Set(['OC']), 'claude code', '');
    expect(nodes[0].isActive).toBe(true);
    expect(nodes[0].isLast).toBe(false);
    expect(nodes[1].isActive).toBe(false);
    expect(nodes[1].isLast).toBe(true);

    const pulsed = buildTopologyGeometry(items, new Set(), '', '', 'OPENCODE').nodes;
    expect(pulsed[0].isActive).toBe(true);

    const errorNodes = buildTopologyGeometry(items, new Set(), '', 'claude').nodes;
    expect(errorNodes[1].isError).toBe(true);
    // Active wins over last/error
    const both = buildTopologyGeometry(items, new Set(['claude']), 'claude', 'claude').nodes;
    expect(both[1].isActive).toBe(true);
    expect(both[1].isLast).toBe(false);
  });

  test('OpenAI-compatible provider matches the live feed and keeps XinuGate naming', () => {
    const node = getProviderMeta('nous');
    expect(node.name).toBe('Nous');
    expect(node.alias).toBe('openai-compatibility');

    const active = buildTopologyGeometry([node], new Set(['nous'])).nodes[0];
    expect(active.isActive).toBe(true);

    // The generic executor id still lights up animation as a fallback.
    const generic = buildTopologyGeometry([node], new Set(['openai-compatibility'])).nodes[0];
    expect(generic.isActive).toBe(true);
    // ...but it carries no provider identity, so it must not tint last/error.
    const last = buildTopologyGeometry([node], new Set(), 'openai-compatibility').nodes[0];
    expect(last.isLast).toBe(false);
    const error = buildTopologyGeometry([node], new Set(), '', 'openai-compatibility').nodes[0];
    expect(error.isError).toBe(false);
  });

  test('opencode animates from the bare compat_name live feed', () => {
    const node = getProviderMeta('openai-compatible-opencodefree');
    expect(node.name).toBe('OpenCode (free)');
    expect(node.alias).toBe('openai-compatibility');

    // liveUsageProvider() reports the configured compat_name, while the node
    // id is the prefixed internal provider key and the label is "OpenCode (free)".
    for (const feedId of ['opencodefree', 'opencode-free', 'opencode', 'OpenCode (free)']) {
      const active = buildTopologyGeometry([node], new Set([feedId])).nodes[0];
      expect(active.isActive).toBe(true);
    }
    const pulsed = buildTopologyGeometry([node], new Set(), '', '', 'opencodefree').nodes[0];
    expect(pulsed.isActive).toBe(true);

    // The usage-history feed still uses the full prefixed provider key.
    const last = buildTopologyGeometry(
      [node],
      new Set(),
      'openai-compatible-opencodefree'
    ).nodes[0];
    expect(last.isLast).toBe(true);
    const failed = buildTopologyGeometry([node], new Set(), '', 'opencodefree').nodes[0];
    expect(failed.isError).toBe(true);
  });

  test('generic active id never duplicates a specific provider match', () => {
    const nodes = [
      getProviderMeta('nous'),
      getProviderMeta('openai-compatible-opencodefree'),
    ];
    const result = buildTopologyGeometry(nodes, new Set(['openai-compatibility', 'nous']));
    expect(result.nodes[0].isActive).toBe(true);
    expect(result.nodes[1].isActive).toBe(false);
  });

  test('canonicalProviderKey unifies prefixed ids, labels and compat names', () => {
    expect(canonicalProviderKey('openai-compatible-opencodefree')).toBe('opencode');
    expect(canonicalProviderKey('OpenCode (free)')).toBe('opencode');
    expect(canonicalProviderKey('opencode-free')).toBe('opencode');
    expect(canonicalProviderKey('Nous')).toBe('nous');
    expect(canonicalProviderKey('openai-compatibility')).toBe('openai-compatibility');
    expect(canonicalProviderKey('')).toBe('');
  });

  test('fit zoom uses the upstream sizing formula', () => {
    expect(topologyFitZoom(320, 200, 800, 480)).toBeCloseTo(448 / 520, 5);
    expect(topologyFitZoom(320, 200, 0, 0)).toBe(0.85);
  });
});

describe('live activity from XinuGate buckets', () => {
  test('freshest bucket is active, most recent provider is last, failures are errors', () => {
    const providers = [
      provider('nous', 5, 0, [{ success: 0, failed: 0 }, { success: 5, failed: 0 }]),
      provider('claude', 3, 1, [{ success: 3, failed: 1 }, { success: 0, failed: 0 }]),
    ];
    const activity = topologyActivityFromProviders(providers);
    expect([...activity.activeIds]).toEqual(['nous']);
    expect(activity.lastId).toBe('nous');
    expect(activity.errorId).toBe('claude');
  });

  test('no traffic leaves the map idle with a last provider', () => {
    const activity = topologyActivityFromProviders([provider('nous', 0), provider('claude', 0)]);
    expect(activity.activeIds.size).toBe(0);
    expect(activity.lastId).toBe('');
    expect(activity.errorId).toBe('');
  });
});

describe('provider artwork and formatting', () => {
  test('XRoute metadata and icon aliases resolve', () => {
    expect(getProviderMeta('opencodefree')).toMatchObject({
      name: 'OpenCode (free)',
      color: '#a78bfa',
      alias: 'openai-compatibility',
      textIcon: 'OP',
    });
    expect(getProviderMeta('openai-compatible-x').color).toBe('#a78bfa');
    // OpenAI-compatible credentials use XinuGate's own label + generic artwork.
    const nous = getProviderMeta('nous');
    expect(nous.name).toBe('Nous');
    expect(nous.alias).toBe('openai-compatibility');
    expect(nous.imageUrl).toBe(getIconPath('openai-compatibility'));
    expect(getIconPath('anthropic-compatible-x')).toBeTruthy();
    expect(getIconPath('opencode')).toBeTruthy();
  });

  test('fmt uses thousands separators and timeAgo mirrors XRoute', () => {
    expect(fmt(5125)).toBe('5,125');
    const now = Date.parse('2026-11-24T12:00:00Z');
    expect(timeAgo('2026-11-24T11:59:00Z', now)).toBe('1m ago');
    expect(timeAgo(undefined, now)).toBe('just now');
  });

  test('recent rows skip empty slots and derive missing timestamps', () => {
    const now = Date.parse('2026-11-24T12:00:00Z');
    const buckets = [
      { success: 0, failed: 0 },
      { time: '2026-11-24T11:40:00Z', success: 1, failed: 0 },
      { success: 0, failed: 0 },
      { success: 7, failed: 0 },
      { time: 'not-a-date', success: 2, failed: 1 },
    ];
    expect(recentRequestRows(buckets, 3, now)).toEqual([
      { time: '2026-11-24T12:00:00.000Z', success: 2, failed: 1 },
      { time: '2026-11-24T11:50:00.000Z', success: 7, failed: 0 },
      { time: '2026-11-24T11:40:00.000Z', success: 1, failed: 0 },
    ]);
  });
});
