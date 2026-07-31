/**
 * Genetic algorithm over (placement order, rotation per part).
 *
 * The placer itself is deterministic and greedy; the GA's job is to search the
 * two things the greedy step cannot decide for itself. It is an *anytime*
 * algorithm: the best solution so far is always available, which is what lets
 * the UI stream a live preview and lets the operator stop whenever the number
 * stops moving.
 */
import { NfpCache, placeParts } from './place.js';

/** Small deterministic PRNG so runs are reproducible when a seed is given. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function random() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createGaContext(built, config) {
  const { rollWidthMm, spacingMm = 3, edgeMarginMm = 0 } = config;

  // Keep-out outlines live in a window inflated by spacing/2 on each side, so
  // that the real artwork ends up exactly `edgeMarginMm` from the roll edges.
  const binRect = {
    minX: edgeMarginMm - spacingMm / 2,
    maxX: rollWidthMm - edgeMarginMm + spacingMm / 2,
    minY: edgeMarginMm - spacingMm / 2,
    maxY: Number.POSITIVE_INFINITY,
  };

  return {
    variants: built.variants,
    variantsByDesign: built.variantsByDesign,
    parts: built.parts,
    seedOrder: built.seedOrder,
    partAreaMm2: built.partAreaMm2,
    binRect,
    spacingMm,
    edgeMarginMm,
    rollWidthMm,
    nfpCache: new NfpCache(),
  };
}

function allowedVariants(ctx, partIdx) {
  const part = ctx.parts[partIdx];
  return ctx.variantsByDesign[part.designIdx].filter((id) => ctx.variants[id].fits);
}

function seedVariantOfPart(ctx, pick) {
  const out = new Array(ctx.parts.length).fill(-1);
  for (const part of ctx.parts) {
    const ids = allowedVariants(ctx, part.index);
    out[part.index] = ids.length ? pick(ids) : -1;
  }
  return out;
}

/**
 * @param {object} ctx        from createGaContext
 * @param {object} options    { populationSize, mutationRate, timeBudgetMs, stallGenerations, seed, seedSolutions }
 * @param {object} hooks      { shouldStop(), onProgress(evt) }
 */
