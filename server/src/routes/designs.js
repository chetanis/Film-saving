/**
 * Design upload and management.
 *
 * Uploads are parsed immediately and synchronously: an operator needs to know
 * *now* whether a file is usable, what physical size we read out of it, and what
 * we had to warn about. Bad files are rejected with a specific reason rather
 * than being accepted and failing later inside a nesting job.
 */
import express from 'express';
import multer from 'multer';
import path from 'node:path';

import * as store from '../store.js';
import { parseSvg } from '../svg/parse.js';
import { ROTATION_MODES } from '../nest/parts.js';

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 25 },
});

export const router = express.Router();

function publicDesign(design, geometry) {
  return {
    ...design,
    contours: geometry ? geometry.contours : undefined,
    holes: geometry ? geometry.holes : undefined,
  };
}

/** Everything about a design except the (large) parsed geometry. */
function toRecord({ id, name, originalFilename, storedFilename, dpi, parsed, quantity, rotation }) {
  return {
    id,
    name,
    originalFilename,
    storedFilename,
    dpi,
    quantity,
    rotation,
    uploadedAt: new Date().toISOString(),
    widthMm: parsed.widthMm,
    heightMm: parsed.heightMm,
    areaMm2: parsed.areaMm2,
    contourCount: parsed.contours.length,
    holeCount: parsed.holes.length,
    vertexCount: parsed.vertexCount,
    warnings: parsed.warnings,
    scaleSource: parsed.source.scaleSource,
    declaredWidthMm: parsed.source.declaredWidthMm,
    declaredHeightMm: parsed.source.declaredHeightMm,
  };
}

router.get('/', (req, res) => {
  res.json({ designs: store.listDesigns(), rotationModes: ROTATION_MODES });
});

router.get('/:id', async (req, res) => {
  const design = store.getDesign(req.params.id);
  if (!design) return res.status(404).json({ error: 'Design not found.' });
  const geometry = req.query.geometry === '1' ? await store.loadGeometry(design.id) : null;
  res.json({ design: publicDesign(design, geometry) });
});

/** The debug view: the parsed polygons, rendered back out as an SVG. */
router.get('/:id/outline.svg', async (req, res) => {
  const design = store.getDesign(req.params.id);
  if (!design) return res.status(404).type('text/plain').send('Design not found.');
  const geometry = await store.loadGeometry(design.id);
  if (!geometry) return res.status(404).type('text/plain').send('No parsed geometry for this design.');

  const pad = 2;
  const w = design.widthMm + pad * 2;
  const h = design.heightMm + pad * 2;
  const toPath = (ring) =>
    `M${ring.map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`).join('L')}Z`;
  const outer = geometry.contours.map(toPath).join('');
  const holes = geometry.holes.map(toPath).join('');

  res.type('image/svg+xml').send(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="${-pad} ${-pad} ${w} ${h}">` +
      `<path d="${outer}${holes}" fill="#0ea5e9" fill-opacity="0.25" fill-rule="evenodd" ` +
      `stroke="#0369a1" stroke-width="0.3"/>` +
      geometry.contours
        .map((ring) =>
          ring
            .map((p) => `<circle cx="${p.x.toFixed(3)}" cy="${p.y.toFixed(3)}" r="0.35" fill="#e11d48"/>`)
            .join(''),
        )
        .join('') +
      `</svg>`,
  );
});

/** The original uploaded file, for the artwork preview. */
router.get('/:id/source.svg', async (req, res) => {
  const design = store.getDesign(req.params.id);
  if (!design) return res.status(404).type('text/plain').send('Design not found.');
  try {
    res.type('image/svg+xml').send(await store.loadSvgText(design));
  } catch {
    res.status(404).type('text/plain').send('The uploaded file is missing from storage.');
  }
});

