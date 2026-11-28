import { describe, expect, test } from 'bun:test';
import {
  RESTART_REQUIRED_FIELDS,
  hasRestartRequiredChange,
  isRestartRequiredField,
  restartRequiredChangedFields,
} from '../src/features/config/restartRequired';

// P0-1: only the fields whose values are read once at gateway startup
// (listener address, TLS listener, commercial-mode middleware wiring)
// require a restart. Everything else is applied by the config reload path.
describe('restart-required fields (P0-1 audit)', () => {
  test('host, port, TLS enable and commercial mode require a restart', () => {
    expect([...RESTART_REQUIRED_FIELDS].sort()).toEqual([
      'commercialMode',
      'host',
      'port',
      'tlsEnable',
    ]);
  });

  test('TLS cert/key rotation does NOT require a restart', () => {
    expect(isRestartRequiredField('tlsCert')).toBe(false);
    expect(isRestartRequiredField('tlsKey')).toBe(false);
  });

  test('trusted proxies, debug and allow-remote do NOT require a restart', () => {
    expect(isRestartRequiredField('trustedProxies')).toBe(false);
    expect(isRestartRequiredField('debug')).toBe(false);
    expect(isRestartRequiredField('rmAllowRemote')).toBe(false);
    expect(isRestartRequiredField('rmDisableControlPanel')).toBe(false);
    expect(isRestartRequiredField('rmSecretKey')).toBe(false);
  });

  test('hasRestartRequiredChange detects a dirty restart field', () => {
    expect(hasRestartRequiredChange(new Set(['debug', 'port']))).toBe(true);
    expect(hasRestartRequiredChange(new Set(['debug', 'proxyUrl']))).toBe(false);
    expect(hasRestartRequiredChange(new Set())).toBe(false);
  });

  test('restartRequiredChangedFields lists only the restart fields', () => {
    expect(restartRequiredChangedFields(new Set(['host', 'debug', 'tlsEnable']))).toEqual([
      'host',
      'tlsEnable',
    ]);
  });
});
