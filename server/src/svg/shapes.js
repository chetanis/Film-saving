/**
 * Convert SVG basic shapes into path data so the rest of the pipeline only ever
 * has to deal with `d` strings.
 */
import { num } from './units.js';

const K = 0.5522847498307936; // circle -> cubic bezier constant

function ellipsePath(cx, cy, rx, ry) {
  const ox = rx * K;
  const oy = ry * K;
  return [
    `M${cx - rx},${cy}`,
    `C${cx - rx},${cy - oy} ${cx - ox},${cy - ry} ${cx},${cy - ry}`,
    `C${cx + ox},${cy - ry} ${cx + rx},${cy - oy} ${cx + rx},${cy}`,
    `C${cx + rx},${cy + oy} ${cx + ox},${cy + ry} ${cx},${cy + ry}`,
    `C${cx - ox},${cy + ry} ${cx - rx},${cy + oy} ${cx - rx},${cy}`,
    'Z',
  ].join('');
}

function roundedRectPath(x, y, w, h, rx, ry) {
  const ox = rx * K;
  const oy = ry * K;
  return [
    `M${x + rx},${y}`,
    `H${x + w - rx}`,
    `C${x + w - rx + ox},${y} ${x + w},${y + ry - oy} ${x + w},${y + ry}`,
    `V${y + h - ry}`,
    `C${x + w},${y + h - ry + oy} ${x + w - rx + ox},${y + h} ${x + w - rx},${y + h}`,
    `H${x + rx}`,
    `C${x + rx - ox},${y + h} ${x},${y + h - ry + oy} ${x},${y + h - ry}`,
    `V${y + ry}`,
    `C${x},${y + ry - oy} ${x + rx - ox},${y} ${x + rx},${y}`,
    'Z',
  ].join('');
}

function pointsToPath(value, close) {
  if (!value) return null;
  const nums = String(value)
    .trim()
    .split(/[\s,]+/)
    .map(Number)
    .filter((n) => Number.isFinite(n));
  if (nums.length < 4) return null;
  const parts = [`M${nums[0]},${nums[1]}`];
  for (let i = 2; i + 1 < nums.length; i += 2) parts.push(`L${nums[i]},${nums[i + 1]}`);
  if (close) parts.push('Z');
  return parts.join('');
}

/**
 * Returns a path `d` string for a shape element, or null if the element is not
 * a geometry-bearing shape.
 */
export function shapeToPathData(el) {
  const tag = (el.localName || el.nodeName || '').toLowerCase();
  const attr = (name) => el.getAttribute(name);

  switch (tag) {
    case 'path': {
      const d = attr('d');
      return d && d.trim() ? d : null;
    }
    case 'rect': {
      const w = num(attr('width'));
      const h = num(attr('height'));
      if (w <= 0 || h <= 0) return null;
      const x = num(attr('x'));
      const y = num(attr('y'));
      const rxAttr = attr('rx');
      const ryAttr = attr('ry');
      let rx = rxAttr != null ? num(rxAttr) : ryAttr != null ? num(ryAttr) : 0;
      let ry = ryAttr != null ? num(ryAttr) : rxAttr != null ? num(rxAttr) : 0;
      rx = Math.min(Math.max(rx, 0), w / 2);
      ry = Math.min(Math.max(ry, 0), h / 2);
      if (rx > 0 && ry > 0) return roundedRectPath(x, y, w, h, rx, ry);
      return `M${x},${y}H${x + w}V${y + h}H${x}Z`;
    }
    case 'circle': {
      const r = num(attr('r'));
      if (r <= 0) return null;
      return ellipsePath(num(attr('cx')), num(attr('cy')), r, r);
    }
    case 'ellipse': {
      const rx = num(attr('rx'));
      const ry = num(attr('ry'));
      if (rx <= 0 || ry <= 0) return null;
      return ellipsePath(num(attr('cx')), num(attr('cy')), rx, ry);
    }
    case 'line': {
      const x1 = num(attr('x1'));
      const y1 = num(attr('y1'));
      const x2 = num(attr('x2'));
      const y2 = num(attr('y2'));
      if (x1 === x2 && y1 === y2) return null;
      return `M${x1},${y1}L${x2},${y2}`;
    }
    case 'polygon':
      return pointsToPath(attr('points'), true);
    case 'polyline':
      return pointsToPath(attr('points'), false);
    default:
      return null;
  }
}

export const SHAPE_TAGS = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polygon', 'polyline']);
