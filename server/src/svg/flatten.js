/**
 * Flatten a transformed SVG path into polylines.
 *
 * svgpath handles the grammar (relative/absolute, shorthand curves, arcs) and
 * the affine transform; we only have to subdivide cubics and quadratics. The
 * transform is baked in FIRST, so the flattening tolerance is expressed in
 * real millimetres rather than arbitrary user units.
 */
import svgpath from 'svgpath';
import { pointSegmentDistance } from '../geom/polygon.js';

const MAX_DEPTH = 20;

function flattenCubic(p0, p1, p2, p3, tol, out, depth = 0) {
  const d1 = pointSegmentDistance(p1, p0, p3);
  const d2 = pointSegmentDistance(p2, p0, p3);
  if (depth >= MAX_DEPTH || Math.max(d1, d2) <= tol) {
    out.push(p3);
    return;
  }
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const p01 = mid(p0, p1);
  const p12 = mid(p1, p2);
  const p23 = mid(p2, p3);
  const p012 = mid(p01, p12);
  const p123 = mid(p12, p23);
  const p0123 = mid(p012, p123);
  flattenCubic(p0, p01, p012, p0123, tol, out, depth + 1);
  flattenCubic(p0123, p123, p23, p3, tol, out, depth + 1);
}

function flattenQuadratic(p0, p1, p2, tol, out) {
  // Elevate to cubic; the subdivision maths is then shared.
  const c1 = { x: p0.x + (2 / 3) * (p1.x - p0.x), y: p0.y + (2 / 3) * (p1.y - p0.y) };
  const c2 = { x: p2.x + (2 / 3) * (p1.x - p2.x), y: p2.y + (2 / 3) * (p1.y - p2.y) };
  flattenCubic(p0, c1, c2, p2, tol, out);
}

/**
 * @returns {Array<{points: Array<{x,y}>, closed: boolean}>} subpaths in the
 * coordinate frame produced by `matrix` (millimetres, for our callers).
 */
export function flattenPathData(d, matrix, tolerance = 0.05) {
  const subpaths = [];
  let current = null;
  let start = null;
  let cursor = { x: 0, y: 0 };

  const finish = () => {
    if (current && current.points.length >= 2) subpaths.push(current);
    current = null;
  };

  let parsed;
  try {
    parsed = svgpath(d).matrix(matrix).unarc().unshort().abs();
  } catch {
    return [];
  }

  parsed.iterate((seg) => {
    const cmd = seg[0];
    switch (cmd) {
      case 'M': {
        finish();
        cursor = { x: seg[1], y: seg[2] };
        start = cursor;
        current = { points: [cursor], closed: false };
        break;
      }
      case 'L': {
        if (!current) break;
        cursor = { x: seg[1], y: seg[2] };
        current.points.push(cursor);
        break;
      }
      case 'H': {
        if (!current) break;
        cursor = { x: seg[1], y: cursor.y };
        current.points.push(cursor);
        break;
      }
      case 'V': {
        if (!current) break;
        cursor = { x: cursor.x, y: seg[1] };
        current.points.push(cursor);
        break;
      }
      case 'C': {
        if (!current) break;
        const p3 = { x: seg[5], y: seg[6] };
        flattenCubic(cursor, { x: seg[1], y: seg[2] }, { x: seg[3], y: seg[4] }, p3, tolerance, current.points);
        cursor = p3;
        break;
      }
      case 'Q': {
        if (!current) break;
        const p2 = { x: seg[3], y: seg[4] };
        flattenQuadratic(cursor, { x: seg[1], y: seg[2] }, p2, tolerance, current.points);
        cursor = p2;
        break;
      }
      case 'Z':
      case 'z': {
        if (current) {
          current.closed = true;
          finish();
          cursor = start ?? cursor;
          // A subpath may continue after Z without an explicit M.
          current = { points: [cursor], closed: false };
        }
        break;
      }
      default:
        break;
    }
  });

  finish();
  return subpaths.filter((sp) => sp.points.length >= 2);
}
