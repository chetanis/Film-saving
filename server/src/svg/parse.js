/**
 * SVG -> silhouette polygons.
 *
 * Real print-shop uploads are messy: open paths, compound paths with even-odd
 * fills, stroke-only artwork, nested transforms, embedded rasters, live text,
 * `<use>` references. The strategy here is to reduce everything to *painted
 * area* and let Clipper resolve the mess:
 *
 *   1. Walk the tree, resolving transforms and inherited paint properties.
 *   2. Turn every shape into a path, bake the transform in, flatten to polylines
 *      in millimetres.
 *   3. Filled subpaths become rings (an unclosed filled subpath is closed, which
 *      is exactly what an SVG renderer does).
 *   4. Stroked subpaths are offset by half the stroke width so outline-only
 *      artwork still has area.
 *   5. Union everything. Self-intersections, overlaps and compound paths all
 *      fall out correctly; the outer contours are the nesting silhouette.
 *
 * Problems are collected as warnings/errors and surfaced to the operator rather
 * than silently dropped.
 */
import { DOMParser } from '@xmldom/xmldom';

import { IDENTITY, meanScale, multiply, parseTransform, scaling, translation } from './matrix.js';
import { lengthToMm, num, parseViewBox, MM_PER_INCH } from './units.js';
import { SHAPE_TAGS, shapeToPathData } from './shapes.js';
import { flattenPathData } from './flatten.js';
import { cleanPolygons, offset, offsetOpen, simplify, splitOuterAndHoles, union } from '../geom/clipper.js';
import { area, boundsOfMany, limitVertices, removeDuplicates, simplifyClosed, translate } from '../geom/polygon.js';

const ELEMENT_NODE = 1;
const SKIP_TAGS = new Set([
  'defs', 'symbol', 'clippath', 'mask', 'marker', 'pattern', 'filter',
  'lineargradient', 'radialgradient', 'style', 'title', 'desc', 'metadata', 'script',
]);
const CONTAINER_TAGS = new Set(['g', 'a', 'switch']);
const MIN_RING_AREA_MM2 = 0.01;

const DEFAULT_STYLE = {
  fill: 'black',
  stroke: 'none',
  strokeWidth: 1,
  fillRule: 'nonzero',
  opacity: 1,
  fillOpacity: 1,
  strokeOpacity: 1,
};

function parseStyleAttribute(value) {
  const out = {};
  if (!value) return out;
  for (const decl of String(value).split(';')) {
    const i = decl.indexOf(':');
    if (i < 0) continue;
    out[decl.slice(0, i).trim().toLowerCase()] = decl.slice(i + 1).trim();
  }
  return out;
}

function resolveStyle(el, inherited) {
  const inline = parseStyleAttribute(el.getAttribute('style'));
  const get = (name) => {
    const v = inline[name] ?? el.getAttribute(name);
    if (v == null || v === '' || v === 'inherit') return undefined;
    return String(v).trim();
  };

  const opacityOf = (name, fallback) => {
    const v = get(name);
    if (v === undefined) return fallback;
    const n = parseFloat(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : fallback;
  };

  const strokeWidthRaw = get('stroke-width');
  const strokeWidth = strokeWidthRaw === undefined ? inherited.strokeWidth : Math.max(0, num(strokeWidthRaw, 0));

  return {
    fill: (get('fill') ?? inherited.fill).toLowerCase(),
    stroke: (get('stroke') ?? inherited.stroke).toLowerCase(),
    strokeWidth,
    fillRule: (get('fill-rule') ?? inherited.fillRule).toLowerCase() === 'evenodd' ? 'evenodd' : 'nonzero',
    opacity: opacityOf('opacity', 1) * inherited.opacity,
    fillOpacity: opacityOf('fill-opacity', inherited.fillOpacity),
    strokeOpacity: opacityOf('stroke-opacity', inherited.strokeOpacity),
    display: get('display'),
    visibility: get('visibility'),
  };
}

function isHidden(style) {
  return style.display === 'none' || style.visibility === 'hidden' || style.opacity <= 0;
}

function collectIds(root) {
  const byId = new Map();
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    for (let i = 0; i < node.childNodes.length; i++) {
      const child = node.childNodes[i];
      if (child.nodeType !== ELEMENT_NODE) continue;
      const id = child.getAttribute('id');
      if (id && !byId.has(id)) byId.set(id, child);
      stack.push(child);
    }
  }
  return byId;
}