router.post('/', upload.array('files'), async (req, res) => {
  const files = req.files || [];
  if (!files.length) return res.status(400).json({ error: 'No files were uploaded.' });

  const dpi = Number(req.body.dpi) || 96;
  const accepted = [];
  const rejected = [];

  for (const file of files) {
    const originalFilename = file.originalname || 'untitled.svg';
    const ext = path.extname(originalFilename).toLowerCase();
    if (ext !== '.svg') {
      rejected.push({
        filename: originalFilename,
        error: 'Only SVG files are supported. Export vector artwork as SVG (with text converted to outlines).',
      });
      continue;
    }

    const svgText = file.buffer.toString('utf8');
    let parsed;
    try {
      parsed = parseSvg(svgText, { dpi });
    } catch (err) {
      rejected.push({ filename: originalFilename, error: `Could not read this file: ${err.message}` });
      continue;
    }

    if (!parsed.ok) {
      rejected.push({ filename: originalFilename, error: parsed.errors[0], warnings: parsed.warnings });
      continue;
    }

    const id = store.newId();
    const storedFilename = `${id}.svg`;
    const { promises: fs } = await import('node:fs');
    await fs.writeFile(store.uploadPath(storedFilename), svgText, 'utf8');
    await store.saveGeometry(id, { contours: parsed.contours, holes: parsed.holes, source: parsed.source });

    const record = toRecord({
      id,
      name: path.basename(originalFilename, ext),
      originalFilename,
      storedFilename,
      dpi,
      parsed,
      quantity: 1,
      rotation: 'free',
    });
    await store.saveDesign(record);
    accepted.push(record);
  }

  res.status(accepted.length ? 201 : 400).json({ designs: accepted, rejected });
});

/** Update quantity / rotation / name, or re-parse at a different unit scale. */
router.patch('/:id', async (req, res) => {
  const design = store.getDesign(req.params.id);
  if (!design) return res.status(404).json({ error: 'Design not found.' });

  const patch = {};
  if (req.body.name !== undefined) patch.name = String(req.body.name).slice(0, 200);
  if (req.body.quantity !== undefined) {
    const q = Math.max(0, Math.min(10000, Math.floor(Number(req.body.quantity))));
    if (!Number.isFinite(q)) return res.status(400).json({ error: 'Quantity must be a whole number.' });
    patch.quantity = q;
  }
  if (req.body.rotation !== undefined) {
    if (!ROTATION_MODES[req.body.rotation]) {
      return res.status(400).json({ error: `Rotation must be one of: ${Object.keys(ROTATION_MODES).join(', ')}.` });
    }
    patch.rotation = req.body.rotation;
  }

  // Changing the assumed DPI changes the physical size, so re-parse from source.
  if (req.body.dpi !== undefined && Number(req.body.dpi) !== design.dpi) {
    const dpi = Number(req.body.dpi);
    if (!Number.isFinite(dpi) || dpi < 1 || dpi > 2400) {
      return res.status(400).json({ error: 'DPI must be between 1 and 2400.' });
    }
    const svgText = await store.loadSvgText(design);
    const parsed = parseSvg(svgText, { dpi });
    if (!parsed.ok) return res.status(400).json({ error: parsed.errors[0] });
    await store.saveGeometry(design.id, {
      contours: parsed.contours,
      holes: parsed.holes,
      source: parsed.source,
    });
    Object.assign(patch, {
      dpi,
      widthMm: parsed.widthMm,
      heightMm: parsed.heightMm,
      areaMm2: parsed.areaMm2,
      contourCount: parsed.contours.length,
      holeCount: parsed.holes.length,
      vertexCount: parsed.vertexCount,
      warnings: parsed.warnings,
      scaleSource: parsed.source.scaleSource,
    });
  }

  const updated = await store.saveDesign({ ...design, ...patch });
  res.json({ design: updated });
});

router.delete('/:id', async (req, res) => {
  const ok = await store.deleteDesign(req.params.id);
  if (!ok) return res.status(404).json({ error: 'Design not found.' });
  res.status(204).end();
});
