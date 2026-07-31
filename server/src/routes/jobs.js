/**
 * Nesting jobs: create, watch, cancel, export.
 *
 * Progress is streamed over Server-Sent Events rather than polled. Nesting is an
 * anytime algorithm — there is always a current best — so the stream carries the
 * live layout and the operator can accept it at any moment.
 */
import express from 'express';
import { promises as fs } from 'node:fs';

import * as store from '../store.js';
import * as jobs from '../jobs/manager.js';
import { normalizeConfig } from '../nest/index.js';
import { buildGangSheetSvg } from '../export/svg.js';
import { buildGangSheetPdf } from '../export/pdf.js';

export const router = express.Router();

router.get('/', (req, res) => {
  res.json({ jobs: store.listJobs(Number(req.query.limit) || 50), queue: jobs.stats() });
});

router.post('/', async (req, res) => {
  const requested = Array.isArray(req.body.designs) ? req.body.designs : null;
  if (!requested || !requested.length) {
    return res.status(400).json({ error: 'Select at least one design to nest.' });
  }

  const entries = [];
  for (const item of requested) {
    const design = store.getDesign(item.designId);
    if (!design) return res.status(400).json({ error: `Design ${item.designId} no longer exists.` });
    const quantity = Math.max(0, Math.floor(Number(item.quantity ?? design.quantity ?? 1)));
    entries.push({
      designId: design.id,
      name: design.name,
      quantity,
      rotation: item.rotation || design.rotation || 'none',
    });
  }

  const total = entries.reduce((s, e) => s + e.quantity, 0);
  if (total === 0) return res.status(400).json({ error: 'Total quantity is zero — nothing to nest.' });
  if (total > 2000) {
    return res.status(400).json({ error: `${total} parts is beyond this MVP's limit of 2000 per sheet.` });
  }

  const config = normalizeConfig(req.body.config || {});
  const job = {
    id: store.newId(),
    name: req.body.name || `Sheet ${new Date().toLocaleString()}`,
    createdAt: new Date().toISOString(),
    startedAt: null,
    finishedAt: null,
    status: 'queued',
    designs: entries,
    config,
    partCount: total,
    progress: null,
    result: null,
    baseline: null,
    error: null,
    errors: [],
  };

  await jobs.enqueue(job);
  res.status(202).json({ job: store.getJob(job.id) });
});

router.get('/:id', (req, res) => {
  const job = store.getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found.' });
  const live = jobs.getLive(job.id);
  res.json({
    job,
    // A running job's newest layout lives in memory; a finished one has it on
    // the record. Either way the client gets something to draw.
    placements: job.result?.placements ?? live?.placements ?? null,
    progress: job.progress ?? live?.progress ?? null,
  });
});

/** SSE progress stream. */
router.get('/:id/events', (req, res) => {
  const job = store.getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found.' });

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 2000\n\n');

  // Replay current state so a client that connects late is not left blank.
  const live = jobs.getLive(job.id);
  res.write(
    `event: snapshot\ndata: ${JSON.stringify({
      type: 'snapshot',
      job,
      progress: job.progress ?? live?.progress ?? null,
      placements: job.result?.placements ?? live?.placements ?? null,
    })}\n\n`,
  );

  if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
    res.end();
    return;
  }

  const unsubscribe = jobs.subscribe(job.id, res);
  const keepAlive = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      /* closed */
    }
  }, 15000);

  req.on('close', () => {
    clearInterval(keepAlive);
    unsubscribe();
  });
});

router.post('/:id/cancel', (req, res) => {
  const job = store.getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found.' });
  if (job.status !== 'running' && job.status !== 'queued') {
    return res.status(409).json({ error: `Job is already ${job.status}.` });
  }
  const outcome = jobs.cancel(job.id);
  res.json({ outcome });
});

router.delete('/:id', async (req, res) => {
  const ok = await store.deleteJob(req.params.id);
  if (!ok) return res.status(404).json({ error: 'Job not found.' });
  res.status(204).end();
});

// --- export ---------------------------------------------------------------

async function loadLayout(jobId) {
  const job = store.getJob(jobId);
  if (!job) return { error: 'Job not found.', status: 404 };

  const placements = job.result?.placements ?? jobs.getLive(jobId)?.placements;
  if (!placements || !placements.length) {
    return { error: 'This job has no layout to export yet.', status: 409 };
  }

  const layout = {
    placements,
    usedLengthMm: job.result?.usedLengthMm ?? 0,
    rollWidthMm: job.result?.rollWidthMm ?? job.config.rollWidthMm,
    utilization: job.result?.utilization ?? 0,
  };

  // The exporters need each design's original markup and its parse metadata.
  const designsById = new Map();
  for (const entry of job.designs) {
    const design = store.getDesign(entry.designId);
    if (!design) continue;
    const geometry = await store.loadGeometry(entry.designId);
    let svgText = null;
    try {
      svgText = await store.loadSvgText(design);
    } catch {
      /* fall back to outlines for this design */
    }
    designsById.set(entry.designId, {
      name: design.name,
      svgText,
      contours: geometry?.contours || [],
      holes: geometry?.holes || [],
      source: geometry?.source || null,
    });
  }

  return { job, layout, designsById };
}

router.get('/:id/export.svg', async (req, res) => {
  const loaded = await loadLayout(req.params.id);
  if (loaded.error) return res.status(loaded.status).json({ error: loaded.error });

  const { svg, warnings } = buildGangSheetSvg(loaded.layout, loaded.designsById, {
    includeArtwork: req.query.artwork !== '0',
    includeOutlines: req.query.outlines === '1',
    includeRollBorder: req.query.border !== '0',
    background: req.query.background === '0' ? null : '#ffffff',
    title: loaded.job.name,
  });

  await fs.writeFile(store.exportPath(`${loaded.job.id}.svg`), svg, 'utf8').catch(() => {});
  if (warnings.length) res.setHeader('X-Export-Warnings', encodeURIComponent(warnings.join(' | ')));
  res.setHeader('Content-Disposition', `attachment; filename="${safeFilename(loaded.job.name)}.svg"`);
  res.type('image/svg+xml').send(svg);
});

router.get('/:id/export.pdf', async (req, res) => {
  const loaded = await loadLayout(req.params.id);
  if (loaded.error) return res.status(loaded.status).json({ error: loaded.error });

  try {
    const { buffer, warnings, mode, pages } = await buildGangSheetPdf(loaded.layout, loaded.designsById, {
      includeOutlines: req.query.outlines === '1',
      includeRollBorder: req.query.border === '1',
      title: loaded.job.name,
    });
    await fs.writeFile(store.exportPath(`${loaded.job.id}.pdf`), buffer).catch(() => {});
    if (warnings.length) res.setHeader('X-Export-Warnings', encodeURIComponent(warnings.join(' | ')));
    res.setHeader('X-Export-Mode', mode);
    res.setHeader('X-Export-Pages', String(pages));
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename(loaded.job.name)}.pdf"`);
    res.type('application/pdf').send(buffer);
  } catch (err) {
    res.status(500).json({ error: `PDF export failed: ${err.message}` });
  }
});

function safeFilename(name) {
  return (
    String(name || 'gang-sheet')
      .replace(/[^a-z0-9._-]+/gi, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'gang-sheet'
  );
}
