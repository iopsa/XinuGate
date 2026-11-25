import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { FIELD_VALUE_KEYS } from '@/features/config/constants';
import { CONFIG_FIELD_SEARCH_INDEX, configFieldDomId } from '@/features/config/searchIndex';
import { DEFAULT_VISUAL_VALUES } from '@/types/visualConfig';

const sectionSource = readFileSync(
  new URL('../src/features/config/components/sections/SectionConnectivity.tsx', import.meta.url),
  'utf8'
);

describe('public models discovery toggle', () => {
  test('defaults to authenticated model discovery', () => {
    expect(DEFAULT_VISUAL_VALUES.publicModelsEndpoint).toBe(false);
  });

  test('is searchable and maps to the access document path', () => {
    expect(FIELD_VALUE_KEYS.publicModelsEndpoint).toEqual(['publicModelsEndpoint']);
    const entry = CONFIG_FIELD_SEARCH_INDEX.find(
      (field) => field.fieldId === 'publicModelsEndpoint'
    );
    expect(entry).toBeDefined();
    expect(entry?.yamlKeys).toEqual(['access', 'public-models-endpoint']);
    expect(configFieldDomId('publicModelsEndpoint')).toBe('cfg-field-publicModelsEndpoint');
  });

  test('renders in Connectivity directly above the TLS section', () => {
    expect(sectionSource).toContain('fieldId="publicModelsEndpoint"');
    expect(sectionSource).toContain(
      'config_management.visual.sections.connectivity.public_models_endpoint'
    );
    const toggleAt = sectionSource.indexOf('fieldId="publicModelsEndpoint"');
    const tlsAt = sectionSource.indexOf('sections.tls.title');
    expect(toggleAt).toBeGreaterThan(-1);
    expect(tlsAt).toBeGreaterThan(toggleAt);
  });
});
