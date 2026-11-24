/** Time-window picker from xroute's Usage page. */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { normalizeCustomPeriod, PERIODS, periodLabel } from './types';
import { hoverIn, hoverOut, MenuIcon, placePanelStyle } from './SectionMenu';

export function PeriodSelect({
  value,
  busy = false,
  onChange,
}: {
  value: string;
  busy?: boolean;
  onChange: (p: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [customInput, setCustomInput] = useState('');
  const [customError, setCustomError] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [panelStyle, setPanelStyle] = useState<CSSProperties>({});
  const selectedLabel = periodLabel(value);
  const isPreset = PERIODS.some((o) => o.value === value);

  const place = () => {
    if (!triggerRef.current || !panelRef.current) return;
    setPanelStyle(
      placePanelStyle(
        triggerRef.current.getBoundingClientRect(),
        panelRef.current.offsetWidth,
        'right',
        '16rem'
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

  const select = (next: string) => {
    onChange(next);
    setOpen(false);
    setCustomError('');
  };

  const applyCustom = () => {
    const normalized = normalizeCustomPeriod(customInput);
    if (!normalized) {
      setCustomError('Enter a number of days or hours, like 14d or 12h.');
      return;
    }
    select(normalized);
  };

  return (
    <div
      style={{
        position: 'relative',
        display: 'flex',
        width: '100%',
        alignItems: 'center',
        gap: 6,
      }}
    >
      <style>{`@keyframes xg-period-ping{75%,100%{transform:scale(2);opacity:0}}
.xg-period-ping{animation:xg-period-ping 1s cubic-bezier(0,0,.2,1) infinite}`}</style>
      <button
        ref={triggerRef}
        type="button"
        disabled={busy}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        onMouseEnter={hoverIn}
        onMouseLeave={hoverOut}
        style={{
          display: 'inline-flex',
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
          opacity: busy ? 0.5 : 1,
        }}
      >
        <span>{selectedLabel}</span>
        {!isPreset ? (
          <span
            style={{
              borderRadius: 6,
              background: 'var(--bg-tertiary)',
              padding: '2px 6px',
              fontFamily: 'var(--font-mono, ui-monospace, monospace)',
              fontSize: 10,
              color: 'var(--text-muted)',
            }}
          >
            {value}
          </span>
        ) : null}
        <MenuIcon
          name={open ? 'expand_less' : 'expand_more'}
          size={16}
          style={{ color: 'var(--text-muted)' }}
        />
      </button>

      {open ? (
        <div
          ref={panelRef}
          role="listbox"
          aria-label="Time window"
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
          {PERIODS.map((o) => (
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
              <span>{o.label}</span>
              {value === o.value ? <MenuIcon name="check" size={16} style={{ color: '#e56a4a' }} /> : null}
            </button>
          ))}

          <div
            style={{
              marginTop: 4,
              borderTop: '1px solid var(--border-color)',
              padding: '8px 12px 4px',
            }}
          >
            <label htmlFor="custom-period" style={{ fontSize: 11, fontWeight: 500, color: 'var(--text-muted)' }}>
              Custom window
            </label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6 }}>
              <input
                id="custom-period"
                type="text"
                placeholder="14d"
                value={customInput}
                onChange={(e) => {
                  setCustomInput(e.target.value);
                  if (customError) setCustomError('');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') applyCustom();
                }}
                aria-describedby={customError ? 'period-custom-error' : undefined}
                aria-invalid={customError ? 'true' : undefined}
                style={{
                  minWidth: 0,
                  flex: 1,
                  borderRadius: 8,
                  border: `1px solid ${customError ? 'var(--error-color)' : 'var(--border-color)'}`,
                  background: 'var(--bg-secondary)',
                  padding: '6px 8px',
                  fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                  fontSize: 12,
                  color: 'var(--text-primary)',
                  outline: 'none',
                }}
              />
              <button
                type="button"
                onClick={applyCustom}
                style={{
                  flex: 'none',
                  borderRadius: 8,
                  border: 0,
                  background: '#e56a4a',
                  padding: '6px 10px',
                  fontSize: 12,
                  fontWeight: 600,
                  color: '#fff',
                  cursor: 'pointer',
                }}
              >
                Set
              </button>
            </div>
            {customError ? (
              <p id="period-custom-error" role="alert" style={{ margin: '6px 0 0', fontSize: 11, color: 'var(--error-color)' }}>
                {customError}
              </p>
            ) : (
              <p style={{ margin: '6px 0 0', fontSize: 11, color: 'var(--text-muted)' }}>
                Days or hours, for example 14d or 12h.
              </p>
            )}
          </div>
        </div>
      ) : null}

      {busy ? (
        <span style={{ position: 'relative', display: 'inline-flex', width: 8, height: 8, flex: 'none' }} aria-hidden="true">
          <span
            className="xg-period-ping"
            style={{
              position: 'absolute',
              display: 'inline-flex',
              width: '100%',
              height: '100%',
              borderRadius: '50%',
              background: '#e56a4a',
              opacity: 0.75,
            }}
          />
          <span
            style={{
              position: 'relative',
              display: 'inline-flex',
              width: 8,
              height: 8,
              borderRadius: '50%',
              background: '#e56a4a',
            }}
          />
        </span>
      ) : null}
    </div>
  );
}
