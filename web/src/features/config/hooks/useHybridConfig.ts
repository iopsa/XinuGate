import { useCallback, useMemo, useState } from 'react';
import { apiClient } from '@/services/api/client';
import { configOwnershipApi } from '@/services/api/configOwnership';
import { settingsApi, type SettingsSnapshot } from '@/services/api/settings';
import { useAuthStore, useNotificationStore } from '@/stores';
import { computeApiUrlV8 } from '@/utils/connection';
import {
  applyLockedPaths,
  FALLBACK_OWNERSHIP,
  HYBRID_FIELDS,
  fromDisplayValue,
  getPath,
  parseYamlDocument,
  resolveFieldOwner,
  setPath,
  stringifyYamlDocument,
  toDisplayValue,
  type ConfigFieldDef,
  type ConfigOwnership,
  type HybridTabId,
} from '../hybrid';

export type EditorMode = 'visual' | 'source';

function normalizedYaml(raw: string): string {
  return stringifyYamlDocument(parseYamlDocument(raw));
}

// v8 config endpoints preserve comments and support If-Match, so YAML traffic
// uses them whenever the gateway exposes its v8 API. The v0 path is a fallback
// for older deployments and is deprecated per the repository conventions.
function configYamlUrl(): string {
  const base = computeApiUrlV8(useAuthStore.getState().apiBase);
  return base ? `${base}/config.yaml` : '/config.yaml';
}

