/**
 * Bottom-left placement of one candidate solution using no-fit polygons.
 *
 * For each part, in the order the GA proposes:
 *   feasible = innerFitRect(bin)  -  union of NFPs of everything already placed
 * The optimum of a linear objective over a polygon is always at a vertex, so we
 * only evaluate the vertices of `feasible` and keep the best by
 * (resulting roll length, then y, then x).
 *
 * Three things keep this fast enough to sit inside a genetic algorithm:
 *  - NFPs are cached per *variant pair*, in Clipper's integer space, so
 *    duplicate parts cost nothing and the hot loop does no unit conversion.
 *  - The search window only ever covers a band around the current frontier,
 *    so cost per part stays flat instead of growing with the roll length.
 *  - Placed parts whose NFP bounding box cannot reach that window are skipped
 *    before any polygon work happens.
 */
import { differenceRaw, SCALE } from '../geom/clipper.js';
import { innerFitRect, noFitPolygon } from '../geom/nfp.js';
import { rectsIntersect } from '../geom/polygon.js';

const EPS = 1e-6;

/**
 * How far back up the roll we look for a gap, relative to the part's height.
 * Unbounded look-back makes per-part cost grow with roll length (a 100-part
 * sheet spends most of its time re-scanning film that is already full); this
 * window keeps it flat while still letting parts drop into recent gaps.
 */
const LOOKBACK_FACTOR = 4;
const LOOKBACK_MIN_MM = 250;

export class NfpCache {
  constructor() {
    this.map = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  /** @returns Clipper-space integer paths for NFP(a, b). */
  get(a, b) {
    const key = a.index * 100000 + b.index;
    const hit = this.map.get(key);
    if (hit) {
      this.hits++;
      return hit;
    }
    this.misses++;
    const rings = noFitPolygon(a.prepared, b.prepared);
    const paths = rings.map((ring) => ring.map((p) => ({ X: Math.round(p.x * SCALE), Y: Math.round(p.y * SCALE) })));
    this.map.set(key, paths);
    return paths;
  }
}

/**
 * @param {number[]} order         part indices, in placement order
 * @param {number[]} variantOfPart part index -> variant index
 * @returns {{placements, usedLengthMm, contentMaxY}|null} null if some part cannot fit the roll width
 */
export function placeParts(order, variantOfPart, ctx) {
  const { variants, parts, binRect, nfpCache, spacingMm, edgeMarginMm } = ctx;

  const placed = [];
  const placements = [];
  let frontierY = binRect.minY;

  for (const partIdx of order) {
    const variant = variants[variantOfPart[partIdx]];
    if (!variant || !variant.fits) return null;

    const vb = variant.bounds;

    // Never search further down the roll than "entirely past everything placed
    // so far" — that position is always collision-free, so a solution always
    // exists. And never look further back than a few part-heights, so the cost
    // of placing part N does not grow with N.
    const lookback = Math.max(LOOKBACK_MIN_MM, vb.height * LOOKBACK_FACTOR);
    const searchRect = {
      minX: binRect.minX,
      maxX: binRect.maxX,
      minY: Math.max(binRect.minY, frontierY - lookback),
      maxY: frontierY + vb.height + EPS,
    };
    const ifr = innerFitRect(searchRect, vb);
    if (!ifr) return null;

    const clips = [];
    for (const p of placed) {
      // Bounds of NFP(placed, current) in translation space, without building it.
      const nfpRect = {
        minX: p.bounds.minX - vb.maxX,
        maxX: p.bounds.maxX - vb.minX,
        minY: p.bounds.minY - vb.maxY,
        maxY: p.bounds.maxY - vb.minY,
      };
      if (!rectsIntersect(nfpRect, ifr)) continue;

      const dx = Math.round(p.t.x * SCALE);
      const dy = Math.round(p.t.y * SCALE);
      for (const path of nfpCache.get(p.variant, variant)) {
        const moved = new Array(path.length);
        for (let k = 0; k < path.length; k++) moved[k] = { X: path[k].X + dx, Y: path[k].Y + dy };
        clips.push(moved);
      }
    }

    const x0 = Math.round(ifr.minX * SCALE);
    const y0 = Math.round(ifr.minY * SCALE);
    const x1 = Math.round(ifr.maxX * SCALE);
    const y1 = Math.round(ifr.maxY * SCALE);
    const window = [[{ X: x0, Y: y0 }, { X: x1, Y: y0 }, { X: x1, Y: y1 }, { X: x0, Y: y1 }]];
    const feasible = differenceRaw(window, clips);

    let best = null;
    for (const ring of feasible) {
      for (const raw of ring) {
        const px = raw.X / SCALE;
        const py = raw.Y / SCALE;
        if (px < ifr.minX - EPS || px > ifr.maxX + EPS || py < ifr.minY - EPS || py > ifr.maxY + EPS) continue;
        const newFrontier = Math.max(frontierY, py + vb.maxY);
        if (
          best === null ||
          newFrontier < best.frontier - EPS ||
          (newFrontier < best.frontier + EPS &&
            (py < best.t.y - EPS || (py < best.t.y + EPS && px < best.t.x - EPS)))
        ) {
          best = { t: { x: px, y: py }, frontier: newFrontier };
        }
      }
    }

    if (best === null) {
      // Numerically degenerate feasible region: fall back to the guaranteed-free
      // row just past everything placed so far.
      const t = { x: ifr.minX, y: frontierY - vb.minY + EPS };
      best = { t, frontier: t.y + vb.maxY };
    }

    const worldBounds = {
      minX: best.t.x + vb.minX,
      maxX: best.t.x + vb.maxX,
      minY: best.t.y + vb.minY,
      maxY: best.t.y + vb.maxY,
    };
    placed.push({ variant, t: best.t, bounds: worldBounds });
    placements.push({
      designId: parts[partIdx].designId,
      designIdx: parts[partIdx].designIdx,
      instance: parts[partIdx].instance,
      partIndex: partIdx,
      rotation: variant.angle,
      // Reported in artwork space: rotate the design about its own origin, then
      // translate. The keep-out inflation is symmetric, so the same transform
      // positions the original artwork.
      x: best.t.x,
      y: best.t.y,
      keepoutBounds: worldBounds,
    });
    frontierY = Math.max(frontierY, worldBounds.maxY);
  }

  // Keep-out outlines are inflated by spacing/2, so the real (bleed) extent of
  // the artwork is that much shorter. Add the trailing edge margin back on.
  const contentMaxY = placements.length ? frontierY - spacingMm / 2 : 0;
  const usedLengthMm = placements.length ? contentMaxY + edgeMarginMm : 0;

  return { placements, usedLengthMm, contentMaxY };
}
