export const MM_PER_INCH = 25.4;

export function mm(value, digits = 1) {
  if (!Number.isFinite(value)) return '—';
  return `${value.toFixed(digits)} mm`;
}

/** Long sheets read better in metres. */
export function length(valueMm) {
  if (!Number.isFinite(valueMm)) return '—';
  if (valueMm >= 1000) return `${(valueMm / 1000).toFixed(2)} m`;
  return `${valueMm.toFixed(0)} mm`;
}

export function inches(valueMm, digits = 2) {
  if (!Number.isFinite(valueMm)) return '—';
  return `${(valueMm / MM_PER_INCH).toFixed(digits)}″`;
}

export function percent(value, digits = 1) {
  if (!Number.isFinite(value)) return '—';
  return `${(value * 100).toFixed(digits)}%`;
}

export function area(valueMm2) {
  if (!Number.isFinite(valueMm2)) return '—';
  if (valueMm2 >= 1e6) return `${(valueMm2 / 1e6).toFixed(2)} m²`;
  return `${Math.round(valueMm2).toLocaleString()} mm²`;
}

export function duration(ms) {
  if (!Number.isFinite(ms)) return '—';
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  return `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`;
}

export function timestamp(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Stable colour per design so a part is the same colour in the list, the
 * preview and the legend.
 */
const PALETTE = [
  '#2563eb', '#db2777', '#059669', '#d97706', '#7c3aed',
  '#0891b2', '#dc2626', '#65a30d', '#c026d3', '#0d9488',
];

export function designColor(index) {
  return PALETTE[index % PALETTE.length];
}
