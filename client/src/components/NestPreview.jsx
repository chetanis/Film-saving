import { useMemo, useState } from 'react';
import { designColor, length } from '../lib/format.js';

function ringsToPath(rings) {
  let d = '';
  for (const ring of rings) {
    if (!ring.length) continue;
    d += `M${ring.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join('L')}Z`;
  }
  return d;
}

/** Ticks every 100 mm, labelled every 500 mm, so the sheet reads at a glance. */
function Ruler({ rollWidthMm, usedLengthMm }) {
  const ticks = [];
  const step = usedLengthMm > 4000 ? 500 : 100;
  for (let y = 0; y <= usedLengthMm; y += step) {
    const major = y % (step * 5) === 0;
    ticks.push(
      <g key={y}>
        <line
          x1={0}
          y1={y}
          x2={major ? rollWidthMm * 0.03 : rollWidthMm * 0.015}
          y2={y}
          stroke="#94a3b8"
          strokeWidth={usedLengthMm / 900}
        />
        {major && y > 0 && (
          <text
            x={rollWidthMm * 0.038}
            y={y}
            fontSize={usedLengthMm / 75}
            fill="#94a3b8"
            dominantBaseline="middle"
          >
            {y >= 1000 ? `${(y / 1000).toFixed(1)}m` : `${y}`}
          </text>
        )}
      </g>,
    );
  }
  return <g>{ticks}</g>;
}

export function NestPreview({
  rollWidthMm,
  usedLengthMm,
  placements,
  geometries,
  designOrder,
  isLive = false,
  emptyMessage = 'Run a layout to see the gang sheet here.',
}) {
  const [fit, setFit] = useState('width');
  const [showOutlines, setShowOutlines] = useState(false);

  const defs = useMemo(() => {
    const out = [];
    for (const [designId, geometry] of geometries) {
      const d = ringsToPath([...(geometry.contours || []), ...(geometry.holes || [])]);
      if (d) out.push({ designId, d });
    }
    return out;
  }, [geometries]);

  const sheetHeight = Math.max(usedLengthMm || 0, 1);

  if (!placements || !placements.length) {
    return (
      <div className="flex h-full min-h-64 items-center justify-center rounded-lg border border-dashed border-ink-200 bg-white p-8 text-center text-sm text-ink-400">
        {emptyMessage}
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-lg border border-ink-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-100 px-3 py-2">
        <div className="flex items-center gap-2 text-xs text-ink-500">
          <span className="tnum font-medium text-ink-700">
            {rollWidthMm?.toFixed(0)} mm × {length(sheetHeight)}
          </span>
          <span className="text-ink-300">·</span>
          <span className="tnum">{placements.length} parts</span>
          {isLive && (
            <span className="ml-1 inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2 py-0.5 font-medium text-emerald-700">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
              live
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <label className="flex cursor-pointer items-center gap-1.5 rounded px-2 py-1 text-xs text-ink-500 hover:bg-ink-50">
            <input
              type="checkbox"
              className="h-3 w-3 accent-ink-600"
              checked={showOutlines}
              onChange={(e) => setShowOutlines(e.target.checked)}
            />
            outlines
          </label>
          <div className="flex overflow-hidden rounded border border-ink-200 text-xs">
            {['width', 'fit'].map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setFit(mode)}
                className={`px-2 py-1 transition ${
                  fit === mode ? 'bg-ink-800 text-white' : 'bg-white text-ink-500 hover:bg-ink-50'
                }`}
              >
                {mode === 'width' ? 'Fit width' : 'Whole sheet'}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className={`min-h-0 flex-1 bg-ink-100 p-3 ${fit === 'width' ? 'overflow-auto' : 'overflow-hidden'}`}>
        <svg
          viewBox={`0 0 ${rollWidthMm} ${sheetHeight}`}
          preserveAspectRatio="xMidYMin meet"
          className={fit === 'width' ? 'block h-auto w-full' : 'mx-auto block h-full w-auto max-w-full'}
          style={{ filter: 'drop-shadow(0 1px 2px rgb(0 0 0 / 0.08))' }}
        >
          <defs>
            {defs.map(({ designId, d }) => (
              <path key={designId} id={`shape-${designId}`} d={d} fillRule="evenodd" />
            ))}
          </defs>

          <rect x={0} y={0} width={rollWidthMm} height={sheetHeight} fill="#ffffff" />

          {placements.map((p, i) => {
            const idx = designOrder.get(p.designId) ?? 0;
            return (
              <use
                key={`${p.designId}-${p.instance}-${i}`}
                href={`#shape-${p.designId}`}
                transform={`translate(${p.x.toFixed(3)},${p.y.toFixed(3)}) rotate(${p.rotation})`}
                fill={designColor(idx)}
                fillOpacity={0.85}
                stroke={showOutlines ? '#0f172a' : 'none'}
                strokeWidth={showOutlines ? rollWidthMm / 900 : 0}
              />
            );
          })}

          <Ruler rollWidthMm={rollWidthMm} usedLengthMm={sheetHeight} />
          <rect
            x={0}
            y={0}
            width={rollWidthMm}
            height={sheetHeight}
            fill="none"
            stroke="#cbd5e1"
            strokeWidth={rollWidthMm / 500}
          />
        </svg>
      </div>
    </div>
  );
}