export function runGeneticNest(ctx, options = {}, hooks = {}) {
  const {
    populationSize = 10,
    mutationRate = 0.12,
    timeBudgetMs = 45000,
    stallGenerations = 12,
    seed = 1,
    seedSolutions = [],
  } = options;
  const shouldStop = hooks.shouldStop || (() => false);
  const onProgress = hooks.onProgress || (() => {});

  const random = mulberry32(seed);
  const startedAt = Date.now();
  const timeUp = () => Date.now() - startedAt >= timeBudgetMs;

  const allowedCache = ctx.parts.map((p) => allowedVariants(ctx, p.index));
  const randomAllowed = (partIdx) => {
    const ids = allowedCache[partIdx];
    return ids.length ? ids[Math.floor(random() * ids.length) % ids.length] : -1;
  };

  // --- initial population -------------------------------------------------
  const smallestBox = seedVariantOfPart(ctx, (ids) => {
    let best = ids[0];
    for (const id of ids) {
      const a = ctx.variants[id].bounds;
      const b = ctx.variants[best].bounds;
      if (a.height < b.height - 1e-9 || (Math.abs(a.height - b.height) < 1e-9 && a.width < b.width)) best = id;
    }
    return best;
  });
  const firstAngle = seedVariantOfPart(ctx, (ids) => ids[0]);

  const population = [
    { order: ctx.seedOrder.slice(), variantOfPart: smallestBox.slice() },
    { order: ctx.seedOrder.slice(), variantOfPart: firstAngle.slice() },
    ...seedSolutions.map((s) => ({ order: s.order.slice(), variantOfPart: s.variantOfPart.slice() })),
  ];
  while (population.length < populationSize) {
    population.push(mutate({ order: ctx.seedOrder.slice(), variantOfPart: smallestBox.slice() }, 0.5));
  }

  /**
   * Order and rotation are mutated at separate rates on purpose. Reordering is
   * cheap — it reuses NFPs already in the cache. Changing a rotation invents a
   * new variant pair and forces fresh NFP computation, which is the single most
   * expensive thing this search can do. So when we turn the heat up to escape a
   * local optimum, we agitate the ordering and leave rotations alone.
   */
  function mutate(individual, orderRate = mutationRate, rotationRate = mutationRate) {
    const order = individual.order.slice();
    const variantOfPart = individual.variantOfPart.slice();
    for (let i = 0; i < order.length; i++) {
      if (random() < orderRate && i + 1 < order.length) {
        const tmp = order[i];
        order[i] = order[i + 1];
        order[i + 1] = tmp;
      }
      if (random() < rotationRate) {
        const v = randomAllowed(order[i]);
        if (v >= 0) variantOfPart[order[i]] = v;
      }
    }
    return { order, variantOfPart };
  }

  function shuffled(order) {
    const out = order.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }


  /** Order crossover: prefix from `a`, the rest in `b`'s relative order. */
  function mate(a, b) {
    const n = a.order.length;
    const cut = 1 + Math.floor(random() * Math.max(1, n - 1));
    const order = a.order.slice(0, cut);
    const seen = new Set(order);
    for (const gene of b.order) if (!seen.has(gene)) order.push(gene);
    const variantOfPart = a.variantOfPart.slice();
    for (let i = cut; i < order.length; i++) variantOfPart[order[i]] = b.variantOfPart[order[i]];
    return { order, variantOfPart };
  }

  /** Rank-weighted pick: better individuals are likelier, but never certain. */
  function select(sorted) {
    const n = sorted.length;
    const r = random();
    const idx = Math.floor(n * (1 - Math.sqrt(1 - r)));
    return sorted[Math.min(n - 1, Math.max(0, idx))];
  }

  let best = null;
  let generation = 0;
  let evaluations = 0;
  let stalled = 0;
  let lastGenerationBest = Number.POSITIVE_INFINITY;
  let stopReason = 'completed';

  const evaluate = (individual) => {
    if (individual.fitness !== undefined) return individual;
    const result = placeParts(individual.order, individual.variantOfPart, ctx);
    evaluations++;
    individual.fitness = result ? result.usedLengthMm : Number.POSITIVE_INFINITY;
    individual.result = result;
    return individual;
  };

  const utilizationOf = (usedLengthMm) =>
    usedLengthMm > 0 ? ctx.partAreaMm2 / (ctx.rollWidthMm * usedLengthMm) : 0;

  const report = (improved) => {
    onProgress({
      generation,
      evaluations,
      elapsedMs: Date.now() - startedAt,
      bestUsedLengthMm: best ? best.fitness : null,
      utilization: best ? utilizationOf(best.fitness) : 0,
      nfpCache: { size: ctx.nfpCache.map.size, hits: ctx.nfpCache.hits, misses: ctx.nfpCache.misses },
      improved,
      placements: improved && best ? best.result.placements : undefined,
    });
  };

  while (true) {
    for (const individual of population) {
      if (shouldStop()) {
        stopReason = 'cancelled';
        break;
      }
      if (timeUp()) {
        stopReason = 'time-budget';
        break;
      }
      evaluate(individual);
      if (best === null || individual.fitness < best.fitness - 1e-9) {
        best = individual;
        report(true);
      }
    }

    if (best === null) return null; // nothing could be placed at all
    if (stopReason !== 'completed') break;

    const sorted = population.filter((i) => Number.isFinite(i.fitness)).sort((a, b) => a.fitness - b.fitness);
    if (!sorted.length) return null;

    generation++;
    report(false);

    // Stall = a whole generation went by without the best solution improving.
    if (best.fitness < lastGenerationBest - 1e-9) {
      lastGenerationBest = best.fitness;
      stalled = 0;
    } else {
      stalled++;
    }
    if (stalled >= stallGenerations) {
      stopReason = 'stalled';
      break;
    }

    // The elite carries its fitness across so it is not re-placed every round.
    const elite = {
      order: sorted[0].order.slice(),
      variantOfPart: sorted[0].variantOfPart.slice(),
      fitness: sorted[0].fitness,
      result: sorted[0].result,
    };
    const next = [elite];

    // Elitism plus a small population converges fast and then sits still. Once
    // progress stalls, agitate the ordering so the remaining time budget keeps
    // buying search instead of re-testing the same layout.
    const heat = Math.min(0.55, mutationRate * (1 + stalled));
    if (stalled >= 3) {
      next.push(mutate({ order: shuffled(sorted[0].order), variantOfPart: elite.variantOfPart.slice() }, 0.3, 0));
    }

    while (next.length < populationSize) {
      const male = select(sorted);
      const female = select(sorted);
      next.push(mutate(mate(male, female), heat));
      if (next.length < populationSize) next.push(mutate(mate(female, male), heat));
    }
    population.length = 0;
    population.push(...next);
  }

  return {
    placements: best.result.placements,
    usedLengthMm: best.result.usedLengthMm,
    contentMaxY: best.result.contentMaxY,
    utilization: utilizationOf(best.fitness),
    generations: generation,
    evaluations,
    stopReason,
    elapsedMs: Date.now() - startedAt,
    nfpCache: { size: ctx.nfpCache.map.size, hits: ctx.nfpCache.hits, misses: ctx.nfpCache.misses },
  };
}
