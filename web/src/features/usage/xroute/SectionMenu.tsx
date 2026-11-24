/** Section picker from xroute's Usage page, with shared menu helpers. */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { USAGE_SECTIONS, type UsageSection } from './usagePanel';

/** Material Symbols glyphs as inline paths (the symbol font is not bundled). */
const ICON_PATHS: Record<string, string> = {
  add: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z',
  remove: 'M19 13H5v-2h14v2z',
  crop_free: 'M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z',
  expand_more: 'M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z',
  expand_less: 'M12 8l6 6-1.41 1.41L12 10.83l-4.59 4.58L6 14l6-6z',
  check: 'M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z',
  chart: 'M5 9.2h3V19H5V9.2zm3.5-4.2h3v14h-3V5zM12.5 11h3v8h-3v-8z',
  list: 'M3 13h2v-2H3v2zm0 4h2v-2H3v2zm0-8h2V7H3v2zm4 4h14v-2H7v2zm0 4h14v-2H7v2zm0-8v2h14V7H7z',
  cached:
    'M19 8l-4 4h3a6 6 0 0 1-9.8 4.7l-1.4 1.4A8 8 0 0 0 22 12h3l-4-4zM6 12a6 6 0 0 1 9.8-4.7l1.4-1.4A8 8 0 0 0 2 12h3l-4 4 4 4 4-4H6z',
  compress: 'M4 9h16v2H4V9zm0 4h16v2H4v-2z',
  account_tree:
    'M12 2a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM5 11a3 3 0 1 0 0 6 3 3 0 0 0 0-6zm14 0a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM11 9v3H7v3l-2-2V9h6zm2 0h6v4l-2 2v-3h-4V9z',
  check_circle:
    'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z',
  cancel:
    'M12 2C6.47 2 2 6.47 2 12s4.47 10 10 10 10-4.47 10-10S17.53 2 12 2zm5 13.59L15.59 17 12 13.41 8.41 17 7 15.59 10.59 12 7 8.41 8.41 7 12 10.59 15.59 7 17 8.41 13.41 12 17 15.59z',
  progress_activity: 'M12 4a8 8 0 1 0 8 8h-2a6 6 0 1 1-6-6V4z',
  radio_button_unchecked:
    'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8z',
  south: 'M19 12l-1.41-1.41L13 15.17V4h-2v11.17l-4.59-4.58L5 12l7 7 7-7z',
};

export function MenuIcon({
  name,
  size = 18,
  className,
  style,
}: {
  name: string;
  size?: number;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="currentColor"
      aria-hidden="true"
      className={className}
      style={{ flex: 'none', display: 'block', ...style }}
    >
      <path d={ICON_PATHS[name] ?? ICON_PATHS.chart} />
    </svg>
  );
}

/** Mirrors xroute's lib/ui/menuPosition: fixed, clamped and flipped panels. */
export function placePanelStyle(
  rect: DOMRect,
  panelWidth: number,
  align: 'left' | 'right',
  minWidth?: string
): CSSProperties {
  const gutter = 8;
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const width = Math.min(Math.max(panelWidth, 1), Math.max(0, viewportWidth - gutter * 2));
  const anchored = align === 'right' ? rect.right - width : rect.left;
  const left = Math.min(
    Math.max(anchored, gutter),
    Math.max(gutter, viewportWidth - width - gutter)
  );
  const spaceBelow = viewportHeight - rect.bottom;
  const flip = spaceBelow < 240 && rect.top > spaceBelow;
  const maxWidth = `${Math.max(0, viewportWidth - gutter * 2)}px`;
  return {
    left: Math.round(left),
    ...(flip
      ? { bottom: Math.round(viewportHeight - rect.top + 4) }
      : { top: Math.round(rect.bottom + 4) }),
    maxWidth,
    ...(minWidth ? { minWidth: `min(${minWidth}, ${maxWidth})` } : {}),
  };
}

