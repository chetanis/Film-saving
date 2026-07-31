/**
 * SVG length / unit handling.
 *
 * The whole engine works in millimetres. The tricky part of real-world files is
 * that a bare number in `width="800"` means CSS pixels, and how many pixels make
 * an inch depends on what exported the file: the SVG spec says 96, but older
 * Illustrator output assumes 72. We never guess silently — the detected scale is
 * reported back to the UI so the operator can confirm or override it.
 */

export const MM_PER_INCH = 25.4;

const UNIT_TO_MM = {
  mm: 1,
  cm: 10,
  q: 25.4 / 101.6,
  in: MM_PER_INCH,
  pt: MM_PER_INCH / 72,
  pc: MM_PER_INCH / 6,
};

const LENGTH_RE = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*([a-zA-Z%]*)\s*$/;

/**
 * Parse an SVG length into millimetres.
 * Returns null for percentages, empty values and anything unparseable.
 */
export function lengthToMm(value, dpi = 96) {
  if (value == null) return null;
  const m = LENGTH_RE.exec(String(value));
  if (!m) return null;
  const n = parseFloat(m[1]);
  if (!Number.isFinite(n)) return null;
  const unit = m[2].toLowerCase();
  if (unit === '' || unit === 'px') return (n / dpi) * MM_PER_INCH;
  if (unit === '%') return null;
  const factor = UNIT_TO_MM[unit];
  return factor == null ? null : n * factor;
}

/** Parse a plain user-unit number (viewBox entries, x/y/r attributes, ...). */
export function num(value, fallback = 0) {
  if (value == null || value === '') return fallback;
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : fallback;
}

export function parseViewBox(value) {
  if (!value) return null;
  const parts = String(value).trim().split(/[\s,]+/).map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isFinite(p))) return null;
  const [minX, minY, width, height] = parts;
  if (width <= 0 || height <= 0) return null;
  return { minX, minY, width, height };
}

export function mmToPx(mm, dpi = 96) {
  return (mm / MM_PER_INCH) * dpi;
}
