import test from 'node:test';
import assert from 'node:assert/strict';

import { parseSvg } from '../src/svg/parse.js';
import { area } from '../src/geom/polygon.js';
import { lengthToMm } from '../src/svg/units.js';
import { parseTransform, applyToPoint } from '../src/svg/matrix.js';

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (tol ${tol})`);

test('lengthToMm converts every unit we care about', () => {
  close(lengthToMm('10mm'), 10, 1e-9, 'mm');
  close(lengthToMm('1cm'), 10, 1e-9, 'cm');
  close(lengthToMm('1in'), 25.4, 1e-9, 'in');
  close(lengthToMm('72pt'), 25.4, 1e-9, 'pt');
  close(lengthToMm('96'), 25.4, 1e-9, 'unitless @96dpi');
  close(lengthToMm('72', 72), 25.4, 1e-9, 'unitless @72dpi');
  close(lengthToMm('96px'), 25.4, 1e-9, 'px');
  assert.equal(lengthToMm('50%'), null);
  assert.equal(lengthToMm('banana'), null);
});

test('parseTransform composes in SVG order (left-to-right)', () => {
  const m = parseTransform('translate(10,0) scale(2)');
  const p = applyToPoint(m, 5, 3);
  assert.deepEqual({ x: p.x, y: p.y }, { x: 20, y: 6 });

  const r = parseTransform('rotate(90)');
  const q = applyToPoint(r, 1, 0);
  close(q.x, 0, 1e-9, 'rot x');
  close(q.y, 1, 1e-9, 'rot y');

  const about = applyToPoint(parseTransform('rotate(180 5 5)'), 5, 0);
  close(about.x, 5, 1e-9, 'rot-about x');
  close(about.y, 10, 1e-9, 'rot-about y');
});

test('physical units from width/height + viewBox', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 200 100">
    <rect x="0" y="0" width="200" height="100" fill="black"/>
  </svg>`;
  const r = parseSvg(svg);
  assert.ok(r.ok, r.errors.join());
  close(r.widthMm, 100, 0.01, 'width');
  close(r.heightMm, 50, 0.01, 'height');
  close(r.areaMm2, 5000, 1, 'area');
  assert.equal(r.source.scaleSource, 'width/height + viewBox');
});

test('unitless coordinates honour the supplied DPI', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96">
    <rect x="0" y="0" width="96" height="96" fill="black"/>
  </svg>`;
  close(parseSvg(svg, { dpi: 96 }).widthMm, 25.4, 0.01, '96dpi');
  close(parseSvg(svg, { dpi: 72 }).widthMm, 33.87, 0.01, '72dpi');
});

test('circle flattens to the right area and respects transforms', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">
    <g transform="translate(50,50)"><circle cx="0" cy="0" r="20" fill="red"/></g>
  </svg>`;
  const r = parseSvg(svg, { curveTolerance: 0.01 });
  assert.ok(r.ok, r.errors.join());
  close(r.widthMm, 40, 0.05, 'diameter');
  close(r.areaMm2, Math.PI * 400, 2, 'circle area');
});

test('even-odd compound path produces a hole', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">
    <path fill-rule="evenodd" fill="black"
          d="M10,10 H90 V90 H10 Z M30,30 H70 V70 H30 Z"/>
  </svg>`;
  const r = parseSvg(svg);
  assert.ok(r.ok, r.errors.join());
  assert.equal(r.contours.length, 1);
  assert.equal(r.holes.length, 1);
  close(area(r.contours[0]), 6400, 1, 'outer');
  close(area(r.holes[0]), 1600, 1, 'hole');
  close(r.areaMm2, 4800, 1, 'net area');
});

test('stroke-only artwork still has nestable area', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">
    <line x1="10" y1="50" x2="90" y2="50" stroke="black" stroke-width="4" fill="none"/>
  </svg>`;
  const r = parseSvg(svg);
  assert.ok(r.ok, r.errors.join());
  close(r.widthMm, 84, 0.5, 'length incl. round caps');
  close(r.heightMm, 4, 0.2, 'stroke width');
});