/**
 * Transform from the root SVG's user units into millimetres, plus a description
 * of how we worked it out (shown in the UI so the operator can override it).
 */
function rootTransform(svg, dpi, warnings) {
  const viewBox = parseViewBox(svg.getAttribute('viewBox'));
  const widthMm = lengthToMm(svg.getAttribute('width'), dpi);
  const heightMm = lengthToMm(svg.getAttribute('height'), dpi);
  const mmPerPx = MM_PER_INCH / dpi;

  if (viewBox && widthMm != null && heightMm != null) {
    const sx = widthMm / viewBox.width;
    const sy = heightMm / viewBox.height;
    const par = (svg.getAttribute('preserveAspectRatio') || '').trim().toLowerCase();
    if (par.startsWith('none')) {
      return {
        matrix: multiply(scaling(sx, sy), translation(-viewBox.minX, -viewBox.minY)),
        scaleSource: 'width/height + viewBox (non-uniform)',
        declaredWidthMm: widthMm,
        declaredHeightMm: heightMm,
        viewBox,
      };
    }
    if (Math.abs(sx - sy) > Math.max(sx, sy) * 0.01) {
      warnings.push(
        `width/height aspect ratio does not match viewBox (${sx.toFixed(4)} vs ${sy.toFixed(4)} mm per unit); ` +
          'using the uniform scale a renderer would apply.',
      );
    }
    const s = Math.min(sx, sy);
    return {
      matrix: multiply(scaling(s, s), translation(-viewBox.minX, -viewBox.minY)),
      scaleSource: 'width/height + viewBox',
      declaredWidthMm: widthMm,
      declaredHeightMm: heightMm,
      viewBox,
    };
  }

  if (viewBox) {
    warnings.push(
      `No physical width/height on <svg>; treating viewBox units as pixels at ${dpi} DPI. ` +
        'Confirm the scale before printing.',
    );
    return {
      matrix: multiply(scaling(mmPerPx, mmPerPx), translation(-viewBox.minX, -viewBox.minY)),
      scaleSource: `viewBox units as pixels @ ${dpi} DPI`,
      declaredWidthMm: viewBox.width * mmPerPx,
      declaredHeightMm: viewBox.height * mmPerPx,
      viewBox,
    };
  }

  warnings.push(`No viewBox on <svg>; treating coordinates as pixels at ${dpi} DPI. Confirm the scale before printing.`);
  return {
    matrix: scaling(mmPerPx, mmPerPx),
    scaleSource: `pixels @ ${dpi} DPI`,
    declaredWidthMm: widthMm,
    declaredHeightMm: heightMm,
    viewBox: null,
  };
}

