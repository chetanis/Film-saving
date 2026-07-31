/**
 * Shared geometry for the exporters.
 *
 * A placement is `{ x, y, rotation }` meaning: rotate the design about its own
 * origin, then translate. The design's origin is the top-left of its artwork
 * bounding box (parse.js re-origins every design), and `source.originMm` records
 * where that sat inside the original SVG. Composing those two facts is what lets
 * us drop the *untouched original artwork* onto the sheet at exactly the spot
 * the nester picked — no re-drawing, no fidelity loss.
 */
import { rotateDeg, translate, boundsOfMany } from '../geom/polygon.js';

export function placementTransform(placement, design) {
  const origin = design.source?.originMm || { x: 0, y: 0 };
  return {
    rotationDeg: placement.rotation,
    // Applied as: translate(x, y) rotate(θ) translate(-originX, -originY)
    translate: { x: placement.x, y: placement.y },
    artworkOrigin: origin,
  };
}

/** The design's nesting contours, transformed into roll coordinates. */
export function placedContours(placement, design) {
  const rings = (design.contours || []).map((r) => rotateDeg(r, placement.rotation));
  return rings.map((r) => translate(r, placement.x, placement.y));
}

export function placedHoles(placement, design) {
  const rings = (design.holes || []).map((r) => rotateDeg(r, placement.rotation));
  return rings.map((r) => translate(r, placement.x, placement.y));
}

/** Actual extent of the placed artwork — used to sanity-check the sheet size. */
export function sheetBounds(placements, designsById) {
  const all = [];
  for (const p of placements) {
    const design = designsById.get(p.designId);
    if (!design) continue;
    for (const ring of placedContours(p, design)) all.push(ring);
  }
  return all.length ? boundsOfMany(all) : { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
}

export function ringToPathData(ring, precision = 3) {
  if (!ring.length) return '';
  const f = (n) => {
    const v = n.toFixed(precision);
    return v.replace(/\.?0+$/, '') || '0';
  };
  let d = `M${f(ring[0].x)},${f(ring[0].y)}`;
  for (let i = 1; i < ring.length; i++) d += `L${f(ring[i].x)},${f(ring[i].y)}`;
  return `${d}Z`;
}
