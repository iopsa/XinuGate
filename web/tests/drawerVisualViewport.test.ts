import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  DRAWER_VH_CSS_VAR,
  VISUAL_VIEWPORT_MAX_TOOLBAR_DELTA_PX,
  shouldFollowVisualViewportHeight,
} from '../src/hooks/useDrawerVisualViewportHeight';

const scssSource = readFileSync(new URL('../src/styles/layout.scss', import.meta.url), 'utf8');
const hookSource = readFileSync(
  new URL('../src/hooks/useDrawerVisualViewportHeight.ts', import.meta.url),
  'utf8'
);
const layoutSource = readFileSync(
  new URL('../src/components/layout/MainLayout.tsx', import.meta.url),
  'utf8'
);

// The drawer must track the *visible* bottom edge while it is open:
// Chrome Android only updates the layout viewport after the toolbar
// animation finishes, so a drawer sized from it keeps the previous
// toolbar state's height. visualViewport.height changes during the
// animation, which is what this hook follows.
describe('shouldFollowVisualViewportHeight (pure guard)', () => {
  test('follows the toolbar band: small shrinks and grows alike', () => {
    // Toolbar hiding: visual viewport already taller than the stale layout one.
    expect(shouldFollowVisualViewportHeight(1, 740, 667)).toBe(true);
    // Toolbar showing: visual viewport already shorter than the stale one.
    expect(shouldFollowVisualViewportHeight(1, 667, 740)).toBe(true);
    // At rest, both viewports agree.
    expect(shouldFollowVisualViewportHeight(1, 667, 667)).toBe(true);
    // Rotation to a taller viewport.
    expect(shouldFollowVisualViewportHeight(1, 800, 667)).toBe(true);
  });

  test('ignores pinch-zoom: a zoomed window is not the drawer height', () => {
    expect(shouldFollowVisualViewportHeight(1.5, 400, 667)).toBe(false);
    expect(shouldFollowVisualViewportHeight(0.5, 1200, 667)).toBe(false);
    expect(shouldFollowVisualViewportHeight(2, 740, 667)).toBe(false);
  });

  test('ignores the virtual keyboard: it shrinks the viewport far more than any toolbar', () => {
    // Keyboard open: ~300px visible of a 667px layout viewport.
    expect(shouldFollowVisualViewportHeight(1, 300, 667)).toBe(false);
    // Landscape phone, keyboard open: ~150px of 360px.
    expect(shouldFollowVisualViewportHeight(1, 150, 360)).toBe(false);
    // Exactly at the guard boundary: still a toolbar, still followed.
    expect(
      shouldFollowVisualViewportHeight(1, 667 - VISUAL_VIEWPORT_MAX_TOOLBAR_DELTA_PX, 667)
    ).toBe(true);
    // One pixel past it: treated as a keyboard, ignored.
    expect(
      shouldFollowVisualViewportHeight(1, 667 - VISUAL_VIEWPORT_MAX_TOOLBAR_DELTA_PX - 1, 667)
    ).toBe(false);
  });

  test('rejects non-finite inputs instead of publishing a broken height', () => {
    expect(shouldFollowVisualViewportHeight(1, Number.NaN, 667)).toBe(false);
    expect(shouldFollowVisualViewportHeight(1, 667, Number.NaN)).toBe(false);
    expect(shouldFollowVisualViewportHeight(Number.NaN, 667, 667)).toBe(false);
    expect(shouldFollowVisualViewportHeight(1, Number.POSITIVE_INFINITY, 667)).toBe(false);
  });
});

describe('useDrawerVisualViewportHeight wiring (structural)', () => {
  test('listens to visualViewport resize, throttled through requestAnimationFrame', () => {
    expect(hookSource).toContain("visualViewport.addEventListener('resize', schedule)");
    expect(hookSource).toContain('requestAnimationFrame(apply)');
    expect(hookSource).toContain("window.addEventListener('resize', schedule)");
  });

  test('publishes the height as a CSS variable and removes it on cleanup', () => {
    expect(hookSource).toContain('setProperty(');
    expect(hookSource).toContain(DRAWER_VH_CSS_VAR);
    expect(hookSource).toContain('removeProperty(DRAWER_VH_CSS_VAR)');
    expect(hookSource).toContain("visualViewport.removeEventListener('resize', schedule)");
    expect(hookSource).toContain("window.removeEventListener('resize', schedule)");
  });

  test('does nothing without a visualViewport (older browsers) and only when active', () => {
    expect(hookSource).toContain('if (!visualViewport)');
    expect(hookSource).toContain('if (!active');
  });

  test('the mobile drawer consumes the variable with an auto fallback', () => {
    expect(scssSource).toContain('height: var(--drawer-vh, auto);');
  });

  test('MainLayout wires the hook to the open mobile drawer only', () => {
    expect(layoutSource).toContain(
      "import { useDrawerVisualViewportHeight } from '@/hooks/useDrawerVisualViewportHeight';"
    );
    expect(layoutSource).toContain("useMediaQuery('(max-width: 768px)')");
    expect(layoutSource).toContain(
      'useDrawerVisualViewportHeight(sidebarOpen && isMobileViewport);'
    );
  });
});
