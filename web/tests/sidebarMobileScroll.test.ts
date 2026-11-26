import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const scssSource = readFileSync(new URL('../src/styles/layout.scss', import.meta.url), 'utf8');
const layoutSource = readFileSync(
  new URL('../src/components/layout/MainLayout.tsx', import.meta.url),
  'utf8'
);

// Structural guards in the style of loginMobileLayout.test.ts: bun's harness
// has no DOM, so the drawer's scroll containment is pinned at the source
// level. The runtime behaviour itself is verified against staging (drawer
// open at 375x560, nav scrolled, theme button unmoved), not here.
describe('Sidebar drawer: bottom block stays put on mobile', () => {
  test('the mobile drawer never scrolls as a whole', () => {
    // The mobile .sidebar block (inside the $breakpoint-mobile media
    // query) pins overflow hidden; only the nav list scrolls.
    const mobileSidebar = scssSource.match(
      /@media \(max-width: \$breakpoint-mobile\) \{[\s\S]*?\.sidebar \{[\s\S]*?overflow: hidden;/
    );
    expect(mobileSidebar).not.toBeNull();
  });

  test('only the nav list scrolls inside the mobile drawer', () => {
    expect(scssSource).toContain(`    .nav-section {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;`);
  });

  test('the bottom block cannot shrink away when the nav list is long', () => {
    expect(scssSource).toContain(`    .sidebar-actions,
    .sidebar-footer {
      flex-shrink: 0;
    }`);
  });

  test('no TSX change: the nav-section wrapper and actions already exist', () => {
    expect(layoutSource).toContain('nav-section');
    expect(layoutSource).toContain('sidebar-actions');
    expect(layoutSource).toContain('sidebar-footer');
  });
});
