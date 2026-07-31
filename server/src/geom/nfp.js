/**
 * No-fit polygon (NFP) and inner-fit rectangle (IFR).
 *
 * NFP(A, B) is the set of translations `t` for which `B + t` overlaps `A`.
 * Mathematically that set is exactly the Minkowski sum A (+) (-B), for
 * arbitrary shapes. Keeping the NFP in *translation space* (rather than
 * "where B's first vertex goes", as SVGnest does) removes a whole class of
 * off-by-one-vertex bugs: a placement is legal iff its translation lies
 * strictly outside every NFP.
 *
 * We compute it by convex decomposition rather than clipper's MinkowskiSum,
 * which is not reliable for concave input (see geom/clipper.js).
 */
import { convexHull, negate, orient } from './polygon.js';
import { convexDecompose } from './decompose.js';
import { union } from './clipper.js';

/** Minkowski sum of two convex rings: hull of pairwise vertex sums. */
export function convexMinkowski(p, q) {
  const pts = [];
  for (const a of p) {
    for (const b of q) pts.push({ x: a.x + b.x, y: a.y + b.y });
  }
  return convexHull(pts);
}

/**
 * Precompute the convex decomposition of a shape (a list of outer rings, so
 * multi-piece designs work) plus the decomposition of its negation.
 * NFP distributes over both unions, so a shape made of several disjoint
 * contours is handled exactly.
 */
export function prepareShape(rings) {
  const pieces = [];
  const negPieces = [];
  for (const ring of rings) {
    for (const piece of convexDecompose(ring)) {
      pieces.push(piece);
      negPieces.push(orient(negate(piece), true));
    }
  }
  return { pieces, negPieces };
}

/**
 * NFP of two prepared shapes, as a set of Clipper rings (outers positive,
 * holes negative). `t` is a legal placement for B against A iff `t` is not
 * strictly inside this region.
 */
export function noFitPolygon(shapeA, shapeB) {
  const parts = [];
  for (const a of shapeA.pieces) {
    for (const nb of shapeB.negPieces) {
      const sum = convexMinkowski(a, nb);
      if (sum.length >= 3) parts.push(sum);
    }
  }
  if (!parts.length) return [];
  return union(parts);
}

/**
 * Inner-fit rectangle: the translations that keep a part fully inside an
 * axis-aligned bin. The bin is always a rectangle here (a roll of material),
 * so this is analytic — no polygon work needed.
 *
 * Returns null when the part cannot fit the bin at this rotation.
 */
export function innerFitRect(binRect, partBounds) {
  const minX = binRect.minX - partBounds.minX;
  const maxX = binRect.maxX - partBounds.maxX;
  const minY = binRect.minY - partBounds.minY;
  const maxY = binRect.maxY - partBounds.maxY;
  if (maxX < minX || maxY < minY) return null;
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}
