import { useEffect, useState } from 'react';
import { usageStreamApi, type UsageStreamSnapshot } from '@/services/api/usageStream';
import { useAuthStore } from '@/stores';

const RECONNECT_DELAY_MS = 2000;

const parseSnapshot = (value: string): UsageStreamSnapshot | null => {
  try {
    const parsed = JSON.parse(value) as Partial<UsageStreamSnapshot>;
    if (!parsed || !Array.isArray(parsed.activeRequests) || !Array.isArray(parsed.recentRequests)) {
      return null;
    }
    return {
      activeRequests: parsed.activeRequests,
      recentRequests: parsed.recentRequests,
      errorProvider: parsed.errorProvider ?? '',
    };
  } catch {
    return null;
  }
};

/** Live in-flight + recent request feed from /v0/management/usage-stream (SSE). */
export function useUsageStream() {
  const apiBase = useAuthStore((state) => state.apiBase);
  const managementKey = useAuthStore((state) => state.managementKey);
  const connected = useAuthStore((state) => state.connectionStatus) === 'connected';
  const [snapshot, setSnapshot] = useState<UsageStreamSnapshot | null>(null);

  useEffect(() => {
    if (!connected || !apiBase) {
      setSnapshot(null);
      return undefined;
    }

    let cancelled = false;
    let controller: AbortController | null = null;
    let reconnectTimer: number | null = null;

    const connect = async () => {
      if (cancelled) return;
      controller = new AbortController();
      const headers: Record<string, string> = { Accept: 'text/event-stream' };
      if (managementKey) headers.Authorization = `Bearer ${managementKey}`;

      try {
        const response = await fetch(usageStreamApi.getStreamUrl(apiBase), {
          method: 'GET',
          headers,
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const reader = response.body?.getReader();
        if (!reader) throw new Error('No stream body');

        const decoder = new TextDecoder();
        let buffer = '';
        while (!cancelled) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            if (!line.startsWith('data: ')) continue;
            const next = parseSnapshot(line.slice(6));
            if (next) setSnapshot(next);
          }
        }
      } catch {
        // Stream closed or unavailable; retry unless the hook was torn down.
      } finally {
        if (!cancelled) {
          reconnectTimer = window.setTimeout(() => void connect(), RECONNECT_DELAY_MS);
        }
      }
    };

    void connect();
    return () => {
      cancelled = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      controller?.abort();
    };
  }, [apiBase, connected, managementKey]);

  return { snapshot };
}
