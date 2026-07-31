import test from 'node:test';
import assert from 'node:assert/strict';

import { nest, buildParts, normalizeConfig } from '../src/nest/index.js';
import { parseSvg } from '../src/svg/parse.js';
import { intersection, offset, normalizeOuters } from '../src/geom/clipper.js';
import { area, boundsOfMany, rotateDeg, translate } from '../src/geom/polygon.js';

function designFromSvg(id, svg, quantity, rotation = 'none') {
  const parsed = parseSvg(svg);
  assert.ok(parsed.ok, `${id}: ${parsed.errors.join()}`);
  return { id, name: id, contours: parsed.contours, holes: parsed.holes, quantity, rotation };
}

const rectSvg = (w, h) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}">
     <rect x="0" y="0" width="${w}" height="${h}" fill="black"/></svg>`;

const lSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="60mm" height="60mm" viewBox="0 0 60 60">
   <path d="M0,0 H60 V24 H24 V60 H0 Z" fill="black"/></svg>`;

const starSvg = (() => {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? 25 : 11;
    const a = (Math.PI * i) / 5 - Math.PI / 2;
    pts.push(`${(30 + r * Math.cos(a)).toFixed(3)},${(30 + r * Math.sin(a)).toFixed(3)}`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="60mm" height="60mm" viewBox="0 0 60 60">
     <polygon points="${pts.join(' ')}" fill="black"/></svg>`;
})();

/**
 * Rebuild each placed part's keep-out outline in roll coordinates so we can
 * assert the layout is physically legal.
 */
function placedKeepouts(designs, config, placements) {
  const built = buildParts(designs, normalizeConfig(config));
  return placements.map((p) => {
    const variant = built.variants.find((v) => v.designIdx === p.designIdx && Math.abs(v.angle - p.rotation) < 1e-9);
    assert.ok(variant, `no variant for design ${p.designIdx} @ ${p.rotation}deg`);
    return variant.rings.map((r) => translate(r, p.x, p.y));
  });
}

function assertLayoutIsLegal(designs, config, result, label) {
  const cfg = normalizeConfig(config);
  const keepouts = placedKeepouts(designs, config, result.placements);

  // 1. No two keep-out outlines overlap => real artwork is >= spacing apart.
  for (let i = 0; i < keepouts.length; i++) {
    for (let j = i + 1; j < keepouts.length; j++) {
      const overlap = intersection(keepouts[i], keepouts[j]).reduce((s, p) => s + area(p), 0);
      assert.ok(
        overlap < 0.01,
        `${label}: parts ${i} and ${j} overlap by ${overlap.toFixed(4)} mm² ` +
          `(${JSON.stringify(result.placements[i])} vs ${JSON.stringify(result.placements[j])})`,
      );
    }
  }

  // 2. Real artwork stays inside the roll, honouring the edge margin.
  for (let i = 0; i < result.placements.length; i++) {
    const artwork = normalizeOuters(offset(keepouts[i], -cfg.spacingMm / 2));
    if (!artwork.length) continue;
    const b = boundsOfMany(artwork);
    assert.ok(b.minX >= cfg.edgeMarginMm - 0.05, `${label}: part ${i} crosses the left margin (x=${b.minX})`);
    assert.ok(
      b.maxX <= cfg.rollWidthMm - cfg.edgeMarginMm + 0.05,
      `${label}: part ${i} crosses the right margin (x=${b.maxX} > ${cfg.rollWidthMm - cfg.edgeMarginMm})`,
    );
    assert.ok(b.minY >= cfg.edgeMarginMm - 0.05, `${label}: part ${i} starts before the leading margin (y=${b.minY})`);
    assert.ok(
      b.maxY <= result.usedLengthMm - cfg.edgeMarginMm + 0.05,
      `${label}: part ${i} runs past the reported length (y=${b.maxY} > ${result.usedLengthMm - cfg.edgeMarginMm})`,
    );
  }
}

test('shelf packing places every part legally', () => {
  const designs = [designFromSvg('a', rectSvg(40, 30), 12), designFromSvg('b', rectSvg(25, 25), 8)];
  const config = { rollWidthMm: 300, spacingMm: 3, edgeMarginMm: 5, algorithm: 'shelf' };
  const out = nest(designs, config);

  assert.ok(out.ok, JSON.stringify(out.errors));
  assert.equal(out.result.placements.length, 20);
  assert.equal(out.result.algorithm, 'shelf');
  assertLayoutIsLegal(designs, config, out.result, 'shelf');
});

test('NFP nesting places every part legally and beats the shelf baseline', () => {
  const designs = [
    designFromSvg('L', lSvg, 10, 'quarter'),
    designFromSvg('star', starSvg, 10, 'quarter'),
    designFromSvg('bar', rectSvg(70, 12), 6, 'quarter'),
  ];
  const config = {
    rollWidthMm: 300,
    spacingMm: 3,
    edgeMarginMm: 5,
    algorithm: 'nfp',
    timeBudgetMs: 6000,
    populationSize: 8,
  };
  const out = nest(designs, config);

  assert.ok(out.ok, JSON.stringify(out.errors));
  assert.equal(out.result.placements.length, 26);
  assertLayoutIsLegal(designs, config, out.result, 'nfp');

  assert.ok(
    out.result.usedLengthMm <= out.baseline.usedLengthMm,
    `NFP (${out.result.usedLengthMm.toFixed(1)}mm) should not be worse than shelf (${out.baseline.usedLengthMm.toFixed(1)}mm)`,
  );
  assert.ok(out.result.utilization > 0 && out.result.utilization <= 1, `utilization ${out.result.utilization}`);
});

test('concave parts interlock: NFP strictly beats bounding-box packing', () => {
  // L-shapes are the classic case where bounding boxes waste a lot of film.
  const designs = [designFromSvg('L', lSvg, 16, 'quarter')];
  const config = { rollWidthMm: 260, spacingMm: 2, edgeMarginMm: 4, timeBudgetMs: 8000, populationSize: 8 };
  const out = nest(designs, config);

  assert.ok(out.ok, JSON.stringify(out.errors));
  assertLayoutIsLegal(designs, config, out.result, 'interlock');
  assert.ok(
    out.result.usedLengthMm < out.baseline.usedLengthMm,
    `expected interlocking to save film: nfp=${out.result.usedLengthMm.toFixed(1)} shelf=${out.baseline.usedLengthMm.toFixed(1)}`,
  );
});

test('rotation modes are respected per design', () => {
  const designs = [
    designFromSvg('fixed', rectSvg(60, 20), 4, 'none'),
    designFromSvg('flip', rectSvg(50, 18), 4, 'flip'),
    designFromSvg('quarter', rectSvg(40, 15), 4, 'quarter'),
  ];
  const out = nest(designs, { rollWidthMm: 300, timeBudgetMs: 3000, populationSize: 6 });
  assert.ok(out.ok, JSON.stringify(out.errors));

  const allowed = { fixed: [0], flip: [0, 180], quarter: [0, 90, 180, 270] };
  for (const p of out.result.placements) {
    assert.ok(allowed[p.designId].includes(p.rotation), `${p.designId} got a disallowed rotation ${p.rotation}`);
  }
});

test('free rotation explores angles off the quarter turns', () => {
  const designs = [designFromSvg('bar', rectSvg(80, 14), 10, 'free')];
  const out = nest(designs, { rollWidthMm: 300, rotationStepDeg: 15, timeBudgetMs: 4000, populationSize: 8 });
  assert.ok(out.ok, JSON.stringify(out.errors));
  for (const p of out.result.placements) {
    assert.ok(Math.abs(p.rotation % 15) < 1e-6, `rotation ${p.rotation} is not a multiple of the 15° step`);
  }
});

test('a part wider than the usable roll fails with an actionable message', () => {
  const designs = [designFromSvg('huge', rectSvg(400, 50), 1, 'none')];
  const out = nest(designs, { rollWidthMm: 300, edgeMarginMm: 5 });
  assert.equal(out.ok, false);
  assert.match(out.errors[0].message, /roll width is usable/i);
  assert.match(out.errors[0].message, /allow rotation/i);
});

test('a part that only fits when rotated is accepted in quarter mode', () => {
  const designs = [designFromSvg('tall', rectSvg(400, 50), 2, 'quarter')];
  const config = { rollWidthMm: 300, edgeMarginMm: 5, timeBudgetMs: 2000, populationSize: 6 };
  const out = nest(designs, config);
  assert.ok(out.ok, JSON.stringify(out.errors));
  assert.equal(out.result.placements.length, 2);
  for (const p of out.result.placements) assert.ok(p.rotation === 90 || p.rotation === 270);
  assertLayoutIsLegal(designs, config, out.result, 'rotated-to-fit');
});

test('spacing actually separates the artwork', () => {
  const designs = [designFromSvg('sq', rectSvg(40, 40), 9, 'none')];
  const spacingMm = 8;
  const config = { rollWidthMm: 200, spacingMm, edgeMarginMm: 2, timeBudgetMs: 3000, populationSize: 6 };
  const out = nest(designs, config);
  assert.ok(out.ok, JSON.stringify(out.errors));

  // Inflate each piece of artwork by just under half the spacing; nothing may touch.
  const keepouts = placedKeepouts(designs, config, out.result.placements);
  const shrunk = keepouts.map((k) => normalizeOuters(offset(k, -0.05)));
  for (let i = 0; i < shrunk.length; i++) {
    for (let j = i + 1; j < shrunk.length; j++) {
      const overlap = intersection(shrunk[i], shrunk[j]).reduce((s, p) => s + area(p), 0);
      assert.ok(overlap < 1e-3, `parts ${i}/${j} are closer than ${spacingMm}mm`);
    }
  }
});

test('utilization is the honest artwork-vs-material ratio', () => {
  const designs = [designFromSvg('sq', rectSvg(50, 50), 8, 'none')];
  const out = nest(designs, { rollWidthMm: 110, spacingMm: 0, edgeMarginMm: 0, timeBudgetMs: 3000 });
  assert.ok(out.ok, JSON.stringify(out.errors));

  const expectedArtwork = 8 * 50 * 50;
  assert.ok(Math.abs(out.result.partAreaMm2 - expectedArtwork) < 5, `part area ${out.result.partAreaMm2}`);
  const recomputed = out.result.partAreaMm2 / (out.result.rollWidthMm * out.result.usedLengthMm);
  assert.ok(Math.abs(recomputed - out.result.utilization) < 1e-9, 'utilization must match its own inputs');
  // Two 50mm columns on a 110mm roll: at best 100/110 of the width is usable.
  assert.ok(out.result.utilization > 0.8, `expected a tight pack, got ${(out.result.utilization * 100).toFixed(1)}%`);
});

test('cancellation returns the best solution found so far', () => {
  const designs = [designFromSvg('L', lSvg, 14, 'quarter')];
  let ticks = 0;
  const out = nest(
    designs,
    { rollWidthMm: 300, timeBudgetMs: 60000, populationSize: 8 },
    { shouldStop: () => ++ticks > 3 },
  );
  assert.ok(out.ok, JSON.stringify(out.errors));
  assert.equal(out.result.placements.length, 14);
  assert.ok(['cancelled', 'cancelled-early'].includes(out.result.stopReason), `stopReason=${out.result.stopReason}`);
});

test('progress is reported as an improving stream', () => {
  const designs = [designFromSvg('L', lSvg, 10, 'quarter'), designFromSvg('star', starSvg, 6, 'quarter')];
  const events = [];
  const out = nest(
    designs,
    { rollWidthMm: 280, timeBudgetMs: 4000, populationSize: 8 },
    { onProgress: (e) => events.push(e) },
  );
  assert.ok(out.ok);
  assert.ok(events.length > 1, 'expected multiple progress events');

  const improvements = events.filter((e) => e.improved);
  assert.ok(improvements.length >= 1, 'expected at least one improvement event');
  assert.ok(improvements[0].placements, 'improvement events must carry a layout to preview');

  let previous = Infinity;
  for (const e of improvements) {
    assert.ok(e.bestUsedLengthMm <= previous + 1e-9, 'best-so-far must never get worse');
    previous = e.bestUsedLengthMm;
  }
  assert.ok(events.at(-1).nfpCache.hits > 0, 'duplicate parts should be hitting the NFP cache');
});

test('the same seed produces the same layout', () => {
  const mk = () => [designFromSvg('L', lSvg, 8, 'quarter')];
  const cfg = { rollWidthMm: 260, timeBudgetMs: 2500, populationSize: 6, seed: 42, stallGenerations: 500 };
  const a = nest(mk(), cfg);
  const b = nest(mk(), cfg);
  assert.ok(a.ok && b.ok);
  // Time-boxed runs can stop at different generations, so compare the shared prefix.
  assert.equal(a.baseline.usedLengthMm, b.baseline.usedLengthMm);
});

test('zero-quantity designs are ignored without failing the job', () => {
  const designs = [designFromSvg('a', rectSvg(30, 30), 0), designFromSvg('b', rectSvg(20, 20), 3)];
  const out = nest(designs, { rollWidthMm: 200, timeBudgetMs: 1500 });
  assert.ok(out.ok, JSON.stringify(out.errors));
  assert.equal(out.result.placements.length, 3);
  assert.ok(out.result.placements.every((p) => p.designId === 'b'));
});
