import { describe, expect, test } from 'bun:test';
import { DEFAULT_VISUAL_VALUES } from '../src/types/visualConfig';
import { validateVisualServer } from '../src/features/config/visualConfigServer';

// P0-2: TLS on without a certificate/key pair bricks the next restart, so
// the UI must block the save (server-side ValidateV8Config is the second
// line of defence). File existence is NOT checked: there is no endpoint
// for it, so a wrong path still fails at the next restart.
describe('TLS validation (P0-2)', () => {
  test('TLS off with empty cert/key is fine', () => {
    const errors = validateVisualServer({
      ...DEFAULT_VISUAL_VALUES,
      tlsEnable: false,
      tlsCert: '',
      tlsKey: '',
    });
    expect(errors.tlsCert).toBeUndefined();
    expect(errors.tlsKey).toBeUndefined();
  });

  test('TLS on with empty cert/key blocks the save', () => {
    const errors = validateVisualServer({
      ...DEFAULT_VISUAL_VALUES,
      tlsEnable: true,
      tlsCert: '',
      tlsKey: '',
    });
    expect(errors.tlsCert).toBe('tls_cert_required');
    expect(errors.tlsKey).toBe('tls_key_required');
  });

  test('TLS on with only a cert still requires the key', () => {
    const errors = validateVisualServer({
      ...DEFAULT_VISUAL_VALUES,
      tlsEnable: true,
      tlsCert: '/tmp/cert.pem',
      tlsKey: '',
    });
    expect(errors.tlsCert).toBeUndefined();
    expect(errors.tlsKey).toBe('tls_key_required');
  });

  test('TLS on with cert and key passes', () => {
    const errors = validateVisualServer({
      ...DEFAULT_VISUAL_VALUES,
      tlsEnable: true,
      tlsCert: '/tmp/cert.pem',
      tlsKey: '/tmp/key.pem',
    });
    expect(errors.tlsCert).toBeUndefined();
    expect(errors.tlsKey).toBeUndefined();
  });
});
