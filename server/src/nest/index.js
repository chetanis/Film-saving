/**
 * Nesting entry point. Both algorithms sit behind one interface so the shelf
 * baseline and the NFP/GA nester are directly comparable — the API returns the
 * shelf number alongside the final one, which is the concrete "material saved"
 * figure the operator cares about.
 */
import { buildParts } from './parts.js';
import { createGaContext, runGeneticNest } from './ga.js';
import { shelfNest } from './shelf.js';
import { placeParts } from './place.js';

export const DEFAULT_CONFIG = {
  rollWidthMm: 560,
  spacingMm: 3,
  bleedMm: 0,
  edgeMarginMm: 5,
  rotationStepDeg: 15,
  algorithm: 'nfp',
  timeBudgetMs: 45000,
  populationSize: 10,
  mutationRate: 0.12,
  stallGenerations: 12,
  curveTolerance: 0.4,
  maxVerticesPerPart: 60,
  seed: 1,
};

export function normalizeConfig(input = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...input };
  const clamp = (v, lo, hi, dflt) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
  };
  cfg.rollWidthMm = clamp(cfg.rollWidthMm, 10, 10000, DEFAULT_CONFIG.rollWidthMm);
  cfg.spacingMm = clamp(cfg.spacingMm, 0, 200, DEFAULT_CONFIG.spacingMm);
  cfg.bleedMm = clamp(cfg.bleedMm, 0, 100, DEFAULT_CONFIG.bleedMm);
  cfg.edgeMarginMm = clamp(cfg.edgeMarginMm, 0, 500, DEFAULT_CONFIG.edgeMarginMm);
  cfg.rotationStepDeg = clamp(cfg.rotationStepDeg, 1, 180, DEFAULT_CONFIG.rotationStepDeg);
  cfg.timeBudgetMs = clamp(cfg.timeBudgetMs, 1000, 15 * 60 * 1000, DEFAULT_CONFIG.timeBudgetMs);
  cfg.populationSize = Math.round(clamp(cfg.populationSize, 4, 60, DEFAULT_CONFIG.populationSize));
  cfg.mutationRate = clamp(cfg.mutationRate, 0.01, 0.9, DEFAULT_CONFIG.mutationRate);
  cfg.stallGenerations = Math.round(clamp(cfg.stallGenerations, 1, 500, DEFAULT_CONFIG.stallGenerations));
  cfg.curveTolerance = clamp(cfg.curveTolerance, 0.01, 5, DEFAULT_CONFIG.curveTolerance);
  cfg.maxVerticesPerPart = Math.round(clamp(cfg.maxVerticesPerPart, 8, 400, DEFAULT_CONFIG.maxVerticesPerPart));
  if (cfg.algorithm !== 'shelf') cfg.algorithm = 'nfp';
  return cfg;
}

function summarize(ctx, config, result, algorithm, extra = {}) {
  const materialAreaMm2 = config.rollWidthMm * result.usedLengthMm;
  return {
    algorithm,
    placements: result.placements,
    usedLengthMm: result.usedLengthMm,
    rollWidthMm: config.rollWidthMm,
    partAreaMm2: ctx.partAreaMm2,
    materialAreaMm2,
    utilization: materialAreaMm2 > 0 ? ctx.partAreaMm2 / materialAreaMm2 : 0,
    partCount: result.placements.length,
    ...extra,
  };
}

/**
 * @param {Array} designs  [{ id, name, contours, holes, quantity, rotation }]
 * @param {object} rawConfig
 * @param {object} hooks   { shouldStop(), onProgress(evt) }
 */
export function nest(designs, rawConfig = {}, hooks = {}) {
  const config = normalizeConfig(rawConfig);
  const built = buildParts(designs, config);

  if (!built.parts.length) {
    return {
      ok: false,
      errors: built.errors.length
        ? built.errors
        : [{ designId: null, message: 'Nothing to nest — every design has a quantity of zero.' }],
      config,
    };
  }

  const ctx = createGaContext(built, config);

  // Always compute the shelf baseline: it is fast, it is the v0 fallback, and
  // it gives the UI a number to compare the NFP result against.
  const shelf = shelfNest(ctx);
  if (!shelf) {
    return {
      ok: false,
      errors: built.errors.length ? built.errors : [{ designId: null, message: 'No part fits the usable roll width.' }],
      config,
    };
  }
  const baseline = summarize(ctx, config, shelf, 'shelf');

  if (config.algorithm === 'shelf') {
    return { ok: true, errors: built.errors, config, result: baseline, baseline };
  }

  // Seed the GA with the shelf ordering re-run through the real placer, so
  // generation 0 already beats the baseline.
  const seedSolutions = [];
  const shelfSeeded = placeParts(shelf.order, shelf.variantOfPart, ctx);
  if (shelfSeeded) seedSolutions.push({ order: shelf.order, variantOfPart: shelf.variantOfPart });

  const ga = runGeneticNest(
    ctx,
    {
      populationSize: config.populationSize,
      mutationRate: config.mutationRate,
      timeBudgetMs: config.timeBudgetMs,
      stallGenerations: config.stallGenerations,
      seed: config.seed,
      seedSolutions,
    },
    hooks,
  );

  if (!ga) {
    // Cancelled before anything was evaluated: hand back the baseline.
    return {
      ok: true,
      errors: built.errors,
      config,
      result: { ...baseline, stopReason: 'cancelled-early' },
      baseline,
    };
  }

  const result = summarize(ctx, config, ga, 'nfp', {
    generations: ga.generations,
    evaluations: ga.evaluations,
    stopReason: ga.stopReason,
    elapsedMs: ga.elapsedMs,
    nfpCache: ga.nfpCache,
  });

  // Belt and braces: never return something worse than the free baseline.
  const final = result.usedLengthMm <= baseline.usedLengthMm ? result : { ...baseline, stopReason: ga.stopReason };

  return { ok: true, errors: built.errors, config, result: final, baseline };
}

export { buildParts, createGaContext, runGeneticNest, shelfNest, placeParts };
