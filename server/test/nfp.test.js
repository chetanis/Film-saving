import test from 'node:test';
import assert from 'node:assert/strict';
import ClipperLib from 'clipper-lib';

import { noFitPolygon, prepareShape, convexMinkowski, innerFitRect } from '../src/geom/nfp.js';
import { convexDecompose } from '../src/geom/decompose.js';
import { area, bounds, isConvexRing, signedArea, translate, orient } from '../src/geom/polygon.js';
import { toClipper, intersection } from '../src/geom/clipper.js';

const L_SHAPE = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 100, y: 40 },
  { x: 40, y: 40 },
  { x: 40, y: 100 },
  { x: 0, y: 100 },
];

const C_SHAPE = [
  { x: 0, y: 0 },
  { x: 80, y: 0 },
  { x: 80, y: 20 },
  { x: 25, y: 20 },
  { x: 25, y: 50 },
  { x: 80, y: 50 },
  { x: 80, y: 70 },
  { x: 0, y: 70 },
];

const T_SHAPE = [
  { x: 0, y: 0 },
  { x: 60, y: 0 },
  { x: 60, y: 18 },
  { x: 39, y: 18 },
  { x: 39, y: 62 },
  { x: 21, y: 62 },
  { x: 21, y: 18 },
  { x: 0, y: 18 },
];

function star(cx, cy, outer, inner, points) {
  const pts = [];
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = (Math.PI * i) / points - Math.PI / 2;
    pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  return pts;
}

/** 1 = strictly inside the ring set, 0 = strictly outside, null = on a boundary. */
function classify(rings, pt) {
  const p = { X: Math.round(pt.x * 1e4), Y: Math.round(pt.y * 1e4) };
  let winding = 0;
  for (const ring of rings) {
    const res = ClipperLib.Clipper.PointInPolygon(p, toClipper(ring));
    if (res === -1) return null;
    if (res === 1) winding += signedArea(ring) > 0 ? 1 : -1;
  }
  return winding !== 0 ? 1 : 0;
}

/** Exact overlap area of A and (B + t). */
function overlapArea(a, b, t) {
  const moved = translate(b, t.x, t.y);
  return intersection([a], [moved]).reduce((s, p) => s + area(p), 0);
}

function bruteForceCheck(a, b, step = 3) {
  const nfp = noFitPolygon(prepareShape([a]), prepareShape([b]));
  assert.ok(nfp.length > 0, 'NFP must not be empty');

  const ab = bounds(a);
  const bb = bounds(b);
  const pad = 8;
  let checked = 0;
  const failures = [];

  for (let x = ab.minX - bb.width - pad; x <= ab.maxX + bb.width + pad; x += step) {
    for (let y = ab.minY - bb.height - pad; y <= ab.maxY + bb.height + pad; y += step) {
      const t = { x, y };
      const cls = classify(nfp, t);
      if (cls === null) continue; // exactly on the NFP boundary: touching, ambiguous
      const ov = overlapArea(a, b, t);
      checked++;
      // Meaningful overlap must be reported as inside; a clear gap as outside.
      if (ov > 0.5 && cls !== 1) failures.push({ t, ov, cls, why: 'overlap not detected' });
      if (ov === 0 && cls !== 0) failures.push({ t, ov, cls, why: 'phantom overlap' });
    }
  }
  return { checked, failures };
}

test('convexMinkowski matches the definition for two convex polygons', () => {
  const p = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 6 },
    { x: 0, y: 6 },
  ];
  const q = [
    { x: 0, y: 0 },
    { x: 4, y: 0 },
    { x: 2, y: 5 },
  ];
  const sum = convexMinkowski(p, q);
  const b = bounds(sum);
  assert.equal(b.minX, 0);
  assert.equal(b.maxX, 14);
  assert.equal(b.minY, 0);
  assert.equal(b.maxY, 11);
  assert.ok(isConvexRing(sum));
});

test('convexDecompose yields convex pieces that preserve total area', () => {
  for (const [name, ring] of [
    ['L', L_SHAPE],
    ['C', C_SHAPE],
    ['T', T_SHAPE],
    ['star', star(0, 0, 50, 22, 7)],
  ]) {
    const pieces = convexDecompose(ring);
    assert.ok(pieces.length > 0, `${name}: expected pieces`);
    for (const piece of pieces) {
      assert.ok(isConvexRing(piece), `${name}: piece is not convex`);
      assert.ok(signedArea(piece) > 0, `${name}: piece has wrong orientation`);
    }
    const total = pieces.reduce((s, p) => s + area(p), 0);
    assert.ok(
      Math.abs(total - area(ring)) < area(ring) * 1e-6,
      `${name}: decomposed area ${total} != ring area ${area(ring)}`,
    );
  }
});

test('convexDecompose collapses triangles into fewer convex pieces', () => {
  const ring = C_SHAPE;
  const pieces = convexDecompose(ring);
  // 8 vertices triangulate to 6 triangles; the merge should do better than that.
  assert.ok(pieces.length < 6, `expected fewer than 6 pieces, got ${pieces.length}`);
});

test('NFP of concave shapes agrees with brute-force overlap testing', () => {
  const cases = [
    ['L vs square', L_SHAPE, [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 30 }, { x: 0, y: 30 }]],
    ['L vs L', L_SHAPE, L_SHAPE],
    ['C vs T', C_SHAPE, T_SHAPE],
    ['T vs C', T_SHAPE, C_SHAPE],
    ['star vs star', star(0, 0, 40, 18, 5), star(0, 0, 30, 13, 6)],
    ['C vs star', C_SHAPE, star(0, 0, 25, 11, 5)],
  ];

  for (const [name, a, b] of cases) {
    const { checked, failures } = bruteForceCheck(a, b);
    assert.ok(checked > 500, `${name}: only ${checked} samples`);
    assert.equal(
      failures.length,
      0,
      `${name}: ${failures.length}/${checked} mismatches, e.g. ${JSON.stringify(failures.slice(0, 3))}`,
    );
  }
});

test('NFP handles multi-contour (disjoint) shapes', () => {
  const left = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 40 }, { x: 0, y: 40 }];
  const right = translate(left, 50, 0);
  const probe = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  const nfp = noFitPolygon(prepareShape([left, right]), prepareShape([probe]));

  // Inside the gap between the two bars: no overlap.
  assert.equal(classify(nfp, { x: 30, y: 10 }), 0);
  // Squarely on the left bar: overlap.
  assert.equal(classify(nfp, { x: 5, y: 10 }), 1);
  // Squarely on the right bar: overlap.
  assert.equal(classify(nfp, { x: 55, y: 10 }), 1);
});

test('innerFitRect reports the exact feasible translation window', () => {
  const bin = { minX: 0, minY: 0, maxX: 300, maxY: 1000 };
  const partBounds = { minX: -10, minY: 5, maxX: 40, maxY: 105 };
  const ifr = innerFitRect(bin, partBounds);
  assert.deepEqual(
    { minX: ifr.minX, maxX: ifr.maxX, minY: ifr.minY, maxY: ifr.maxY },
    { minX: 10, maxX: 260, minY: -5, maxY: 895 },
  );
  assert.equal(innerFitRect({ minX: 0, minY: 0, maxX: 20, maxY: 1000 }, partBounds), null);
});

test('orientation helper is stable', () => {
  const ring = orient(L_SHAPE, true);
  assert.ok(signedArea(ring) > 0);
  assert.ok(signedArea(orient(ring, false)) < 0);
});
