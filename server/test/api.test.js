/**
 * End-to-end HTTP test: upload -> configure -> nest (in a real worker thread)
 * -> stream progress -> export SVG and PDF.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'film-saving-test-'));
process.env.FILM_SAVING_DATA_DIR = dataDir;

const store = await import('../src/store.js');
const { createApp } = await import('../src/app.js');

await store.init();
const server = createApp({ serveClient: false }).listen(0);
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

test.after(async () => {
  server.close();
  await fs.rm(dataDir, { recursive: true, force: true });
});

const svgFile = (name, body, w, h) => {
  const text = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}">${body}</svg>`;
  return [new Blob([text], { type: 'image/svg+xml' }), name];
};

async function upload(...files) {
  const form = new FormData();
  for (const [blob, name] of files) form.append('files', blob, name);
  const res = await fetch(`${base}/api/designs`, { method: 'POST', body: form });
  return { status: res.status, body: await res.json() };
}

async function waitForJob(id, { timeoutMs = 60000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${base}/api/jobs/${id}`);
    const body = await res.json();
    if (['completed', 'failed', 'cancelled'].includes(body.job.status)) return body;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('job did not finish in time');
}

test('health endpoint advertises defaults', async () => {
  const res = await fetch(`${base}/api/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.ok(body.defaults.rollWidthMm > 0);
  assert.ok(body.rotationModes.free);
});

test('upload accepts good SVGs and rejects bad ones with reasons', async () => {
  const { status, body } = await upload(
    svgFile('star.svg', '<path d="M0,0 H60 V24 H24 V60 H0 Z" fill="black"/>', 60, 60),
    svgFile('empty.svg', '', 20, 20),
    [new Blob(['not an svg'], { type: 'text/plain' }), 'notes.txt'],
  );

  assert.equal(status, 201);
  assert.equal(body.designs.length, 1);
  assert.equal(body.rejected.length, 2);

  const design = body.designs[0];
  assert.equal(design.name, 'star');
  assert.ok(Math.abs(design.widthMm - 60) < 0.1, `width ${design.widthMm}`);
  assert.equal(design.quantity, 1);
  assert.ok(design.scaleSource.includes('viewBox'));

  assert.match(body.rejected.find((r) => r.filename === 'notes.txt').error, /Only SVG files/);
  assert.match(body.rejected.find((r) => r.filename === 'empty.svg').error, /No vector geometry/i);
});

test('the debug outline endpoint renders the parsed polygons', async () => {
  const { body } = await upload(svgFile('circle.svg', '<circle cx="20" cy="20" r="18" fill="black"/>', 40, 40));
  const id = body.designs[0].id;

  const res = await fetch(`${base}/api/designs/${id}/outline.svg`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /image\/svg\+xml/);
  const svg = await res.text();
  assert.match(svg, /<path d="M/, 'expected a polygon path');
  assert.match(svg, /<circle/, 'expected vertex markers');

  const source = await fetch(`${base}/api/designs/${id}/source.svg`);
  assert.equal(source.status, 200);
  assert.match(await source.text(), /<circle cx="20"/);
});

test('changing DPI re-parses the design at a new physical size', async () => {
  const form = new FormData();
  const text = '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="black"/></svg>';
  form.append('files', new Blob([text], { type: 'image/svg+xml' }), 'px.svg');
  const created = await (await fetch(`${base}/api/designs`, { method: 'POST', body: form })).json();
  const id = created.designs[0].id;
  assert.ok(Math.abs(created.designs[0].widthMm - 25.4) < 0.1, `96dpi -> ${created.designs[0].widthMm}mm`);

  const res = await fetch(`${base}/api/designs/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dpi: 72, quantity: 4, rotation: 'quarter' }),
  });
  assert.equal(res.status, 200);
  const { design } = await res.json();
  assert.ok(Math.abs(design.widthMm - 33.87) < 0.1, `72dpi -> ${design.widthMm}mm`);
  assert.equal(design.quantity, 4);
  assert.equal(design.rotation, 'quarter');
});

test('full job lifecycle: nest in a worker, stream progress, export SVG and PDF', async () => {
  const { body: up } = await upload(
    svgFile('L.svg', '<path d="M0,0 H60 V24 H24 V60 H0 Z" fill="black"/>', 60, 60),
    svgFile(
      'grad.svg',
      '<defs><linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient></defs>' +
        '<circle cx="20" cy="20" r="18" fill="url(#g)"/>',
      40,
      40,
    ),
  );
  assert.equal(up.designs.length, 2);
  const [lShape, gradient] = up.designs;

  const createRes = await fetch(`${base}/api/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Test sheet',
      designs: [
        { designId: lShape.id, quantity: 8, rotation: 'quarter' },
        { designId: gradient.id, quantity: 6, rotation: 'none' },
      ],
      config: { rollWidthMm: 300, spacingMm: 3, edgeMarginMm: 5, timeBudgetMs: 4000, populationSize: 6 },
    }),
  });
  assert.equal(createRes.status, 202);
  const { job } = await createRes.json();
  assert.equal(job.status, 'queued');
  assert.equal(job.partCount, 14);

  // SSE stream must deliver progress and a terminal event.
  const sse = await fetch(`${base}/api/jobs/${job.id}/events`);
  assert.equal(sse.status, 200);
  assert.match(sse.headers.get('content-type'), /text\/event-stream/);

  const seen = [];
  const reader = sse.body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  const readUntilDone = (async () => {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffered += decoder.decode(value, { stream: true });
      for (const chunk of buffered.split('\n\n')) {
        const m = /^event: (\w+)/m.exec(chunk);
        if (m) seen.push(m[1]);
      }
      buffered = buffered.slice(buffered.lastIndexOf('\n\n') + 2);
      if (seen.includes('done')) break;
    }
    reader.cancel().catch(() => {});
  })();

  const finished = await waitForJob(job.id);
  await Promise.race([readUntilDone, new Promise((r) => setTimeout(r, 3000))]);

  assert.equal(finished.job.status, 'completed', finished.job.error || '');
  assert.ok(seen.includes('snapshot'), `events seen: ${seen.join(',')}`);
  assert.ok(seen.includes('progress'), `expected progress events, saw: ${seen.join(',')}`);

  const result = finished.job.result;
  assert.equal(result.partCount, 14);
  assert.equal(finished.placements.length, 14);
  assert.ok(result.usedLengthMm > 0);
  assert.ok(result.utilization > 0 && result.utilization < 1, `utilization ${result.utilization}`);
  assert.ok(finished.job.baseline.usedLengthMm >= result.usedLengthMm, 'NFP should not lose to the shelf baseline');

  // --- SVG export ---
  const svgRes = await fetch(`${base}/api/jobs/${job.id}/export.svg`);
  assert.equal(svgRes.status, 200);
  assert.match(svgRes.headers.get('content-disposition'), /filename="Test-sheet\.svg"/);
  const svg = await svgRes.text();

  assert.match(svg, new RegExp(`width="${result.rollWidthMm}mm"`), 'roll width in mm');
  assert.match(svg, /viewBox="0 0 /);
  // Only count <use> elements that instance a design — embedded source artwork
  // may legitimately contain <use> of its own.
  assert.equal((svg.match(/<use href="#design-\d+"/g) || []).length, 14, 'one <use> per placed part');
  // The gradient must survive, and its id must have been namespaced.
  assert.match(svg, /linearGradient id="d\d+-g"/, 'gradient ids should be namespaced');
  assert.match(svg, /url\(#d\d+-g\)/, 'gradient references should be rewritten to match');

  const declaredHeight = Number(/height="([\d.]+)mm"/.exec(svg)[1]);
  assert.ok(
    Math.abs(declaredHeight - result.usedLengthMm) < 0.01,
    `sheet height ${declaredHeight} should equal reported length ${result.usedLengthMm}`,
  );

  // --- PDF export ---
  const pdfRes = await fetch(`${base}/api/jobs/${job.id}/export.pdf`);
  assert.equal(pdfRes.status, 200);
  assert.equal(pdfRes.headers.get('x-export-mode'), 'artwork', 'expected full-artwork PDF rendering');
  assert.equal(pdfRes.headers.get('x-export-pages'), '1');
  const pdf = Buffer.from(await pdfRes.arrayBuffer());
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.ok(pdf.length > 1000, `pdf looks too small (${pdf.length} bytes)`);

  // Page box must be the real sheet size in points.
  const mediaBox = /MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(pdf.toString('latin1'));
  assert.ok(mediaBox, 'expected a MediaBox');
  const expectedWidthPt = (result.rollWidthMm * 72) / 25.4;
  const expectedHeightPt = (result.usedLengthMm * 72) / 25.4;
  assert.ok(Math.abs(Number(mediaBox[1]) - expectedWidthPt) < 0.5, `pdf width ${mediaBox[1]} vs ${expectedWidthPt}`);
  assert.ok(Math.abs(Number(mediaBox[2]) - expectedHeightPt) < 0.5, `pdf height ${mediaBox[2]} vs ${expectedHeightPt}`);

  // Job history should list it.
  const list = await (await fetch(`${base}/api/jobs`)).json();
  assert.ok(list.jobs.some((j) => j.id === job.id && j.status === 'completed'));
});

test('a running job can be cancelled and still yields a layout', async () => {
  const { body: up } = await upload(svgFile('L2.svg', '<path d="M0,0 H60 V24 H24 V60 H0 Z" fill="black"/>', 60, 60));
  const created = await (
    await fetch(`${base}/api/jobs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Cancel me',
        designs: [{ designId: up.designs[0].id, quantity: 30, rotation: 'free' }],
        config: { rollWidthMm: 300, timeBudgetMs: 120000, stallGenerations: 500 },
      }),
    })
  ).json();

  // Let it get far enough to have a best-so-far, then stop it.
  await new Promise((r) => setTimeout(r, 1500));
  const cancelRes = await fetch(`${base}/api/jobs/${created.job.id}/cancel`, { method: 'POST' });
  assert.equal(cancelRes.status, 200);

  const finished = await waitForJob(created.job.id, { timeoutMs: 30000 });
  assert.ok(['completed', 'cancelled'].includes(finished.job.status), `status ${finished.job.status}`);
  assert.ok(finished.placements && finished.placements.length === 30, 'cancelling must still return a full layout');

  const svgRes = await fetch(`${base}/api/jobs/${created.job.id}/export.svg`);
  assert.equal(svgRes.status, 200, 'a cancelled job must still be exportable');
});

test('job creation validates its inputs', async () => {
  const noDesigns = await fetch(`${base}/api/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ designs: [] }),
  });
  assert.equal(noDesigns.status, 400);
  assert.match((await noDesigns.json()).error, /at least one design/i);

  const { body: up } = await upload(svgFile('q.svg', '<rect width="10" height="10" fill="black"/>', 10, 10));
  const zeroQty = await fetch(`${base}/api/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ designs: [{ designId: up.designs[0].id, quantity: 0 }] }),
  });
  assert.equal(zeroQty.status, 400);
  assert.match((await zeroQty.json()).error, /quantity is zero/i);

  const missing = await fetch(`${base}/api/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ designs: [{ designId: 'nope', quantity: 1 }] }),
  });
  assert.equal(missing.status, 400);
});

test('a design too wide for the roll fails the job with an actionable message', async () => {
  const { body: up } = await upload(svgFile('wide.svg', '<rect width="400" height="40" fill="black"/>', 400, 40));
  const created = await (
    await fetch(`${base}/api/jobs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        designs: [{ designId: up.designs[0].id, quantity: 2, rotation: 'none' }],
        config: { rollWidthMm: 200, timeBudgetMs: 2000 },
      }),
    })
  ).json();

  const finished = await waitForJob(created.job.id);
  assert.equal(finished.job.status, 'failed');
  assert.match(finished.job.error, /roll width is usable/i);
});

test('deleting a design removes its files', async () => {
  const { body } = await upload(svgFile('temp.svg', '<rect width="10" height="10" fill="black"/>', 10, 10));
  const id = body.designs[0].id;
  assert.ok(await store.loadGeometry(id));

  const del = await fetch(`${base}/api/designs/${id}`, { method: 'DELETE' });
  assert.equal(del.status, 204);
  assert.equal(store.getDesign(id), null);
  assert.equal(await store.loadGeometry(id), null);
  assert.equal((await fetch(`${base}/api/designs/${id}`)).status, 404);
});
