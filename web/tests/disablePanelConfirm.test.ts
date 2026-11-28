import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { shouldConfirmDisableControlPanel } from '../src/features/config/remoteSafety';

const sectionSource = readFileSync(
  new URL('../src/features/config/components/sections/SectionConnectivity.tsx', import.meta.url),
  'utf8'
);
const en = JSON.parse(
  readFileSync(new URL('../src/i18n/locales/en.json', import.meta.url), 'utf8')
);

// P0-4: turning "Disable Control Panel" on hides the panel itself, so the
// toggle must ask first and must not change when the dialog is cancelled.
describe('disable control panel confirmation (P0-4)', () => {
  test('confirm only when switching the panel off', () => {
    expect(shouldConfirmDisableControlPanel(false, true)).toBe(true);
    expect(shouldConfirmDisableControlPanel(true, true)).toBe(false);
    expect(shouldConfirmDisableControlPanel(true, false)).toBe(false);
    expect(shouldConfirmDisableControlPanel(false, false)).toBe(false);
  });

  test('the toggle routes through the confirmation handler', () => {
    expect(sectionSource).toContain('handleDisableControlPanelChange');
    expect(sectionSource).toContain('shouldConfirmDisableControlPanel');
    expect(sectionSource).toContain('showConfirmation');
  });

  test('the dialog copy explains the API/SSH-only recovery', () => {
    const remote = en.config_management.visual.sections.remote;
    expect(remote.disable_panel_confirm_title).toBe('Disable the control panel?');
    expect(remote.disable_panel_confirm_message).toContain('API or SSH');
    expect(remote.disable_panel_confirm).toBe('Disable panel');
  });
});
