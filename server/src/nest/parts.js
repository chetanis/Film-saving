/**
 * Turn a list of designs + material settings into the concrete parts the
 * nester works with.
 *
 * Two ideas do most of the work here:
 *
 *  - **Keep-out outlines.** Each design's silhouette is inflated by
 *    `bleed + spacing/2`. Two parts are then legal exactly when their keep-out
 *    outlines do not overlap, which means the real artwork ends up at least
 *    `spacing` apart. All collision logic reduces to plain overlap tests.
 *
 *  - **Variants, not instances.** A "variant" is (design, rotation angle).
 *    50 copies of one design at the same angle share a single variant, so the
 *    expensive NFP work is paid once per variant *pair*, not per part pair.
 *    This is what makes quantity-heavy gang sheets tractable.
 */
import { boundsOfMany, area, limitVertices, rotateDeg, simplifyClosed } from '../geom/polygon.js';
import { normalizeOuters, offset, union } from '../geom/clipper.js';
import { prepareShape } from '../geom/nfp.js';

export const ROTATION_MODES = {
  none: 'No rotation',
  flip: '180° flip only',
  quarter: '90° steps',
  free: 'Free rotation',
};

export function anglesFor(mode, stepDeg) {
  switch (mode) {
    case 'none':
      return [0];
    case 'flip':
      return [0, 180];
    case 'quarter':
      return [0, 90, 180, 270];
    case 'free': {
      const step = Math.max(1, Math.min(180, stepDeg || 15));
      const out = [];
      for (let a = 0; a < 360 - 1e-9; a += step) out.push(Math.round(a * 1000) / 1000);
      return out.length ? out : [0];
    }
    default:
      return [0];
  }
}

/**
 * @param {Array<{id, contours, holes, quantity, rotation}>} designs
 * @param {object} config
 * @returns {{variants, variantsByDesign, parts, partAreaMm2, errors}}
 */
export function buildParts(designs, config) {
  const {
    spacingMm = 3,
    bleedMm = 0,
    rotationStepDeg = 15,
    curveTolerance = 0.4,
    maxVerticesPerPart = 60,
    rollWidthMm,
    edgeMarginMm = 0,
  } = config;

  const grow = bleedMm + spacingMm / 2;
  const variants = [];
  const variantsByDesign = [];
  const parts = [];
  const errors = [];
  let partAreaMm2 = 0;

  // The usable window for keep-out outlines. A keep-out outline sitting exactly
  // on this edge puts the real artwork `edgeMarginMm` from the roll edge.
  const usableWidth = rollWidthMm - 2 * edgeMarginMm + spacingMm;

  designs.forEach((design, designIdx) => {
    const quantity = Math.max(0, Math.floor(design.quantity ?? 1));
    if (quantity === 0) {
      variantsByDesign.push([]);
      return;
    }

    const base = normalizeOuters(union(design.contours, 'nonzero'));
    if (!base.length) {
      errors.push({ designId: design.id, message: 'This design has no usable outline and was skipped.' });
      variantsByDesign.push([]);
      return;
    }

    const keepoutRaw = grow > 0 ? normalizeOuters(offset(base, grow)) : base;
    // Simplifying the keep-out outline is the main NFP speed lever. Tolerance is
    // deliberately coarser than the parse-time one: we only need collision
    // fidelity here, the exported artwork is untouched.
    const keepout = keepoutRaw
      .map((r) => limitVertices(simplifyClosed(r, curveTolerance), maxVerticesPerPart, curveTolerance))
      .filter((r) => r.length >= 3);

    if (!keepout.length) {
      errors.push({ designId: design.id, message: 'This design collapsed to nothing after applying spacing/bleed.' });
      variantsByDesign.push([]);
      return;
    }

    const netArea =
      design.contours.reduce((s, r) => s + area(r), 0) - (design.holes || []).reduce((s, r) => s + area(r), 0);

    const angles = anglesFor(design.rotation || 'none', rotationStepDeg);
    const ids = [];
    let anyFits = false;

    for (const angle of angles) {
      const rings = keepout.map((r) => rotateDeg(r, angle));
      const bounds = boundsOfMany(rings);
      const fits = bounds.width <= usableWidth + 1e-6;
      if (fits) anyFits = true;
      const index = variants.length;
      variants.push({
        index,
        designIdx,
        designId: design.id,
        angle,
        rings,
        bounds,
        fits,
        prepared: prepareShape(rings),
      });
      ids.push(index);
    }

    if (!anyFits) {
      const narrowest = Math.min(...ids.map((i) => variants[i].bounds.width));
      errors.push({
        designId: design.id,
        message:
          `"${design.name || design.id}" is ${narrowest.toFixed(1)} mm wide at its best rotation but only ` +
          `${usableWidth.toFixed(1)} mm of roll width is usable. Widen the roll, reduce the margin/spacing, ` +
          'or allow rotation.',
      });
      variantsByDesign.push(ids);
      return;
    }

    variantsByDesign.push(ids);
    for (let i = 0; i < quantity; i++) {
      parts.push({ index: parts.length, designIdx, designId: design.id, instance: i, areaMm2: netArea });
      partAreaMm2 += netArea;
    }
  });

  // Big-parts-first is a well-established nesting heuristic and gives the GA a
  // strong individual to start from.
  const seedOrder = parts
    .map((p) => p.index)
    .sort((a, b) => parts[b].areaMm2 - parts[a].areaMm2 || a - b);

  return { variants, variantsByDesign, parts, partAreaMm2, errors, seedOrder, usableWidth };
}
