/**
 * 2D affine matrices, stored as [a, b, c, d, e, f] to match both the SVG
 * `matrix(...)` attribute and svgpath's `.matrix()` API.
 *
 *   | a c e |
 *   | b d f |
 *   | 0 0 1 |
 */

export const IDENTITY = [1, 0, 0, 1, 0, 0];

/** m1 then m2 applied to a point == multiply(m1, m2) applied to a point. */
export function multiply(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

export function applyToPoint(m, x, y) {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

export function translation(tx, ty) {
  return [1, 0, 0, 1, tx, ty];
}

export function scaling(sx, sy = sx) {
  return [sx, 0, 0, sy, 0, 0];
}

/**
 * Average absolute scale factor of a matrix — used to convert a stroke width
 * (a scalar) into the transformed frame, and to pick a flattening tolerance.
 */
export function meanScale(m) {
  const sx = Math.hypot(m[0], m[1]);
  const sy = Math.hypot(m[2], m[3]);
  return (sx + sy) / 2 || 1;
}

const TRANSFORM_RE = /([a-zA-Z]+)\s*\(([^)]*)\)/g;

/**
 * Parse an SVG `transform` attribute into a single matrix.
 * Unknown functions are ignored rather than throwing — messy files are the norm.
 */
export function parseTransform(value) {
  if (!value) return IDENTITY;
  let result = IDENTITY;
  let match;
  TRANSFORM_RE.lastIndex = 0;
  while ((match = TRANSFORM_RE.exec(value)) !== null) {
    const name = match[1].toLowerCase();
    const args = match[2]
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter((n) => Number.isFinite(n));

    let m = null;
    switch (name) {
      case 'matrix':
        if (args.length >= 6) m = args.slice(0, 6);
        break;
      case 'translate':
        if (args.length >= 1) m = translation(args[0], args[1] ?? 0);
        break;
      case 'scale':
        if (args.length >= 1) m = scaling(args[0], args[1] ?? args[0]);
        break;
      case 'rotate': {
        if (args.length >= 1) {
          const r = (args[0] * Math.PI) / 180;
          const cos = Math.cos(r);
          const sin = Math.sin(r);
          const rot = [cos, sin, -sin, cos, 0, 0];
          if (args.length >= 3) {
            m = multiply(multiply(translation(args[1], args[2]), rot), translation(-args[1], -args[2]));
          } else {
            m = rot;
          }
        }
        break;
      }
      case 'skewx':
        if (args.length >= 1) m = [1, 0, Math.tan((args[0] * Math.PI) / 180), 1, 0, 0];
        break;
      case 'skewy':
        if (args.length >= 1) m = [1, Math.tan((args[0] * Math.PI) / 180), 0, 1, 0, 0];
        break;
      default:
        break;
    }
    if (m) result = multiply(result, m);
  }
  return result;
}
