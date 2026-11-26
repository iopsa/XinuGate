import { useLayoutEffect } from 'react';

/**
 * Keeps the mobile nav drawer glued to the *visible* bottom edge of the
 * screen while it is open.
 *
 * Why this exists: on Chrome Android the layout viewport is only updated
 * after the toolbar show/hide animation finishes, so a drawer sized from
 * the layout viewport (100dvh, or top:0 + bottom:0) keeps the height of
 * the *previous* toolbar state until layout catches up — the Logout /
 * theme buttons then sit too high (gap below the drawer) or too low
 * (footer cut off) for a moment. `visualViewport.height`, by contrast,
 * changes *during* the animation, so driving the drawer height from it
 * makes the bottom block track the edge the user actually sees.
 *
 * The drawer height is published as the `--drawer-vh` CSS variable on
 * `<html>`; the mobile `.sidebar` rule consumes it as
 * `height: var(--drawer-vh, auto)` (fallback `auto` = today's stretch
 * behaviour when JS is off or the hook is inactive).
 */

export const DRAWER_VH_CSS_VAR = '--drawer-vh';

/**
 * Largest visual-viewport shrink (vs the layout viewport) that is still
 * plausibly a browser toolbar. Chrome's toolbar is ~56dp; 160px leaves
 * room for denser displays while staying far below a virtual keyboard,
 * which typically takes 250px or more. Anything beyond this is treated
 * as a keyboard (or another overlay) and the drawer is left alone.
 */
export const VISUAL_VIEWPORT_MAX_TOOLBAR_DELTA_PX = 160;

/** Pinch-zoom tolerance: the scale is 1 when the user is not zooming. */
const ZOOM_SCALE_EPSILON = 0.01;

/**
 * Pure decision: should the drawer follow this visual-viewport height?
 * Kept pure (and exported) so it can be unit-tested without a DOM.
 *
 * - Zoomed in/out (`scale` away from 1): ignore — the visible area is a
 *   zoomed window, not the drawer height.
 * - Visual viewport far shorter than the layout viewport: ignore — that
 *   is a virtual keyboard (or another overlay), and the drawer must not
 *   squash itself to the strip above the keyboard.
 * - Otherwise (toolbar showing/hiding, rotation, plain resize): follow.
 */
export function shouldFollowVisualViewportHeight(
  scale: number,
  visualHeight: number,
  innerHeight: number
): boolean {
  if (!Number.isFinite(scale) || !Number.isFinite(visualHeight) || !Number.isFinite(innerHeight)) {
    return false;
  }
  if (Math.abs(scale - 1) > ZOOM_SCALE_EPSILON) {
    return false;
  }
  if (visualHeight < innerHeight - VISUAL_VIEWPORT_MAX_TOOLBAR_DELTA_PX) {
    return false;
  }
  return true;
}

/**
 * While `active` (mobile drawer open), mirror `visualViewport.height`
 * into `--drawer-vh`, throttled through `requestAnimationFrame` so a
 * toolbar animation updates the drawer once per frame at most.
 *
 * Only the `resize` event is needed: scrolling changes
 * `visualViewport.offsetTop`, never its height, and the drawer is
 * `position: fixed`, so page scroll cannot move it. The variable is
 * removed again when the drawer closes or the component unmounts.
 */
export function useDrawerVisualViewportHeight(active: boolean): void {
  useLayoutEffect(() => {
    if (!active || typeof window === 'undefined') {
      return;
    }

    const visualViewport = window.visualViewport;
    if (!visualViewport) {
      return;
    }

    let rafId = 0;
    let scheduled = false;

    const apply = () => {
      scheduled = false;
      if (
        shouldFollowVisualViewportHeight(
          visualViewport.scale,
          visualViewport.height,
          window.innerHeight
        )
      ) {
        document.documentElement.style.setProperty(DRAWER_VH_CSS_VAR, `${visualViewport.height}px`);
      }
    };

    const schedule = () => {
      if (scheduled) {
        return;
      }
      scheduled = true;
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(apply);
      } else {
        apply();
      }
    };

    // Set immediately so the drawer is correct the moment it opens, then
    // track the toolbar animation frame by frame.
    apply();
    visualViewport.addEventListener('resize', schedule);
    window.addEventListener('resize', schedule);

    return () => {
      cancelAnimationFrame(rafId);
      visualViewport.removeEventListener('resize', schedule);
      window.removeEventListener('resize', schedule);
      document.documentElement.style.removeProperty(DRAWER_VH_CSS_VAR);
    };
  }, [active]);
}
