/**
 * Gang-sheet SVG export.
 *
 * Fidelity rule: we never redraw the artwork. Each uploaded file's own markup is
 * embedded verbatim in <defs> and instanced with <use>, so gradients, fill rules,
 * even-odd holes and hairlines survive exactly as the designer made them. The
 * only thing we add is a transform.
 *
 * The output uses `1 user unit = 1 mm` with a physical width/height in mm, which
 * removes the 72-vs-96 DPI ambiguity from the printed result entirely.
 */
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';

import { placedContours, placedHoles, ringToPathData } from './layout.js';

const ELEMENT_NODE = 1;

// Attributes on the source <svg> that describe its viewport rather than its
// paint; these must not be copied onto the wrapper group.
const VIEWPORT_ATTRS = new Set([
  'width', 'height', 'viewbox', 'preserveaspectratio', 'version', 'id', 'x', 'y',
  'xmlns', 'xmlns:xlink', 'xmlns:svg', 'baseprofile', 'zoomandpan',
]);

const URL_REF_RE = /url\(\s*(['"]?)#([^)'"\s]+)\1\s*\)/g;

/**
 * Prefix every id in a design's markup so several designs can coexist in one
 * document without their gradients/clip-paths colliding.
 */
function namespaceIds(root, prefix) {
  const ids = new Set();
  const walkCollect = (node) => {
    for (let i = 0; i < node.childNodes.length; i++) {
      const el = node.childNodes[i];
      if (el.nodeType !== ELEMENT_NODE) continue;
      const id = el.getAttribute('id');
      if (id) ids.add(id);
      walkCollect(el);
    }
  };
  walkCollect(root);
  if (!ids.size) return;

  const rename = (id) => `${prefix}${id}`;
  const walkRewrite = (node) => {
    for (let i = 0; i < node.childNodes.length; i++) {
      const el = node.childNodes[i];
      if (el.nodeType !== ELEMENT_NODE) continue;

      const id = el.getAttribute('id');
      if (id && ids.has(id)) el.setAttribute('id', rename(id));

      for (const name of ['href', 'xlink:href']) {
        const v = el.getAttribute(name);
        if (v && v.startsWith('#') && ids.has(v.slice(1))) el.setAttribute(name, `#${rename(v.slice(1))}`);
      }

      if (el.attributes) {
        for (let a = 0; a < el.attributes.length; a++) {
          const attr = el.attributes[a];
          if (!attr.value || attr.value.indexOf('url(') === -1) continue;
          attr.value = attr.value.replace(URL_REF_RE, (match, quote, ref) =>
            ids.has(ref) ? `url(#${rename(ref)})` : match,
          );
        }
      }

      walkRewrite(el);
    }
  };
  walkRewrite(root);
}

/**
 * Extract a design's artwork as a reusable <g>, in millimetre coordinates with
 * its own artwork bounding box at the origin.
 */
function buildDefsGroup(design, groupId, idPrefix) {
  const doc = new DOMParser({ onError: () => {} }).parseFromString(design.svgText, 'image/svg+xml');
  const svg = doc && doc.documentElement;
  if (!svg) return null;

  namespaceIds(svg, idPrefix);

  const serializer = new XMLSerializer();
  let inner = '';
  for (let i = 0; i < svg.childNodes.length; i++) inner += serializer.serializeToString(svg.childNodes[i]);

  // Carry over paint that was declared on the root <svg> and inherited by children.
  const carried = [];
  if (svg.attributes) {
    for (let a = 0; a < svg.attributes.length; a++) {
      const attr = svg.attributes[a];
      const name = attr.name.toLowerCase();
      if (VIEWPORT_ATTRS.has(name) || name.startsWith('xmlns')) continue;
      carried.push(`${attr.name}="${escapeAttr(attr.value)}"`);
    }
  }

  const m = design.source.rootMatrix;
  const o = design.source.originMm;
  // user units -> mm (rootMatrix), then shift the artwork bbox to the origin.
  const transform = `translate(${fmt(-o.x)},${fmt(-o.y)}) matrix(${m.map(fmt).join(' ')})`;

  return `<g id="${groupId}" ${carried.join(' ')} transform="${transform}">${inner}</g>`;
}

function fmt(n) {
  if (!Number.isFinite(n)) return '0';
  const v = Number(n.toFixed(6));
  return String(v);
}

function escapeAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * @param {object} layout   { placements, usedLengthMm, rollWidthMm, utilization, ... }
 * @param {Map}    designsById  id -> { svgText, contours, holes, source, name }
 * @param {object} options  { includeArtwork, includeOutlines, includeRollBorder, background, title }
 * @returns {{svg: string, warnings: string[]}}
 */
export function buildGangSheetSvg(layout, designsById, options = {}) {
  const {
    includeArtwork = true,
    includeOutlines = false,
    includeRollBorder = true,
    background = '#ffffff',
    title = 'Gang sheet',
  } = options;

  const warnings = [];
  const widthMm = layout.rollWidthMm;
  const heightMm = Math.max(layout.usedLengthMm, 1);

  const defs = [];
  const groupIdByDesign = new Map();
  let n = 0;

  if (includeArtwork) {
    for (const [id, design] of designsById) {
      if (!design.svgText || !design.source) continue;
      const groupId = `design-${n}`;
      const idPrefix = `d${n}-`;
      try {
        const group = buildDefsGroup(design, groupId, idPrefix);
        if (group) {
          defs.push(group);
          groupIdByDesign.set(id, groupId);
        }
      } catch (err) {
        warnings.push(`Could not embed original artwork for "${design.name || id}" (${err.message}); ` +
          'its outline was drawn instead.');
      }
      n++;
    }
  }

  const body = [];

  if (background) {
    body.push(`<rect x="0" y="0" width="${fmt(widthMm)}" height="${fmt(heightMm)}" fill="${background}"/>`);
  }

  if (includeArtwork) {
    const uses = [];
    const fallbacks = [];
    for (const p of layout.placements) {
      const design = designsById.get(p.designId);
      if (!design) continue;
      const groupId = groupIdByDesign.get(p.designId);
      const transform = `translate(${fmt(p.x)},${fmt(p.y)}) rotate(${fmt(p.rotation)})`;
      if (groupId) {
        uses.push(`<use href="#${groupId}" xlink:href="#${groupId}" transform="${transform}"/>`);
      } else {
        // No embeddable source: fall back to the parsed silhouette.
        const outer = placedContours(p, design).map((r) => ringToPathData(r)).join('');
        const holes = placedHoles(p, design).map((r) => ringToPathData(r)).join('');
        fallbacks.push(`<path fill="#111111" fill-rule="evenodd" d="${outer}${holes}"/>`);
      }
    }
    if (uses.length) body.push(`<g id="artwork">${uses.join('')}</g>`);
    if (fallbacks.length) body.push(`<g id="artwork-fallback">${fallbacks.join('')}</g>`);
  }

  if (includeOutlines) {
    const paths = [];
    for (const p of layout.placements) {
      const design = designsById.get(p.designId);
      if (!design) continue;
      const outer = placedContours(p, design).map((r) => ringToPathData(r)).join('');
      const holes = placedHoles(p, design).map((r) => ringToPathData(r)).join('');
      paths.push(`<path d="${outer}${holes}"/>`);
    }
    body.push(
      `<g id="outlines" fill="none" stroke="#e11d48" stroke-width="0.25" fill-rule="evenodd">${paths.join('')}</g>`,
    );
  }

  if (includeRollBorder) {
    body.push(
      `<rect id="roll" x="0" y="0" width="${fmt(widthMm)}" height="${fmt(heightMm)}" ` +
        'fill="none" stroke="#94a3b8" stroke-width="0.35" stroke-dasharray="4 2"/>',
    );
  }

  const svg =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ` +
    `width="${fmt(widthMm)}mm" height="${fmt(heightMm)}mm" ` +
    `viewBox="0 0 ${fmt(widthMm)} ${fmt(heightMm)}">\n` +
    `<title>${escapeAttr(title)}</title>\n` +
    `<desc>${escapeAttr(
      `${layout.placements.length} parts on ${fmt(widthMm)} x ${fmt(heightMm)} mm; ` +
        `${(layout.utilization * 100).toFixed(1)}% utilisation. 1 user unit = 1 mm.`,
    )}</desc>\n` +
    (defs.length ? `<defs>\n${defs.join('\n')}\n</defs>\n` : '') +
    `${body.join('\n')}\n` +
    `</svg>\n`;

  return { svg, warnings };
}