export function parseSvg(svgText, options = {}) {
  const { dpi = 96, curveTolerance = 0.05, maxVerticesPerContour = 400 } = options;

  const warnings = [];
  const errors = [];
  const seenWarnings = new Set();
  const warnOnce = (msg) => {
    if (seenWarnings.has(msg)) return;
    seenWarnings.add(msg);
    warnings.push(msg);
  };

  let doc;
  const xmlProblems = [];
  try {
    // xmldom reports recoverable problems through onError and throws only on
    // genuinely fatal syntax errors. Recoverable ones are surfaced as warnings
    // so the operator knows the file is sloppy without blocking the job.
    doc = new DOMParser({
      onError: (level, message) => {
        if (level === 'warning') return;
        xmlProblems.push(String(message).split('\n')[0]);
      },
    }).parseFromString(svgText, 'image/svg+xml');
  } catch (err) {
    return fail(`Could not parse the file as XML: ${err.message || err}`);
  }
  if (xmlProblems.length) {
    warnOnce(`The XML is not strictly valid (${xmlProblems[0]}). Parsed as best we could.`);
  }

  const svg = doc && doc.documentElement;
  if (!svg || (svg.localName || svg.nodeName || '').toLowerCase() !== 'svg') {
    return fail('This does not look like an SVG file (no <svg> root element).');
  }

  const root = rootTransform(svg, dpi, warnings);
  const byId = collectIds(svg);

  if (svgText.includes('<style') && /\{[^}]*\}/.test(svgText)) {
    warnOnce(
      'The file contains a <style> block. CSS selectors are not applied; paint is read from ' +
        'presentation attributes and inline style only. Shapes styled purely by CSS class may be misread.',
    );
  }

  /** @type {Array<Array<{x,y}>>} painted regions, pre-union */
  const regions = [];
  let shapeCount = 0;
  let rawPointCount = 0;

  const emitFromElement = (el, matrix, style) => {
    const d = shapeToPathData(el);
    if (!d) return;

    const subpaths = flattenPathData(d, matrix, curveTolerance);
    if (!subpaths.length) return;
    shapeCount++;

    const hasFill = style.fill !== 'none' && style.fillOpacity > 0;
    const hasStroke = style.stroke !== 'none' && style.strokeWidth > 0 && style.strokeOpacity > 0;
    if (!hasFill && !hasStroke) return;

    const fillRings = [];
    const openLines = [];
    const closedRings = [];

    for (const sp of subpaths) {
      rawPointCount += sp.points.length;
      const pts = removeDuplicates(sp.points, 1e-7);
      if (pts.length < 2) continue;
      if (pts.length >= 3) {
        fillRings.push(pts);
        if (sp.closed) closedRings.push(pts);
      }
      if (!sp.closed) openLines.push(sp.points);
      if (!sp.closed && hasFill && pts.length >= 3) {
        warnOnce('Some filled paths were not explicitly closed; they were closed automatically, as a renderer would.');
      }
    }

    if (hasFill && fillRings.length) {
      for (const region of union(fillRings, style.fillRule)) regions.push(region);
    }

    if (hasStroke) {
      const widthMm = style.strokeWidth * meanScale(matrix);
      const half = widthMm / 2;
      if (half > 0) {
        // Closed rings: inflating outward covers the outer half of the stroke and
        // the interior. That over-estimates an unfilled outline slightly, which is
        // the safe direction for nesting.
        if (closedRings.length) for (const r of offset(closedRings, half)) regions.push(r);
        if (openLines.length) for (const r of offsetOpen(openLines, half)) regions.push(r);
      }
    }
  };

  const walk = (node, matrix, style, depth, useChain) => {
    if (depth > 64) {
      warnOnce('Stopped descending at 64 levels of nesting; the file may contain a reference loop.');
      return;
    }
    for (let i = 0; i < node.childNodes.length; i++) {
      const el = node.childNodes[i];
      if (el.nodeType !== ELEMENT_NODE) continue;
      const tag = (el.localName || el.nodeName || '').toLowerCase();
      if (SKIP_TAGS.has(tag)) continue;

      const childStyle = resolveStyle(el, style);
      if (isHidden(childStyle)) continue;
      const childMatrix = multiply(matrix, parseTransform(el.getAttribute('transform')));

      if (CONTAINER_TAGS.has(tag)) {
        walk(el, childMatrix, childStyle, depth + 1, useChain);
        continue;
      }

      if (tag === 'svg') {
        // Nested viewport: honour its viewBox scale, ignore clipping.
        const vb = parseViewBox(el.getAttribute('viewBox'));
        const w = num(el.getAttribute('width'), vb ? vb.width : 0);
        const h = num(el.getAttribute('height'), vb ? vb.height : 0);
        let m = multiply(childMatrix, translation(num(el.getAttribute('x')), num(el.getAttribute('y'))));
        if (vb && vb.width > 0 && vb.height > 0 && w > 0 && h > 0) {
          const s = Math.min(w / vb.width, h / vb.height);
          m = multiply(m, multiply(scaling(s, s), translation(-vb.minX, -vb.minY)));
        }
        walk(el, m, childStyle, depth + 1, useChain);
        continue;
      }

      if (tag === 'use') {
        const href = el.getAttribute('href') || el.getAttribute('xlink:href') || '';
        const id = href.startsWith('#') ? href.slice(1) : null;
        const target = id ? byId.get(id) : null;
        if (!target) {
          warnOnce(`A <use> element references "${href || '(nothing)'}", which was not found; it was skipped.`);
          continue;
        }
        if (useChain.has(target)) {
          warnOnce('A <use> reference loop was detected and broken.');
          continue;
        }
        const m = multiply(childMatrix, translation(num(el.getAttribute('x')), num(el.getAttribute('y'))));
        const targetTag = (target.localName || target.nodeName || '').toLowerCase();
        const nextChain = new Set(useChain);
        nextChain.add(target);

        const targetMatrix = multiply(m, parseTransform(target.getAttribute('transform')));
        const targetStyle = resolveStyle(target, childStyle);
        if (isHidden(targetStyle)) continue;

        if (targetTag === 'symbol' || targetTag === 'g' || targetTag === 'svg') {
          walk(target, targetMatrix, targetStyle, depth + 1, nextChain);
        } else if (SHAPE_TAGS.has(targetTag)) {
          emitFromElement(target, targetMatrix, targetStyle);
        }
        continue;
      }

      if (tag === 'text' || tag === 'tspan' || tag === 'textpath') {
        warnOnce(
          'Live text was found and ignored — text cannot be nested reliably. ' +
            'Convert text to outlines/paths before uploading.',
        );
        continue;
      }

      if (tag === 'image') {
        warnOnce('An embedded raster image was found and ignored; only vector outlines are nested.');
        continue;
      }

      if (SHAPE_TAGS.has(tag)) {
        emitFromElement(el, childMatrix, childStyle);
        continue;
      }

      // Unknown container-ish element: descend anyway, it may wrap shapes.
      if (el.childNodes && el.childNodes.length) walk(el, childMatrix, childStyle, depth + 1, useChain);
    }
  };

  walk(svg, root.matrix, { ...DEFAULT_STYLE }, 0, new Set());

  if (!regions.length) {
    return fail(
      shapeCount > 0
        ? 'The file contains shapes, but none of them are painted (everything is fill:none with no stroke).'
        : 'No vector geometry found in this file. If the artwork is a raster image or live text, convert it to paths first.',
      warnings,
    );
  }

  // Resolve everything into one silhouette.
  let merged = union(regions, 'nonzero');
  merged = simplify(merged);
  merged = cleanPolygons(merged, curveTolerance / 4);

  let { outers, holes } = splitOuterAndHoles(merged);

  const droppedSlivers = outers.filter((r) => area(r) <= MIN_RING_AREA_MM2).length;
  outers = outers.filter((r) => area(r) > MIN_RING_AREA_MM2);
  holes = holes.filter((r) => area(r) > MIN_RING_AREA_MM2);
  if (droppedSlivers > 0) {
    warnings.push(`Dropped ${droppedSlivers} zero-area / sliver shape${droppedSlivers === 1 ? '' : 's'}.`);
  }

  if (!outers.length) {
    return fail('After cleanup this design had no usable area — it may be a hairline or degenerate path.', warnings);
  }

  // Simplify for nesting speed, then re-origin at the top-left of the artwork.
  outers = outers.map((r) => limitVertices(simplifyClosed(r, curveTolerance), maxVerticesPerContour, curveTolerance));
  holes = holes.map((r) => simplifyClosed(r, curveTolerance)).filter((r) => r.length >= 3);

  const b = boundsOfMany(outers);
  const shift = (rings) => rings.map((r) => translate(r, -b.minX, -b.minY));
  outers = shift(outers);
  holes = shift(holes);

  const widthMm = b.width;
  const heightMm = b.height;
  const netAreaMm2 = outers.reduce((s, r) => s + area(r), 0) - holes.reduce((s, r) => s + area(r), 0);

  if (outers.length > 1) {
    warnings.push(
      `This design is made of ${outers.length} separate pieces. They are nested as one rigid group, ` +
        'keeping their relative positions.',
    );
  }

  return {
    ok: true,
    errors,
    warnings,
    contours: outers,
    holes,
    widthMm,
    heightMm,
    areaMm2: netAreaMm2,
    vertexCount: outers.reduce((s, r) => s + r.length, 0),
    source: {
      scaleSource: root.scaleSource,
      declaredWidthMm: root.declaredWidthMm ?? null,
      declaredHeightMm: root.declaredHeightMm ?? null,
      viewBox: root.viewBox,
      dpi,
      shapeCount,
      rawPointCount,
      // Offset of the artwork origin inside the original SVG's mm frame; export
      // uses this to line the original artwork up with the nested outline.
      originMm: { x: b.minX, y: b.minY },
      rootMatrix: root.matrix,
    },
  };

  function fail(message, warns = []) {
    return {
      ok: false,
      errors: [message],
      warnings: warns,
      contours: [],
      holes: [],
      widthMm: 0,
      heightMm: 0,
      areaMm2: 0,
      vertexCount: 0,
      source: null,
    };
  }
}
