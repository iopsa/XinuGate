/** Provider topology map ported from xroute's ProviderTopologyCard.svelte. */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { ActiveRequestItem } from './types';
import { hoverIn, hoverOut, MenuIcon } from './SectionMenu';

interface ProviderNodeItem {
  id: string;
  name: string;
  color?: string;
  type?: string;
  alias?: string;
}

function fitZoom(
  rx: number,
  ry: number,
  containerWidth: number,
  containerHeight: number
): number {
  if (!containerWidth || !containerHeight) return 0.85;
  const requiredWidth = 2 * rx + 220;
  const requiredHeight = 2 * ry + 120;
  const scaleX = (containerWidth - 32) / requiredWidth;
  const scaleY = (containerHeight - 32) / requiredHeight;
  return Math.min(1.05, Math.max(0.15, Math.min(scaleX, scaleY)));
}

export function ProviderTopologyCard({
  providers,
  activeRequests = [],
  pulseProvider = '',
  lastProvider = '',
  errorProvider = '',
}: {
  providers: ProviderNodeItem[];
  activeRequests?: ActiveRequestItem[];
  pulseProvider?: string;
  lastProvider?: string;
  errorProvider?: string;
}) {
  const activeProviderIds = useMemo(() => {
    const set = new Set<string>();
    for (const r of activeRequests) {
      const p = r.provider?.toLowerCase().trim();
      if (p) set.add(p);
    }
    return set;
  }, [activeRequests]);

  const hasPulse = Boolean(pulseProvider);
  const activeCount = Math.max(
    activeRequests.reduce((sum, r) => sum + (r.count || 1), 0),
    hasPulse ? 1 : 0
  );

  const geometry = useMemo(() => {
    const s = providers.length;
    const rx = Math.max(320, (204 * s) / (2 * Math.PI));
    const ry = Math.max(200, 0.55 * rx);

    const nodes = providers.map((p, idx) => {
      const angle = -Math.PI / 2 + (2 * Math.PI * idx) / s;
      const x = rx * Math.cos(angle);
      const y = ry * Math.sin(angle);

      const pid = p.id.toLowerCase().trim();
      const pname = (p.name || '').toLowerCase().trim();
      const palias = (p.alias || '').toLowerCase().trim();
      const isProviderMatch = (target: string) => {
        if (!target) return false;
        const t = target.toLowerCase().trim();
        return t === pid || t === pname || (Boolean(palias) && t === palias);
      };

      const isActive =
        activeProviderIds.has(pid) ||
        activeProviderIds.has(pname) ||
        (Boolean(palias) && activeProviderIds.has(palias)) ||
        (hasPulse && isProviderMatch(pulseProvider));
      const isLast = !isActive && Boolean(lastProvider) && isProviderMatch(lastProvider);
      const isError = !isActive && Boolean(errorProvider) && isProviderMatch(errorProvider);

      let sourceX: number;
      let sourceY: number;
      let targetX: number;
      let targetY: number;
      let isVertical: boolean;

      if (
        Math.abs(angle + Math.PI / 2) < Math.PI / 4 ||
        Math.abs(angle - (3 * Math.PI) / 2) < Math.PI / 4
      ) {
        // Top quadrant
        sourceX = 0;
        sourceY = -22;
        targetX = x;
        targetY = y + 26;
        isVertical = true;
      } else if (Math.abs(angle - Math.PI / 2) < Math.PI / 4) {
        // Bottom quadrant
        sourceX = 0;
        sourceY = 22;
        targetX = x;
        targetY = y - 26;
        isVertical = true;
      } else if (angle > -Math.PI / 2 && angle < Math.PI / 2) {
        // Right quadrant
        sourceX = 65;
        sourceY = 0;
        targetX = x - 75;
        targetY = y;
        isVertical = false;
      } else {
        // Left quadrant
        sourceX = -65;
        sourceY = 0;
        targetX = x + 75;
        targetY = y;
        isVertical = false;
      }

      const path = isVertical
        ? `M ${sourceX} ${sourceY} C ${sourceX} ${(sourceY + targetY) / 2}, ${targetX} ${(sourceY + targetY) / 2}, ${targetX} ${targetY}`
        : `M ${sourceX} ${sourceY} C ${(sourceX + targetX) / 2} ${sourceY}, ${(sourceX + targetX) / 2} ${targetY}, ${targetX} ${targetY}`;
      const returnPath = isVertical
        ? `M ${targetX} ${targetY} C ${targetX} ${(sourceY + targetY) / 2}, ${sourceX} ${(sourceY + targetY) / 2}, ${sourceX} ${sourceY}`
        : `M ${targetX} ${targetY} C ${(sourceX + targetX) / 2} ${targetY}, ${(sourceX + targetX) / 2} ${sourceY}, ${sourceX} ${sourceY}`;

      return {
        ...p,
        x,
        y,
        isActive,
        isLast,
        isError,
        path,
        returnPath,
        textIcon: (p.name || p.id || '?').slice(0, 2).toUpperCase(),
        color: p.color || '#6b7280',
      };
    });

    return { rx, ry, nodes };
  }, [providers, activeProviderIds, hasPulse, pulseProvider, lastProvider, errorProvider]);

  const containerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ x: number; y: number } | null>(null);
  const [size, setSize] = useState({ width: 800, height: 480 });
  const [zoom, setZoom] = useState(0.85);
  const [pan, setPan] = useState({ x: 0, y: 0 });

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) setSize({ width: rect.width || 800, height: rect.height || 480 });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setZoom(fitZoom(geometry.rx, geometry.ry, size.width, size.height));
    setPan({ x: 0, y: 0 });
  }, [geometry.nodes.length, geometry.rx, geometry.ry, size.width, size.height]);

  // Native non-passive wheel listener so zooming does not scroll the page.
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      setZoom((previous) =>
        Math.min(2.2, Math.max(0.25, previous * (event.deltaY < 0 ? 1.08 : 0.92)))
      );
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, []);

  const fitView = () => {
    setZoom(fitZoom(geometry.rx, geometry.ry, size.width, size.height));
    setPan({ x: 0, y: 0 });
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('button')) return;
    dragRef.current = { x: event.clientX - pan.x, y: event.clientY - pan.y };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = dragRef.current;
    if (!start) return;
    setPan({ x: event.clientX - start.x, y: event.clientY - start.y });
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      /* capture may already be gone */
    }
  };

  return (
    <div
      ref={containerRef}
      role="region"
      aria-label="Provider topology map"
      className="xg-topology"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      style={{
        height: 480,
        width: '100%',
        minWidth: 0,
        borderRadius: 8,
        border: '1px solid var(--border-color)',
        background: 'color-mix(in srgb, var(--bg-secondary) 30%, transparent)',
        position: 'relative',
        overflow: 'hidden',
        userSelect: 'none',
        cursor: 'grab',
        touchAction: 'none',
      }}
    >
      <style>{`@media (max-width:639px){.xg-topology{height:320px}}
@keyframes xg-topo-ping{75%,100%{transform:scale(2);opacity:0}}
.xg-topo-ping{animation:xg-topo-ping 1s cubic-bezier(0,0,.2,1) infinite}`}</style>

      <div
        style={{
          position: 'absolute',
          inset: 0,
          pointerEvents: 'none',
          transform: `translate(${size.width / 2 + pan.x}px, ${size.height / 2 + pan.y}px) scale(${zoom})`,
          transformOrigin: '0 0',
        }}
      >
        <svg
          style={{ position: 'absolute', inset: 0, overflow: 'visible', pointerEvents: 'none', transform: 'translate(0, 0)' }}
          aria-hidden="true"
        >
          {geometry.nodes.map((node) =>
            node.isActive ? (
              <g key={node.id}>
                <g className="topology-shockwave-group">
                  <circle
                    cx={node.x}
                    cy={node.y}
                    r="35"
                    fill="none"
                    stroke={node.color || '#22d3ee'}
                    opacity="0"
                  >
                    <animate attributeName="r" values="32;105" dur="1.1s" repeatCount="indefinite" />
                    <animate attributeName="opacity" values="0.85;0" dur="1.1s" repeatCount="indefinite" />
                    <animate attributeName="stroke-width" values="3.5;0.5" dur="1.1s" repeatCount="indefinite" />
                  </circle>
                </g>

                <g className="topology-edge-electric">
                  <path
                    d={node.path}
                    fill="none"
                    stroke="#22d3ee"
                    strokeWidth={10}
                    strokeOpacity={0.32}
                    strokeLinecap="round"
                    className="topology-edge-halo"
                  />
                  <path
                    d={node.path}
                    fill="none"
                    stroke="#06b6d4"
                    strokeWidth={4.5}
                    strokeOpacity={0.8}
                    strokeLinecap="round"
                    className="topology-edge-plasma"
                  />
                  <path
                    d={node.path}
                    fill="none"
                    stroke="#f8fafc"
                    strokeWidth={2}
                    className="topology-edge-kame"
                  />
                  <path
                    d={node.returnPath}
                    fill="none"
                    stroke="#10b981"
                    strokeWidth={3}
                    strokeOpacity={0.9}
                    className="topology-edge-return"
                  />
                  <path
                    d={node.returnPath}
                    fill="none"
                    stroke="#fef08a"
                    strokeWidth={1.4}
                    className="topology-edge-return"
                  />
                  <circle r="4.5" fill="#38bdf8" opacity="0.95">
                    <animateMotion dur="0.42s" repeatCount="indefinite" path={node.path} />
                  </circle>
                  <circle r="4.2" fill="#34d399" opacity="0.95">
                    <animateMotion dur="0.48s" repeatCount="indefinite" path={node.returnPath} />
                  </circle>
                </g>
              </g>
            ) : node.isLast ? (
              <path
                key={node.id}
                d={node.path}
                fill="none"
                stroke="#f59e0b"
                strokeWidth={2}
                opacity={0.7}
              />
            ) : node.isError ? (
              <path
                key={node.id}
                d={node.path}
                fill="none"
                stroke="#ef4444"
                strokeWidth={2.5}
                opacity={0.9}
              />
            ) : (
              <path
                key={node.id}
                d={node.path}
                fill="none"
                stroke="var(--border-color)"
                strokeWidth={1}
                opacity={0.3}
              />
            )
          )}

          {activeCount > 0 ? (
            <g className="topology-router-absorption">
              <circle cx="0" cy="0" r="30" fill="none" stroke="#22d3ee" strokeDasharray="5 5" opacity="0">
                <animate attributeName="r" values="55;20" dur="0.9s" repeatCount="indefinite" />
                <animate attributeName="opacity" values="0;0.8;0" dur="0.9s" repeatCount="indefinite" />
                <animate attributeName="stroke-width" values="1;2.5;0.5" dur="0.9s" repeatCount="indefinite" />
              </circle>
              <circle cx="0" cy="0" r="30" fill="none" stroke="#facc15" strokeDasharray="4 6" opacity="0">
                <animate attributeName="r" values="65;24" dur="1.1s" begin="0.45s" repeatCount="indefinite" />
                <animate attributeName="opacity" values="0;0.7;0" dur="1.1s" begin="0.45s" repeatCount="indefinite" />
                <animate attributeName="stroke-width" values="0.8;2;0.5" dur="1.1s" begin="0.45s" repeatCount="indefinite" />
              </circle>
            </g>
          ) : null}
        </svg>

        <div
          className={`topology-router-node ${activeCount > 0 ? 'topology-router-core' : 'idle'}`}
          style={{
            position: 'absolute',
            zIndex: 10,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '12px 20px',
            borderRadius: 12,
            border: '2px solid',
            borderColor: activeCount > 0 ? '#fde047' : 'var(--primary-color)',
            minWidth: 130,
            left: 0,
            top: 0,
            transform: 'translate(-50%, -50%)',
            pointerEvents: 'auto',
            background: activeCount > 0
              ? 'linear-gradient(135deg, rgba(229,106,74,.3), rgba(250,204,21,.2), rgba(34,211,238,.25))'
              : 'color-mix(in srgb, var(--primary-color) 5%, transparent)',
            boxShadow: activeCount > 0 ? 'none' : 'var(--shadow, 0 1px 3px rgba(0,0,0,.2))',
            transition: 'background-color 240ms ease, border-color 240ms ease, box-shadow 240ms ease',
          }}
        >
          <svg
            viewBox="0 0 24 24"
            width="24"
            height="24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
            className={activeCount > 0 ? 'topology-router-icon' : ''}
            style={{ marginRight: 8, flex: 'none', color: activeCount > 0 ? '#fde047' : '#e56a4a' }}
          >
            <rect x="8" y="8" width="8" height="8" rx="2" />
            <path d="M12 2v6M12 16v6M2 12h6M16 12h6" />
          </svg>
          <span
            className={activeCount > 0 ? 'topology-router-label' : ''}
            style={{ fontSize: 14, fontWeight: 700, color: activeCount > 0 ? '#fde047' : '#e56a4a' }}
          >
            xroute
          </span>
          {activeCount > 0 ? (
            <span
              className="topology-router-badge"
              style={{
                marginLeft: 8,
                padding: '2px 6px',
                borderRadius: 999,
                background: '#facc15',
                color: '#000',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              {activeCount}
            </span>
          ) : null}
        </div>

        {geometry.nodes.map((node) => (
          <div
            key={node.id}
            className={node.isActive ? 'topology-node-active-bounce' : ''}
            style={{
              position: 'absolute',
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '10px 16px',
              borderRadius: 8,
              border: '2px solid',
              borderColor: node.isActive
                ? node.color
                : node.isLast
                  ? '#f59e0b'
                  : 'var(--border-color)',
              boxShadow: node.isActive
                ? `0 0 0 2px ${node.color}33`
                : node.isLast
                  ? '0 0 8px rgba(245, 158, 11, 0.25)'
                  : 'none',
              minWidth: 150,
              left: node.x,
              top: node.y,
              transform: 'translate(-50%, -50%)',
              background: 'var(--bg-primary)',
              pointerEvents: 'auto',
              transition: 'all 300ms ease',
            }}
          >
            <div
              style={{
                width: 32,
                height: 32,
                borderRadius: 6,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                backgroundColor: `${node.color}15`,
              }}
            >
              <span style={{ fontSize: 14, fontWeight: 700, color: node.color }} title={node.name}>
                {node.textIcon}
              </span>
            </div>
            <span
              style={{
                fontSize: 16,
                fontWeight: 500,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                maxWidth: 200,
                color: node.isActive ? node.color : 'var(--text-primary)',
              }}
              title={node.name}
            >
              {node.name}
            </span>
            {node.isActive ? (
              <span style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 'auto', flexShrink: 0 }}>
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 700,
                    textTransform: 'uppercase',
                    letterSpacing: '0.05em',
                    padding: '2px 6px',
                    borderRadius: 4,
                    background: 'rgba(16,185,129,.15)',
                    color: '#34d399',
                    border: '1px solid rgba(16,185,129,.3)',
                  }}
                >
                  Live
                </span>
                <span style={{ position: 'relative', display: 'inline-flex', width: 8, height: 8, flex: 'none' }}>
                  <span
                    className="xg-topo-ping"
                    style={{
                      position: 'absolute',
                      display: 'inline-flex',
                      width: '100%',
                      height: '100%',
                      borderRadius: '50%',
                      background: node.color,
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
                      background: node.color,
                    }}
                  />
                </span>
              </span>
            ) : null}
          </div>
        ))}
      </div>

      {providers.length === 0 ? (
        <div
          style={{
            pointerEvents: 'none',
            position: 'absolute',
            inset: 0,
            zIndex: 10,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '0 16px',
            textAlign: 'center',
            fontSize: 14,
            color: 'var(--text-muted)',
          }}
        >
          No providers connected
        </div>
      ) : null}

      <div
        style={{
          position: 'absolute',
          bottom: 16,
          left: 16,
          zIndex: 20,
          display: 'flex',
          flexDirection: 'column',
          borderRadius: 6,
          border: '1px solid var(--border-color)',
          background: 'color-mix(in srgb, var(--bg-primary) 90%, transparent)',
          boxShadow: 'var(--shadow, 0 1px 3px rgba(0,0,0,.2))',
          overflow: 'hidden',
        }}
      >
        {(
          [
            ['Zoom In', 'add', () => setZoom((z) => Math.min(2.5, z * 1.2)), false],
            ['Zoom Out', 'remove', () => setZoom((z) => Math.max(0.2, z / 1.2)), false],
            ['Fit View', 'crop_free', fitView, true],
          ] as const
        ).map(([label, icon, onClick, last]) => (
          <button
            key={label}
            type="button"
            title={label}
            aria-label={label}
            onClick={onClick}
            onMouseEnter={hoverIn}
            onMouseLeave={hoverOut}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 6,
              border: 0,
              borderBottom: last ? 'none' : '1px solid var(--border-color)',
              background: 'transparent',
              color: 'var(--text-muted)',
              cursor: 'pointer',
            }}
          >
            <MenuIcon name={icon} size={16} />
          </button>
        ))}
      </div>
    </div>
  );
}
