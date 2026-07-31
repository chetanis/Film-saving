/**
 * Shelf packing of bounding boxes — the v0 nester.
 *
 * It ignores shape entirely and just stacks bounding boxes into rows. That
 * makes it fast, totally predictable, and a genuinely useful baseline: the
 * utilisation it reports is the "before" number that the NFP nester has to
 * beat, and it is the safe fallback when the GA cannot run.
 */
import { placeParts } from './place.js';

function chooseVariant(variantIds, variants, usableWidth) {
  let best = null;
  for (const id of variantIds) {
    const v = variants[id];
    if (!v.fits || v.bounds.width > usableWidth + 1e-6) continue;
    // Short rows waste less roll; break ties towards the narrower box.
    const score = v.bounds.height * 1000 + v.bounds.width;
    if (best === null || score < best.score) best = { id, score };
  }
  return best ? best.id : null;
}

export function shelfNest(ctx) {
  const { variants, variantsByDesign, parts, binRect, spacingMm, edgeMarginMm } = ctx;
  const usableWidth = binRect.maxX - binRect.minX;

  const variantOfPart = new Array(parts.length).fill(-1);
  for (const part of parts) {
    const id = chooseVariant(variantsByDesign[part.designIdx], variants, usableWidth);
    if (id === null) return null;
    variantOfPart[part.index] = id;
  }

  // Tallest first keeps rows from being padded out by one oversized part.
  const order = parts
    .map((p) => p.index)
    .sort((a, b) => {
      const ha = variants[variantOfPart[a]].bounds.height;
      const hb = variants[variantOfPart[b]].bounds.height;
      return hb - ha || variants[variantOfPart[b]].bounds.width - variants[variantOfPart[a]].bounds.width || a - b;
    });

  const placements = [];
  let shelfY = binRect.minY;
  let shelfHeight = 0;
  let cursorX = binRect.minX;

  for (const partIdx of order) {
    const variant = variants[variantOfPart[partIdx]];
    const vb = variant.bounds;

    if (cursorX + vb.width > binRect.maxX + 1e-6 && cursorX > binRect.minX) {
      shelfY += shelfHeight;
      shelfHeight = 0;
      cursorX = binRect.minX;
    }

    const t = { x: cursorX - vb.minX, y: shelfY - vb.minY };
    placements.push({
      designId: parts[partIdx].designId,
      designIdx: parts[partIdx].designIdx,
      instance: parts[partIdx].instance,
      partIndex: partIdx,
      rotation: variant.angle,
      x: t.x,
      y: t.y,
      keepoutBounds: {
        minX: t.x + vb.minX,
        maxX: t.x + vb.maxX,
        minY: t.y + vb.minY,
        maxY: t.y + vb.maxY,
      },
    });

    cursorX += vb.width;
    shelfHeight = Math.max(shelfHeight, vb.height);
  }

  const frontierY = placements.reduce((m, p) => Math.max(m, p.keepoutBounds.maxY), binRect.minY);
  const contentMaxY = placements.length ? frontierY - spacingMm / 2 : 0;

  return {
    placements,
    usedLengthMm: placements.length ? contentMaxY + edgeMarginMm : 0,
    contentMaxY,
    variantOfPart,
    order,
  };
}

/**
 * Re-run the shelf solution through the real NFP placer. Same ordering and
 * rotations, but every part slides up into the first gap that fits — a cheap
 * way to seed the GA with something already better than pure shelf packing.
 */
export function shelfSeededPlacement(ctx) {
  const shelf = shelfNest(ctx);
  if (!shelf) return null;
  const nested = placeParts(shelf.order, shelf.variantOfPart, ctx);
  return { shelf, nested };
}
