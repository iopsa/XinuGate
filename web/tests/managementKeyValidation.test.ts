import { describe, expect, test } from 'bun:test';
import { DEFAULT_VISUAL_VALUES } from '../src/types/visualConfig';
import { validateVisualServer } from '../src/features/config/visualConfigServer';

// P0-3: a new management key must be typed twice. Empty means "keep the
// current key" and needs no confirmation; a mismatch blocks the save.
describe('management key confirmation (P0-3)', () => {
  test('empty key needs no confirmation', () => {
    const errors = validateVisualServer({
      ...DEFAULT_VISUAL_VALUES,
      rmSecretKey: '',
      rmSecretKeyConfirm: '',
    });
    expect(errors.rmSecretKeyConfirm).toBeUndefined();
  });

  test('typed key without confirmation blocks the save', () => {
    const errors = validateVisualServer({
      ...DEFAULT_VISUAL_VALUES,
      rmSecretKey: 'new-key-123',
      rmSecretKeyConfirm: '',
    });
    expect(errors.rmSecretKeyConfirm).toBe('management_key_mismatch');
  });

  test('typed key with a different confirmation blocks the save', () => {
    const errors = validateVisualServer({
      ...DEFAULT_VISUAL_VALUES,
      rmSecretKey: 'new-key-123',
      rmSecretKeyConfirm: 'new-key-124',
    });
    expect(errors.rmSecretKeyConfirm).toBe('management_key_mismatch');
  });

  test('typed key with matching confirmation passes', () => {
    const errors = validateVisualServer({
      ...DEFAULT_VISUAL_VALUES,
      rmSecretKey: 'new-key-123',
      rmSecretKeyConfirm: 'new-key-123',
    });
    expect(errors.rmSecretKeyConfirm).toBeUndefined();
  });

  test('whitespace-only key counts as empty', () => {
    const errors = validateVisualServer({
      ...DEFAULT_VISUAL_VALUES,
      rmSecretKey: '   ',
      rmSecretKeyConfirm: '',
    });
    expect(errors.rmSecretKeyConfirm).toBeUndefined();
  });
});
