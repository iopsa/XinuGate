import { describe, expect, test } from 'bun:test';
import { generateSecureApiKey } from '@/utils/apiKey';

describe('generateSecureApiKey', () => {
  test('uses the XinuGate prefix and keeps the key length', () => {
    const key = generateSecureApiKey();
    expect(key.startsWith('xg-')).toBeTrue();
    expect(key).toHaveLength(51);
    expect(key.slice(3)).toMatch(/^[A-Za-z0-9]{48}$/);
  });

  test('generates a different key on each call', () => {
    expect(generateSecureApiKey()).not.toBe(generateSecureApiKey());
  });
});