export function hoverIn(event: ReactMouseEvent<HTMLElement>): void {
  event.currentTarget.style.background = 'var(--bg-tertiary)';
}

export function hoverOut(event: ReactMouseEvent<HTMLElement>): void {
  event.currentTarget.style.background = 'transparent';
}

export function SectionMenu({
  section,
  onSectionChange,
}: {
  section: UsageSection;
  onSectionChange: (s: UsageSection) => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [panelStyle, setPanelStyle] = useState<CSSProperties>({});
  const current = USAGE_SECTIONS.find((s) => s.value === section) ?? USAGE_SECTIONS[0];

  const place = () => {
    if (!triggerRef.current || !panelRef.current) return;
    setPanelStyle(
      placePanelStyle(
        triggerRef.current.getBoundingClientRect(),
        panelRef.current.offsetWidth,
        'left',
        '15rem'
      )
    );
  };

  useEffect(() => {
    if (!open) return;
    const handleDocClick = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!triggerRef.current?.contains(target) && !panelRef.current?.contains(target)) {
        setOpen(false);
      }
    };
    const onKeydown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }
      if (e.key === 'Tab') setOpen(false);
    };
    const reposition = () => place();
    document.addEventListener('click', handleDocClick);
    document.addEventListener('keydown', onKeydown);
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      document.removeEventListener('click', handleDocClick);
      document.removeEventListener('keydown', onKeydown);
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (open) place();
  }, [open]);

  const select = (next: UsageSection) => {
    if (next !== section) onSectionChange(next);
    setOpen(false);
  };

  return (
    <div style={{ position: 'relative', flexShrink: 0 }}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        onMouseEnter={hoverIn}
        onMouseLeave={hoverOut}
        style={{
          display: 'inline-flex',
          maxWidth: '100%',
          alignItems: 'center',
          gap: 8,
          borderRadius: 12,
          border: '1px solid var(--border-color)',
          background: 'var(--bg-primary)',
          padding: '6px 12px',
          fontSize: 13,
          fontWeight: 500,
          color: 'var(--text-primary)',
          boxShadow: 'var(--shadow, 0 1px 3px rgba(0,0,0,.2))',
          cursor: 'pointer',
          transition: 'background-color 120ms ease',
        }}
      >
        <MenuIcon name={current.icon} size={18} style={{ color: '#e56a4a' }} />
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {current.label}
        </span>
        <MenuIcon name="expand_more" size={16} style={{ color: 'var(--text-muted)' }} />
      </button>

      {open ? (
        <div
          ref={panelRef}
          role="listbox"
          aria-label="Usage section"
          tabIndex={-1}
          style={{
            position: 'fixed',
            zIndex: 50,
            borderRadius: 12,
            border: '1px solid var(--border-color)',
            background: 'var(--bg-primary)',
            padding: 6,
            boxShadow: 'var(--shadow-lg, 0 14px 30px rgba(0,0,0,.4))',
            ...panelStyle,
          }}
        >
          {USAGE_SECTIONS.map((s) => (
            <button
              key={s.value}
              type="button"
              role="option"
              aria-selected={section === s.value}
              onClick={() => select(s.value)}
              onMouseEnter={hoverIn}
              onMouseLeave={hoverOut}
              style={{
                display: 'flex',
                width: '100%',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                borderRadius: 8,
                padding: '8px 12px',
                textAlign: 'left',
                fontSize: 13,
                color: 'var(--text-primary)',
                background: 'transparent',
                border: 0,
                cursor: 'pointer',
              }}
            >
              <span style={{ display: 'flex', minWidth: 0, alignItems: 'center', gap: 8 }}>
                <MenuIcon name={s.icon} size={18} style={{ color: 'var(--text-muted)' }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {s.label}
                </span>
              </span>
              {section === s.value ? <MenuIcon name="check" size={16} style={{ color: '#e56a4a' }} /> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
