/**
 * Convex decomposition of a simple polygon: ear-clipping triangulation followed
 * by a Hertel-Mehlhorn style greedy merge.
 *
 * This exists to make no-fit-polygon computation exact. The Minkowski sum of
 * two CONVEX polygons is trivially the convex hull of their pairwise vertex
 * sums; Minkowski distributes over union, so decomposing both operands into
 * convex pieces and unioning the pairwise sums gives the exact NFP for
 * arbitrary concave shapes.
 *
 * The HM merge matters for speed, not correctness: NFP cost is
 * O(|piecesA| * |piecesB|), so collapsing ~40 triangles down to ~10 convex
 * pieces is roughly a 16x saving on every cache miss.
 */
import { cross, isConvexRing, orient, removeCollinear, removeDuplicates, signedArea, convexHull } from './polygon.js';

const EAR_EPS = 1e-12;

function pointInTriangle(p, a, b, c) {
  const d1 = cross(a, b, p);
  const d2 = cross(b, c, p);
  const d3 = cross(c, a, p);
  const hasNeg = d1 < -EAR_EPS || d2 < -EAR_EPS || d3 < -EAR_EPS;
  const hasPos = d1 > EAR_EPS || d2 > EAR_EPS || d3 > EAR_EPS;
  return !(hasNeg && hasPos);
}

/**
 * Ear-clipping triangulation of a simple ring (no holes).
 * Returns [] if the ring is degenerate; callers fall back to the convex hull.
 */
export function triangulate(ring) {
  let poly = removeCollinear(removeDuplicates(ring), 1e-9);
  if (poly.length < 3) return [];
  poly = orient(poly, true);

  const idx = poly.map((_, i) => i);
  const triangles = [];
  let guard = poly.length * poly.length + 16;

  while (idx.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const m = idx.length;
      const ia = idx[(i - 1 + m) % m];
      const ib = idx[i];
      const ic = idx[(i + 1) % m];
      const a = poly[ia];
      const b = poly[ib];
      const c = poly[ic];

      // Convex (in positive orientation) with non-zero area?
      if (cross(a, b, c) <= EAR_EPS) continue;

      let contains = false;
      for (let k = 0; k < m; k++) {
        const ip = idx[k];
        if (ip === ia || ip === ib || ip === ic) continue;
        if (pointInTriangle(poly[ip], a, b, c)) {
          contains = true;
          break;
        }
      }
      if (contains) continue;

      triangles.push([a, b, c]);
      idx.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) return []; // self-intersecting or otherwise not simple
  }

  if (idx.length === 3) {
    const t = [poly[idx[0]], poly[idx[1]], poly[idx[2]]];
    if (Math.abs(signedArea(t)) > EAR_EPS) triangles.push(t);
  }
  return triangles;
}

const key = (p) => `${p.x.toFixed(9)},${p.y.toFixed(9)}`;
const edgeKey = (u, v) => `${key(u)}>${key(v)}`;

/**
 * Splice two positively-oriented rings that share the directed edge u->v in `a`
 * and v->u in `b`. Returns the merged ring.
 */
function mergeAlongEdge(a, b, ia, ib) {
  const n = a.length;
  const m = b.length;
  const merged = [];
  // Walk all of `a` starting at v (= a[ia+1]) and ending at u (= a[ia]).
  for (let k = 1; k <= n; k++) merged.push(a[(ia + k) % n]);
  // Then the vertices of `b` strictly between u and v.
  for (let k = 2; k <= m - 1; k++) merged.push(b[(ib + k) % m]);
  return merged;
}

/**
 * Merge adjacent convex pieces while the result stays convex.
 */
function mergeConvex(pieces) {
  let current = pieces.map((p) => orient(p, true));
  let changed = true;

  while (changed) {
    changed = false;
    const edges = new Map();
    for (let i = 0; i < current.length; i++) {
      const ring = current[i];
      for (let j = 0; j < ring.length; j++) {
        edges.set(edgeKey(ring[j], ring[(j + 1) % ring.length]), { piece: i, index: j });
      }
    }

    outer: for (let i = 0; i < current.length; i++) {
      const ring = current[i];
      for (let j = 0; j < ring.length; j++) {
        const u = ring[j];
        const v = ring[(j + 1) % ring.length];
        const twin = edges.get(edgeKey(v, u));
        if (!twin || twin.piece === i) continue;

        const other = current[twin.piece];
        const merged = removeCollinear(mergeAlongEdge(ring, other, j, twin.index), 1e-9);
        if (merged.length < 3 || !isConvexRing(merged)) continue;

        // Guard against a splice that folded over itself.
        const expected = Math.abs(signedArea(ring)) + Math.abs(signedArea(other));
        if (Math.abs(Math.abs(signedArea(merged)) - expected) > expected * 1e-6 + 1e-9) continue;

        const next = [];
        for (let k = 0; k < current.length; k++) {
          if (k === twin.piece) continue;
          next.push(k === i ? merged : current[k]);
        }
        current = next;
        changed = true;
        break outer;
      }
    }
  }
  return current;
}

/**
 * Decompose a simple ring into convex pieces, all positively oriented.
 * Falls back to the convex hull for rings we cannot triangulate — that is
 * conservative for nesting (it only ever over-estimates the shape).
 */
export function convexDecompose(ring) {
  const cleaned = removeCollinear(removeDuplicates(ring), 1e-9);
  if (cleaned.length < 3) return [];
  if (isConvexRing(cleaned)) return [orient(cleaned, true)];

  const triangles = triangulate(cleaned);
  if (!triangles.length) {
    const hull = convexHull(cleaned);
    return hull.length >= 3 ? [hull] : [];
  }
  return mergeConvex(triangles);
}
