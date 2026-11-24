import { describe, expect, test } from 'bun:test';
import {
  applyLockedPaths,
  buildUnifiedDiff,
  countDiffChanges,
  FALLBACK_OWNERSHIP,
  fieldsFromOwnership,
  fromDisplayValue,
  getPath,
  HYBRID_FIELDS,
  parseYamlDocument,
  parseYamlDocumentStrict,
  resolveFieldOwner,
  setPath,
  toDisplayValue,
} from '@/features/config/hybrid';

describe('hybrid config helpers', () => {
  test('path helpers read and write nested YAML values', () => {
    const doc = { routing: { retry: { 'request-retry': 3 } } };
    expect(getPath(doc, 'routing.retry.request-retry')).toBe(3);
    setPath(doc, 'routing.retry.request-retry', 5);
    setPath(doc, 'server.tls.enable', true);
    expect(getPath(doc, 'routing.retry.request-retry')).toBe(5);
    expect(getPath(doc, 'server.tls.enable')).toBe(true);
  });

  test('field ownership is derived from the backend metadata', () => {
    const requestRetry = HYBRID_FIELDS.find((field) => field.id === 'routing-retry-request-retry');
    const panelRepo = HYBRID_FIELDS.find((field) => field.id === 'management-panel-repository');
    const host = HYBRID_FIELDS.find((field) => field.id === 'server-host');
    expect(requestRetry && resolveFieldOwner(requestRetry, FALLBACK_OWNERSHIP)).toEqual({
      owner: 'sqlite',
      key: 'request_retry',
    });
    expect(panelRepo && resolveFieldOwner(panelRepo, FALLBACK_OWNERSHIP)).toEqual({ owner: 'yaml' });
    expect(host && resolveFieldOwner(host, FALLBACK_OWNERSHIP)).toEqual({ owner: 'yaml' });
  });

  test('document saves restore SQLite, ENV and hidden paths from the server', () => {
    const draft = {
      management: {
        'allow-remote': true,
        'panel-github-repository': 'https://example.com/fork',
        'secret-key': 'tampered',
      },
      observability: { logs: { debug: true } },
    };
    const server = {
      management: {
        'allow-remote': false,
        'panel-github-repository': 'https://example.com/old',
        'secret-key': 'server-hash',
      },
      observability: { logs: { debug: false } },
    };
    const safe = applyLockedPaths(draft, server, FALLBACK_OWNERSHIP);
    expect(getPath(safe, 'management.allow-remote')).toBe(false);
    expect(getPath(safe, 'observability.logs.debug')).toBe(false);
    expect(getPath(safe, 'management.secret-key')).toBe('server-hash');
    expect(getPath(safe, 'management.panel-github-repository')).toBe('https://example.com/fork');
    expect(getPath(draft, 'management.allow-remote')).toBe(true);
  });

  test('schema fields come from ownership with curated overrides', () => {
    const fields = fieldsFromOwnership({
      ...FALLBACK_OWNERSHIP,
      fields: [
        {
          path: 'observability.logs.debug',
          type: 'bool',
          label: 'Debug',
          tab: 'logging',
          group: 'Logging',
        },
        {
          path: 'server.custom-field',
          type: 'text',
          label: 'Custom Field',
          tab: 'common',
          group: 'Server',
        },
      ],
    });
    expect(fields).toHaveLength(2);
    expect(fields[0].id).toBe('observability-logs-debug');
    expect(fields[0].type).toBe('bool');
    expect(fields[1].id).toBe('server-custom-field');
  });

  test('invalid source YAML is rejected instead of becoming an empty document', () => {
    expect(parseYamlDocument('x: [')).toEqual({});
    expect(() => parseYamlDocumentStrict('x: [')).toThrow();
    expect(parseYamlDocumentStrict('x: 1')).toEqual({ x: 1 });
  });

  test('display values round-trip for bool, number and text fields', () => {
    expect(toDisplayValue(true, 'bool')).toBe('true');
    expect(toDisplayValue(['a', 'b'], 'text')).toBe('a, b');
    expect(fromDisplayValue('true', 'bool')).toBe(true);
    expect(fromDisplayValue('7', 'number')).toBe(7);
    expect(fromDisplayValue('abc', 'text')).toBe('abc');
  });

  test('unified diff reports additions and deletions', () => {
    const lines = buildUnifiedDiff('a\nb\nc\n', 'a\nx\nc\n');
    const changes = countDiffChanges(lines);
    expect(changes).toEqual({ additions: 1, deletions: 1 });
    expect(lines.some((line) => line.type === 'add' && line.text === 'x')).toBe(true);
    expect(lines.some((line) => line.type === 'remove' && line.text === 'b')).toBe(true);
  });
});
