import { describe, expect, it } from 'bun:test';

import { expandV8Yaml, flattenV8Yaml } from '../src/services/api/configFile';

const V8_CONFIG = `config-version: 8
server:
  host: "0.0.0.0"
  port: 20128
  tls:
    enable: false
management:
  allow-remote: false
  secret-key: "OLD"
  disable-control-panel: true
  base-url: "http://example.com"
access:
  api-keys: [test-key]
routing:
  force-model-prefix: true
observability:
  logs:
    debug: false
    logging-to-file: true
  usage:
    usage-statistics-enabled: true
api-keys:
  openai-compatibility:
    - name: Nous
      base-url: https://inference-api.nousresearch.com/v1
`;

describe('v8 config adapter for the visual-only form', () => {
  it('flattens v8 tree into the v7 shape without leaking config-version', () => {
    const flat = flattenV8Yaml(V8_CONFIG);
    expect(flat).not.toContain('config-version');
    expect(flat).toContain('remote-management:');
    expect(flat).toContain('force-model-prefix: true');
    expect(flat).toContain('logging-to-file: true');
  });

  it('round-trips visual edits back into the v8 tree without losing fields', () => {
    const flat = flattenV8Yaml(V8_CONFIG);
    const edited = flat.replace('secret-key: OLD', 'secret-key: NEW');
    const saved = expandV8Yaml(edited, V8_CONFIG);
    expect(saved).toContain('config-version: 8');
    expect(saved).toContain('secret-key: NEW');
    expect(saved).not.toContain('secret-key: OLD');
    expect(saved).toContain('base-url: http://example.com');
    expect(saved).toContain('force-model-prefix: true');
    expect(saved).toContain('logging-to-file: true');
    expect(saved).toContain('usage-statistics-enabled: true');
    expect(saved).toContain('openai-compatibility:');
    expect(saved).not.toContain('remote-management:');
  });

  it('leaves non-v8 content untouched', () => {
    const legacy = 'port: 20128\nremote-management:\n  secret-key: x\n';
    expect(flattenV8Yaml(legacy)).toBe(legacy);
    expect(expandV8Yaml(legacy, legacy)).toBe(legacy);
  });
});
