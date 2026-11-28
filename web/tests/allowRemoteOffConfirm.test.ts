import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  isLoopbackHostname,
  isRemoteConnection,
  shouldConfirmAllowRemoteOff,
} from '../src/features/config/remoteSafety';

const sectionSource = readFileSync(
  new URL('../src/features/config/components/sections/SectionConnectivity.tsx', import.meta.url),
  'utf8'
);
const en = JSON.parse(
  readFileSync(new URL('../src/i18n/locales/en.json', import.meta.url), 'utf8')
);

// P0-5: turning "Allow Remote Access" OFF from a remote host locks this
// browser out at once (403). Detection mirrors the backend: the backend
// calls a client local only for 127.0.0.1/::1, and the browser reaches the
// gateway through apiBase, so apiBase's hostname is the signal.
describe('remote client detection (P0-5)', () => {
  test('loopback hostnames are local', () => {
    expect(isLoopbackHostname('localhost')).toBe(true);
    expect(isLoopbackHostname('127.0.0.1')).toBe(true);
    expect(isLoopbackHostname('::1')).toBe(true);
    expect(isLoopbackHostname('[::1]')).toBe(true);
    expect(isLoopbackHostname('0.0.0.0')).toBe(true);
    expect(isLoopbackHostname('LOCALHOST')).toBe(true);
  });

  test('anything else is not loopback', () => {
    expect(isLoopbackHostname('192.168.1.10')).toBe(false);
    expect(isLoopbackHostname('su.sindex.my.id')).toBe(false);
    expect(isLoopbackHostname('')).toBe(false);
  });

  test('apiBase hostname decides; location is only a same-origin fallback', () => {
    expect(isRemoteConnection('http://localhost:20128', 'localhost')).toBe(false);
    expect(isRemoteConnection('http://127.0.0.1:20128', 'localhost')).toBe(false);
    expect(isRemoteConnection('http://[::1]:20128', 'localhost')).toBe(false);
    expect(isRemoteConnection('localhost:20128', 'localhost')).toBe(false);
    expect(isRemoteConnection('https://su.sindex.my.id', 'su.sindex.my.id')).toBe(true);
    expect(isRemoteConnection('http://192.168.1.10:20128', '192.168.1.10')).toBe(true);
    expect(isRemoteConnection('', 'localhost')).toBe(false);
    expect(isRemoteConnection('', 'example.com')).toBe(true);
    expect(isRemoteConnection('', '')).toBe(true);
  });

  test('confirm only when switching remote access off from a remote host', () => {
    expect(shouldConfirmAllowRemoteOff(true, false, true)).toBe(true);
    expect(shouldConfirmAllowRemoteOff(true, false, false)).toBe(false);
    expect(shouldConfirmAllowRemoteOff(false, true, true)).toBe(false);
    expect(shouldConfirmAllowRemoteOff(true, true, true)).toBe(false);
    expect(shouldConfirmAllowRemoteOff(false, false, true)).toBe(false);
  });

  test('the toggle routes through the confirmation handler', () => {
    expect(sectionSource).toContain('handleAllowRemoteChange');
    expect(sectionSource).toContain('shouldConfirmAllowRemoteOff');
    expect(sectionSource).toContain('isRemoteConnection');
  });

  test('the dialog copy warns about the immediate lockout', () => {
    const remote = en.config_management.visual.sections.remote;
    expect(remote.allow_remote_off_confirm_title).toBe('Turn off remote access?');
    expect(remote.allow_remote_off_confirm_message).toContain('403');
    expect(remote.allow_remote_off_confirm_message).toContain('remote host');
    expect(remote.allow_remote_off_confirm).toBe('Turn off remote access');
  });
});