export function useHybridConfig() {
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const showNotification = useNotificationStore((state) => state.showNotification);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [ownership, setOwnership] = useState<ConfigOwnership>(FALLBACK_OWNERSHIP);
  const [snapshot, setSnapshot] = useState<SettingsSnapshot | null>(null);
  const [settingsDraft, setSettingsDraft] = useState<Record<string, string>>({});
  const [env, setEnv] = useState<Record<string, string>>({});
  const [originalYaml, setOriginalYaml] = useState('');
  const [docDraft, setDocDraft] = useState<Record<string, unknown>>({});
  const [sourceText, setSourceText] = useState('');
  const [mode, setModeState] = useState<EditorMode>('visual');
  const [activeTab, setActiveTab] = useState<HybridTabId>('common');
  const [diffOpen, setDiffOpen] = useState(false);

  const disabled = connectionStatus !== 'connected' || loading || saving;

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [yamlResponse, settingsSnapshot, ownershipMetadata] = await Promise.all([
        apiClient.getRaw(configYamlUrl(), {
          responseType: 'text',
          headers: { Accept: 'application/yaml, text/yaml, text/plain' },
        }),
        settingsApi.getSettings(),
        configOwnershipApi.getOwnership(),
      ]);
      const data: unknown = yamlResponse.data;
      const raw = typeof data === 'string' ? data : data == null ? '' : String(data);
      setOriginalYaml(raw);
      setDocDraft(parseYamlDocument(raw));
      setSourceText(raw);
      setSnapshot(settingsSnapshot);
      setSettingsDraft({ ...settingsSnapshot.settings });
      setEnv(settingsSnapshot.env || {});
      setOwnership(ownershipMetadata);
    } catch (loadError) {
      const message = loadError instanceof Error ? loadError.message : String(loadError);
      setError(message);
    } finally {
      setLoading(false);
    }
  }, []);

  const setMode = useCallback(
    (next: EditorMode) => {
      if (next === mode) return;
      if (next === 'source') {
        setSourceText(stringifyYamlDocument(docDraft));
      } else {
        try {
          setDocDraft(parseYamlDocument(sourceText));
        } catch {
          showNotification('Invalid YAML; keeping the source draft.', 'error');
        }
      }
      setModeState(next);
    },
    [docDraft, mode, showNotification, sourceText]
  );

  const getFieldValue = useCallback(
    (field: ConfigFieldDef): string => {
      const resolved = resolveFieldOwner(field, ownership);
      if (resolved.owner === 'sqlite') {
        const key = resolved.key ?? field.path;
        return settingsDraft[key] ?? snapshot?.settings[key] ?? '';
      }
      if (resolved.owner === 'env') {
        const key = resolved.key ?? field.path;
        return env[key] ?? '';
      }
      return toDisplayValue(getPath(docDraft, field.path), field.type);
    },
    [docDraft, env, ownership, settingsDraft, snapshot]
  );

  const setFieldValue = useCallback(
    (field: ConfigFieldDef, displayValue: string) => {
      const resolved = resolveFieldOwner(field, ownership);
      if (resolved.owner === 'env') return;
      if (resolved.owner === 'sqlite') {
        const key = resolved.key ?? field.path;
        setSettingsDraft((current) => ({ ...current, [key]: displayValue }));
        return;
      }
      setDocDraft((current) => {
        const next = { ...current };
        setPath(next, field.path, fromDisplayValue(displayValue, field.type));
        return next;
      });
    },
    [ownership]
  );

  const changedSettingKeys = useMemo(() => {
    const keys = new Set(Object.keys(settingsDraft).concat(Object.keys(snapshot?.settings || {})));
    return [...keys].filter(
      (key) => settingsDraft[key] !== undefined && settingsDraft[key] !== snapshot?.settings[key]
    );
  }, [settingsDraft, snapshot]);

  const originalDoc = useMemo(() => parseYamlDocument(originalYaml), [originalYaml]);

  const dirtyPaths = useMemo(() => {
    const paths = new Set<string>();
    for (const field of HYBRID_FIELDS) {
      const resolved = resolveFieldOwner(field, ownership);
      if (resolved.owner === 'sqlite') {
        const key = resolved.key ?? field.path;
        if (changedSettingKeys.includes(key)) paths.add(field.path);
      } else if (resolved.owner === 'yaml') {
        const before = getPath(originalDoc, field.path);
        const after = getPath(docDraft, field.path);
        if (JSON.stringify(before) !== JSON.stringify(after)) paths.add(field.path);
      }
    }
    return paths;
  }, [changedSettingKeys, docDraft, originalDoc, ownership]);

  const draftYaml = useMemo(() => stringifyYamlDocument(docDraft), [docDraft]);
  const yamlDirty = useMemo(
    () => draftYaml !== normalizedYaml(originalYaml),
    [draftYaml, originalYaml]
  );
  const isDirty = changedSettingKeys.length > 0 || yamlDirty;

  const discard = useCallback(() => {
    setSettingsDraft({ ...(snapshot?.settings || {}) });
    setDocDraft(parseYamlDocument(originalYaml));
    setSourceText(originalYaml);
  }, [originalYaml, snapshot]);

  const save = useCallback(async () => {
    if (!isDirty || disabled) return;
    setSaving(true);
    setError('');
    try {
      for (const key of changedSettingKeys) {
        await settingsApi.putSetting(key, settingsDraft[key]);
      }
      if (yamlDirty) {
        const response = await apiClient.getRaw(configYamlUrl(), {
          responseType: 'text',
          headers: { Accept: 'application/yaml, text/yaml, text/plain' },
        });
        const data: unknown = response.data;
        const serverRaw = typeof data === 'string' ? data : data == null ? '' : String(data);
        const safeDoc = applyLockedPaths(docDraft, parseYamlDocument(serverRaw), ownership);
        const etag = response.headers?.etag as string | undefined;
        await apiClient.put(configYamlUrl(), stringifyYamlDocument(safeDoc), {
          headers: {
            'Content-Type': 'application/yaml',
            Accept: 'application/json, text/plain, */*',
            ...(etag ? { 'If-Match': etag } : {}),
          },
        });
      }
      showNotification(
        `Saved ${changedSettingKeys.length} settings${yamlDirty ? ' and config.yaml' : ''}.`,
        'success'
      );
      setDiffOpen(false);
      await load();
    } catch (saveError) {
      const message = saveError instanceof Error ? saveError.message : String(saveError);
      setError(message);
      showNotification(`Failed to save configuration: ${message}`, 'error');
    } finally {
      setSaving(false);
    }
  }, [changedSettingKeys, disabled, docDraft, isDirty, load, ownership, settingsDraft, showNotification, yamlDirty]);

  return {
    loading,
    saving,
    error,
    disabled,
    ownership,
    snapshot,
    env,
    mode,
    setMode,
    activeTab,
    setActiveTab,
    diffOpen,
    setDiffOpen,
    sourceText,
    setSourceText,
    originalYaml,
    draftYaml,
    changedSettingKeys,
    dirtyPaths,
    yamlDirty,
    isDirty,
    getFieldValue,
    setFieldValue,
    load,
    discard,
    save,
  };
}
