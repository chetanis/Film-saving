/**
 * Thin wrapper over clipper-lib.
 *
 * Clipper works on integers, so everything is scaled by SCALE on the way in and
 * back down on the way out. At SCALE=1e4 we get 0.1 micron resolution over a
 * roll a few hundred metres long, which is far more than print work needs and
 * stays well inside the 2^53 safe-integer range.
 *
 * NOTE: we deliberately do NOT use ClipperLib.Clipper.MinkowskiSum. Its
 * convolution produces spurious holes for concave inputs (verified against a
 * brute-force overlap test in test/nfp.test.js). See geom/nfp.js for the exact
 * convex-decomposition implementation used instead.
 */
import ClipperLib from 'clipper-lib';
import { orient, signedArea } from './polygon.js';

export const SCALE = 1e4;

const { Clipper, ClipperOffset, PolyType, ClipType, PolyFillType, JoinType, EndType } = ClipperLib;

export function toClipper(poly) {
  return poly.map((p) => ({ X: Math.round(p.x * SCALE), Y: Math.round(p.y * SCALE) }));
}

export function fromClipper(path) {
  return path.map((p) => ({ x: p.X / SCALE, y: p.Y / SCALE }));
}

export function toClipperPaths(polys) {
  return polys.map(toClipper);
}

export function fromClipperPaths(paths) {
  return paths.map(fromClipper);
}

function fillRuleOf(name) {
  return name === 'evenodd' ? PolyFillType.pftEvenOdd : PolyFillType.pftNonZero;
}

function execute(clipType, subjects, clips, subjectFill = 'nonzero', clipFill = 'nonzero') {
  const c = new Clipper();
  if (subjects.length) c.AddPaths(toClipperPaths(subjects), PolyType.ptSubject, true);
  if (clips && clips.length) c.AddPaths(toClipperPaths(clips), PolyType.ptClip, true);
  const solution = new ClipperLib.Paths();
  c.Execute(clipType, solution, fillRuleOf(subjectFill), fillRuleOf(clipFill));
  return fromClipperPaths(solution);
}

/**
 * Union of a set of rings. Outer contours come back positive, holes negative.
 * `fillRule` lets SVG `fill-rule: evenodd` compound paths resolve correctly.
 */
export function union(polys, fillRule = 'nonzero') {
  if (!polys.length) return [];
  return execute(ClipType.ctUnion, polys, [], fillRule, fillRule);
}

/**
 * Difference computed directly on Clipper-space integer paths.
 *
 * The inner placement loop runs this thousands of times per layout, so it keeps
 * NFPs cached in integer form and skips the float<->int round trip entirely;
 * only the vertices of the result are converted back.
 */
export function differenceRaw(subjectPaths, clipPaths) {
  const c = new Clipper();
  c.AddPaths(subjectPaths, PolyType.ptSubject, true);
  if (clipPaths.length) c.AddPaths(clipPaths, PolyType.ptClip, true);
  const solution = new ClipperLib.Paths();
  c.Execute(ClipType.ctDifference, solution, PolyFillType.pftNonZero, PolyFillType.pftNonZero);
  return solution;
}

/** Offset an OPEN polyline into a closed area (used to give strokes width). */
export function offsetOpen(lines, delta, { arcTolerance = 0.05 } = {}) {
  if (!lines.length || delta <= 0) return [];
  const co = new ClipperOffset(2, arcTolerance * SCALE);
  co.AddPaths(toClipperPaths(lines), JoinType.jtRound, EndType.etOpenRound);
  const solution = new ClipperLib.Paths();
  co.Execute(solution, delta * SCALE);
  return fromClipperPaths(solution);
}

export function difference(subjects, clips) {
  if (!subjects.length) return [];
  if (!clips || !clips.length) return subjects.map((p) => p.slice());
  return execute(ClipType.ctDifference, subjects, clips);
}

export function intersection(subjects, clips) {
  if (!subjects.length || !clips.length) return [];
  return execute(ClipType.ctIntersection, subjects, clips);
}

/**
 * Offset (inflate/deflate) rings by `delta` mm. Used for spacing + bleed.
 * Rounded joins keep the offset outline faithful on curved artwork; miter would
 * shoot spikes off sharp corners and waste material.
 */
export function offset(polys, delta, { joinType = 'round', arcTolerance = 0.05, miterLimit = 2 } = {}) {
  if (!polys.length) return [];
  if (delta === 0) return polys.map((p) => p.slice());
  const co = new ClipperOffset(miterLimit, arcTolerance * SCALE);
  const jt = joinType === 'miter' ? JoinType.jtMiter : joinType === 'square' ? JoinType.jtSquare : JoinType.jtRound;
  co.AddPaths(toClipperPaths(polys), jt, EndType.etClosedPolygon);
  const solution = new ClipperLib.Paths();
  co.Execute(solution, delta * SCALE);
  return fromClipperPaths(solution);
}

/** Remove self-intersections and produce a well-oriented set of rings. */
export function simplify(polys) {
  if (!polys.length) return [];
  const solution = Clipper.SimplifyPolygons(toClipperPaths(polys), PolyFillType.pftNonZero);
  return fromClipperPaths(solution);
}

/** Merge near-coincident vertices (distance in mm). */
export function cleanPolygons(polys, distance = 0.005) {
  if (!polys.length) return [];
  return fromClipperPaths(Clipper.CleanPolygons(toClipperPaths(polys), distance * SCALE));
}

/** Split a Clipper result into outer contours (positive area) and holes. */
export function splitOuterAndHoles(polys) {
  const outers = [];
  const holes = [];
  for (const p of polys) {
    if (p.length < 3) continue;
    if (signedArea(p) > 0) outers.push(p);
    else holes.push(p);
  }
  return { outers, holes };
}

/** Total area of a ring set, honouring hole orientation. */
export function netArea(polys) {
  return polys.reduce((sum, p) => sum + signedArea(p), 0);
}

export function normalizeOuters(polys, minArea = 1e-6) {
  return polys.filter((p) => p.length >= 3 && Math.abs(signedArea(p)) > minArea).map((p) => orient(p, true));
}