test('an unclosed filled path is closed, as a renderer would', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">
    <path d="M10,10 L90,10 L90,90 L10,90" fill="black"/>
  </svg>`;
  const r = parseSvg(svg);
  assert.ok(r.ok, r.errors.join());
  close(r.areaMm2, 6400, 1, 'area of the implied closed shape');
  assert.ok(r.warnings.some((w) => /not explicitly closed/i.test(w)), 'expected a closing warning');
});

test('self-intersecting artwork is repaired rather than rejected', () => {
  // A bow-tie: the two lobes must survive as painted area.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">
    <path d="M10,10 L90,90 L90,10 L10,90 Z" fill="black"/>
  </svg>`;
  const r = parseSvg(svg);
  assert.ok(r.ok, r.errors.join());
  assert.ok(r.areaMm2 > 1000, `expected real area, got ${r.areaMm2}`);
});

test('disjoint subpaths are reported as a multi-piece design', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">
    <rect x="0" y="0" width="20" height="20" fill="black"/>
    <rect x="60" y="0" width="20" height="20" fill="black"/>
  </svg>`;
  const r = parseSvg(svg);
  assert.ok(r.ok, r.errors.join());
  assert.equal(r.contours.length, 2);
  assert.ok(r.warnings.some((w) => /separate pieces/i.test(w)));
});

test('live text and raster images are reported, not silently dropped', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">
    <rect x="0" y="0" width="10" height="10" fill="black"/>
    <text x="10" y="20">hello</text>
    <image x="0" y="0" width="10" height="10" href="data:image/png;base64,iVBORw0KGgo="/>
  </svg>`;
  const r = parseSvg(svg);
  assert.ok(r.ok);
  assert.ok(r.warnings.some((w) => /text/i.test(w)), 'text warning');
  assert.ok(r.warnings.some((w) => /raster/i.test(w)), 'image warning');
});

test('<use> references are resolved with their own offset', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">
    <defs><rect id="tile" x="0" y="0" width="10" height="10" fill="black"/></defs>
    <use href="#tile" x="0" y="0"/>
    <use href="#tile" x="50" y="0"/>
  </svg>`;
  const r = parseSvg(svg);
  assert.ok(r.ok, r.errors.join());
  assert.equal(r.contours.length, 2);
  close(r.widthMm, 60, 0.01, 'span of both tiles');
});

test('polygon and polyline elements are supported', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">
    <polygon points="0,0 40,0 40,30 0,30" fill="black"/>
  </svg>`;
  const r = parseSvg(svg);
  assert.ok(r.ok, r.errors.join());
  close(r.areaMm2, 1200, 0.5, 'polygon area');
});

test('files with no printable geometry fail with a clear message', () => {
  const empty = parseSvg('<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm"></svg>');
  assert.equal(empty.ok, false);
  assert.match(empty.errors[0], /No vector geometry/i);

  const unpainted = parseSvg(
    '<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm"><rect width="5" height="5" fill="none"/></svg>',
  );
  assert.equal(unpainted.ok, false);
  assert.match(unpainted.errors[0], /none of them are painted/i);

  const notSvg = parseSvg('<html><body>nope</body></html>');
  assert.equal(notSvg.ok, false);
  assert.match(notSvg.errors[0], /does not look like an SVG/i);
});

test('artwork is re-origined to (0,0) so placement maths is uniform', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">
    <rect x="30" y="40" width="20" height="10" fill="black"/>
  </svg>`;
  const r = parseSvg(svg);
  assert.ok(r.ok);
  const b = r.contours[0].reduce(
    (acc, p) => ({ minX: Math.min(acc.minX, p.x), minY: Math.min(acc.minY, p.y) }),
    { minX: Infinity, minY: Infinity },
  );
  close(b.minX, 0, 1e-6, 'origin x');
  close(b.minY, 0, 1e-6, 'origin y');
  close(r.source.originMm.x, 30, 0.01, 'recorded origin x');
  close(r.source.originMm.y, 40, 0.01, 'recorded origin y');
});
