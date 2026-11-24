/** Sub-view picker from xroute's Usage page. */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { hoverIn, hoverOut, MenuIcon, placePanelStyle } from './SectionMenu';

export function ViewSelect({
  value,
  options,
  ariaLabel = 'View',
  onChange,
}: {
  value: string;
  options: { value: string; label: string; icon?: string }[];
  ariaLabel?: string;
  onChange: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [panelStyle, setPanelStyle] = useState<CSSProperties>({});
  const current = options.find((o) => o.value === value) ?? options[0];

  const place = () => {
    if (!triggerRef.current || !panelRef.current) return;
    setPanelStyle(
      placePanelStyle(triggerRef.current.getBoundingClientRect(), panelRef.current.offsetWidth, 'right')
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

  const select = (next: string) => {
    if (next !== value) onChange(next);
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
        <MenuIcon name={current?.icon ?? 'chart'} size={18} style={{ color: '#e56a4a' }} />
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {current?.label ?? ''}
        </span>
        <MenuIcon name="expand_more" size={16} style={{ color: 'var(--text-muted)' }} />
      </button>

      {open ? (
        <div
          ref={panelRef}
          role="listbox"
          aria-label={ariaLabel}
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
          {options.map((o) => (
            <button
              key={o.value}
              type="button"
              role="option"
              aria-selected={value === o.value}
              onClick={() => select(o.value)}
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
                <MenuIcon name={o.icon ?? 'chart'} size={18} style={{ color: 'var(--text-muted)' }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {o.label}
                </span>
              </span>
              {value === o.value ? <MenuIcon name="check" size={16} style={{ color: '#e56a4a' }} /> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
