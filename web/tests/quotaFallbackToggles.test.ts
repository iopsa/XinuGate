import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { FIELD_VALUE_KEYS } from '@/features/config/constants';
import { CONFIG_FIELD_SEARCH_INDEX, configFieldDomId } from '@/features/config/searchIndex';
import { DEFAULT_VISUAL_VALUES } from '@/types/visualConfig';

const readSource = (relativePath: string) =>
  readFileSync(new URL(`../src/${relativePath}`, import.meta.url), 'utf8');

const advancedSource = readSource('features/config/components/sections/SectionAdvanced.tsx');
const connectivitySource = readSource('features/config/components/sections/SectionConnectivity.tsx');
const visualConfigSource = readSource('hooks/useVisualConfig.ts');

describe('quota fallback toggles', () => {
  test('default to disabled', () => {
    expect(DEFAULT_VISUAL_VALUES.quotaSwitchProject).toBe(false);
    expect(DEFAULT_VISUAL_VALUES.quotaSwitchPreviewModel).toBe(false);
  });

  test('are searchable and map to the quota-exceeded document paths', () => {
    expect(FIELD_VALUE_KEYS.quotaSwitchProject).toEqual(['quotaSwitchProject']);
    expect(FIELD_VALUE_KEYS.quotaSwitchPreviewModel).toEqual(['quotaSwitchPreviewModel']);

    const project = CONFIG_FIELD_SEARCH_INDEX.find((field) => field.fieldId === 'quotaSwitchProject');
    expect(project?.yamlKeys).toEqual(['quota-exceeded', 'switch-project']);
    const preview = CONFIG_FIELD_SEARCH_INDEX.find(
      (field) => field.fieldId === 'quotaSwitchPreviewModel'
    );
    expect(preview?.yamlKeys).toEqual(['quota-exceeded', 'switch-preview-model']);
    expect(configFieldDomId('quotaSwitchProject')).toBe('cfg-field-quotaSwitchProject');
  });

  test('read and write the quota-exceeded document paths', () => {
    expect(visualConfigSource).toContain("parsed['quota-exceeded']");
    expect(visualConfigSource).toContain("['quota-exceeded', 'switch-project']");
    expect(visualConfigSource).toContain("['quota-exceeded', 'switch-preview-model']");
  });

  test('render in Advanced next to the Antigravity quota toggle', () => {
    const antigravityAt = advancedSource.indexOf('fieldId="quotaAntigravityCredits"');
    expect(advancedSource.indexOf('fieldId="quotaSwitchProject"')).toBeGreaterThan(antigravityAt);
    expect(advancedSource.indexOf('fieldId="quotaSwitchPreviewModel"')).toBeGreaterThan(
      antigravityAt
    );
    expect(advancedSource).toContain('config_management.visual.sections.quota.switch_project_desc');
  });

  test('auth-dir is no longer editable or searchable in the visual form', () => {
    expect(connectivitySource).not.toContain('fieldId="authDir"');
    expect(CONFIG_FIELD_SEARCH_INDEX.some((field) => field.fieldId === 'authDir')).toBe(false);
    expect(FIELD_VALUE_KEYS.authDir).toBeUndefined();
  });
});
