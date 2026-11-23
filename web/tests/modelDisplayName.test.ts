import { describe, expect, test } from 'bun:test';
import {
  modelDisplayName,
  modelDisplayNameWithVendor,
  modelRoot,
  resolveModelDisplayName,
} from '../src/utils/models';

describe('modelDisplayName', () => {
  test('derives readable labels from raw identifiers', () => {
    const cases: Array<[string, string]> = [
      ['reflection/beam-1.0-501b-a23b:free', 'Beam 1.0'],
      ['upstage/solar-mini4:free', 'Solar Mini4'],
      ['meituan/longcat-2.5:free', 'Longcat 2.5'],
      ['stealth/crouton-alpha', 'Crouton Alpha'],
      ['vendor/example-beta', 'Example Beta'],
      ['qwen/qwen3-coder-480b-a35b:free', 'Qwen 3 Coder'],
      ['gpt-4o', 'GPT-4o'],
      ['openai/gpt-4o', 'GPT-4o'],
      ['claude-sonnet-4-6', 'Claude Sonnet 4.6'],
      ['gemini-2.5-flash', 'Gemini 2.5 Flash'],
      ['kimi-k3', 'Kimi K3'],
      ['a3f5c9d1', 'a3f5c9d1'],
    ];
    for (const [input, want] of cases) {
      expect(modelDisplayName(input)).toBe(want);
    }
  });

  test('keeps the vendor prefix when requested', () => {
    expect(modelDisplayNameWithVendor('nous/stepfun/step-3.7-flash:free')).toBe(
      'nous/Step 3.7 Flash'
    );
    expect(modelDisplayNameWithVendor('nous/stealth/crouton-alpha')).toBe('nous/Crouton Alpha');
    expect(modelDisplayNameWithVendor('nous/stealth/crouton-beta')).toBe('nous/Crouton Beta');
    expect(modelDisplayNameWithVendor('gpt-4o')).toBe('GPT-4o');
  });

  test('strips vendor prefixes', () => {
    expect(modelRoot('upstage/solar-mini4:free')).toBe('solar-mini4:free');
    expect(modelRoot('gpt-4o')).toBe('gpt-4o');
    expect(modelRoot('models/gemini-2.5-pro')).toBe('gemini-2.5-pro');
    expect(modelRoot('')).toBe('');
  });
});

describe('resolveModelDisplayName', () => {
  test('prefers an explicit label over the automatic one', () => {
    expect(resolveModelDisplayName('upstage/solar-mini4:free', 'Upstage Solar')).toBe(
      'Upstage Solar'
    );
  });

  test('replaces a fallback that merely repeats the identifier', () => {
    expect(resolveModelDisplayName('grok-latest', 'grok-latest')).toBe('Grok');
  });

  test('appends the thinking level suffix when missing', () => {
    expect(resolveModelDisplayName('gemini-3.7-flash-high', 'Gemini 3.7 Flash')).toBe(
      'Gemini 3.7 Flash (High)'
    );
  });
});
