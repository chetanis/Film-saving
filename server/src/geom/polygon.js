/**
 * Polygon primitives.
 *
 * Conventions used throughout the nesting engine:
 *  - A point is `{ x, y }`, a polygon is an array of points, implicitly closed
 *    (the last point is NOT repeated).
 *  - Coordinates are millimetres in an SVG-style frame: +x right, +y down.
 *    The roll runs along +y, so "length used" is the max y extent.
 *  - `signedArea` is the plain shoelace sum. Because y points down, a positive
 *    value looks clockwise on screen. We never rely on visual handedness — only
 *    on outer contours being positive and holes negative, which is what Clipper
 *    needs for NonZero filling.
 */

export const EPS = 1e-9;

export function signedArea(poly) {
  let s = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    s += poly[j].x * poly[i].y - poly[i].x * poly[j].y;
  }
  return s / 2;
}

export function area(poly) {
  return Math.abs(signedArea(poly));
}

export function bounds(poly) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

export function boundsOfMany(polys) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const poly of polys) {
    for (const p of poly) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

export function translate(poly, dx, dy) {
  return poly.map((p) => ({ x: p.x + dx, y: p.y + dy }));
}

export function rotateDeg(poly, deg) {
  if (!deg) return poly.map((p) => ({ x: p.x, y: p.y }));
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return poly.map((p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c }));
}

export function negate(poly) {
  return poly.map((p) => ({ x: -p.x, y: -p.y }));
}

/** Force a ring to the requested winding (true = positive signed area). */
export function orient(poly, positive = true) {
  const a = signedArea(poly);
  if (a === 0) return poly.slice();
  return a > 0 === positive ? poly.slice() : poly.slice().reverse();
}

/** Drop consecutive points closer together than `eps` (and the closing dup). */
export function removeDuplicates(poly, eps = 1e-6) {
  const out = [];
  for (const p of poly) {
    const last = out[out.length - 1];
    if (!last || Math.abs(last.x - p.x) > eps || Math.abs(last.y - p.y) > eps) out.push(p);
  }
  while (out.length > 1) {
    const a = out[0];
    const b = out[out.length - 1];
    if (Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps) out.pop();
    else break;
  }
  return out;
}

/** Drop vertices that lie (within `eps` mm) on the segment between their neighbours. */
export function removeCollinear(poly, eps = 1e-6) {
  if (poly.length < 3) return poly.slice();
  const out = [];
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const prev = poly[(i - 1 + n) % n];
    const cur = poly[i];
    const next = poly[(i + 1) % n];
    if (pointSegmentDistance(cur, prev, next) > eps) out.push(cur);
  }
  return out.length >= 3 ? out : poly.slice();
}

export function pointSegmentDistance(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < EPS) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * Ramer-Douglas-Peucker on an open chain (inclusive of both endpoints).
 */
function simplifyChain(pts, tolerance) {
  if (pts.length < 3) return pts.slice();
  let maxDist = -1;
  let index = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = pointSegmentDistance(pts[i], pts[0], pts[pts.length - 1]);
    if (d > maxDist) {
      maxDist = d;
      index = i;
    }
  }
  if (maxDist <= tolerance) return [pts[0], pts[pts.length - 1]];
  const left = simplifyChain(pts.slice(0, index + 1), tolerance);
  const right = simplifyChain(pts.slice(index), tolerance);
  return left.slice(0, -1).concat(right);
}

/**
 * RDP for a closed ring. Splits the ring at two far-apart anchors so the result
 * does not depend on where the point list happens to start.
 */
export function simplifyClosed(poly, tolerance) {
  const ring = removeDuplicates(poly);
  if (ring.length < 4 || tolerance <= 0) return ring;

  // Anchor 1: the point furthest from ring[0]. Anchor 0: ring[0].
  let far = 0;
  let farDist = -1;
  for (let i = 1; i < ring.length; i++) {
    const d = Math.hypot(ring[i].x - ring[0].x, ring[i].y - ring[0].y);
    if (d > farDist) {
      farDist = d;
      far = i;
    }
  }
  const chainA = ring.slice(0, far + 1);
  const chainB = ring.slice(far).concat([ring[0]]);
  const a = simplifyChain(chainA, tolerance);
  const b = simplifyChain(chainB, tolerance);
  const merged = a.slice(0, -1).concat(b.slice(0, -1));
  return merged.length >= 3 ? merged : ring;
}

/**
 * Reduce a ring until it has at most `maxPoints` vertices, by growing the RDP
 * tolerance. NFP cost is quadratic in vertex count, so this is the main lever
 * that keeps nesting interactive.
 */
export function limitVertices(poly, maxPoints, startTolerance) {
  let ring = poly;
  let tol = startTolerance;
  let guard = 0;
  while (ring.length > maxPoints && guard++ < 40) {
    tol *= 1.5;
    ring = simplifyClosed(poly, tol);
  }
  return ring;
}

export function cross(o, a, b) {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

/** Monotone chain convex hull. Returns a ring with positive signed area. */
export function convexHull(points) {
  const pts = points.slice().sort((p, q) => (p.x === q.x ? p.y - q.y : p.x - q.x));
  const uniq = [];
  for (const p of pts) {
    const last = uniq[uniq.length - 1];
    if (!last || last.x !== p.x || last.y !== p.y) uniq.push(p);
  }
  if (uniq.length < 3) return uniq;

  const lower = [];
  for (const p of uniq) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = uniq.length - 1; i >= 0; i--) {
    const p = uniq[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  const hull = lower.concat(upper);
  return orient(hull, true);
}

export function isConvexRing(poly, eps = 1e-9) {
  if (poly.length < 3) return false;
  const n = poly.length;
  let sign = 0;
  for (let i = 0; i < n; i++) {
    const c = cross(poly[i], poly[(i + 1) % n], poly[(i + 2) % n]);
    if (Math.abs(c) <= eps) continue;
    const s = c > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

/** Winding-number point-in-polygon. Returns true for points on the boundary. */
export function pointInPolygon(pt, poly, eps = 1e-9) {
  let inside = false;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = poly[j];
    const b = poly[i];
    if (pointSegmentDistance(pt, a, b) <= eps) return true;
    if (a.y > pt.y !== b.y > pt.y) {
      const xInt = a.x + ((pt.y - a.y) / (b.y - a.y)) * (b.x - a.x);
      if (pt.x < xInt) inside = !inside;
    }
  }
  return inside;
}

export function rectPolygon(minX, minY, maxX, maxY) {
  return orient(
    [
      { x: minX, y: minY },
      { x: maxX, y: minY },
      { x: maxX, y: maxY },
      { x: minX, y: maxY },
    ],
    true,
  );
}

export function rectsIntersect(a, b, gap = 0) {
  return !(a.maxX + gap < b.minX || b.maxX + gap < a.minX || a.maxY + gap < b.minY || b.maxY + gap < a.minY);
}
