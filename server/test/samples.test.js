/**
 * Runs the real sample artwork through the whole pipeline, then re-parses the
 * *exported gang sheet* with our own SVG parser.
 *
 * That round trip is the strongest check in the suite: the exporter composes
 * `translate -> rotate -> unit matrix -> artwork origin`, and the parser
 * independently re-derives the geometry from the resulting file. If any part of
 * that transform chain were wrong, the recovered artwork would land in the wrong
 * place, be the wrong size, or fall outside the roll.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { parseSvg } from '../src/svg/parse.js';
import { nest } from '../src/nest/index.js';
import { buildGangSheetSvg } from '../src/export/svg.js';
import { buildGangSheetPdf } from '../src/export/pdf.js';
import { area, boundsOfMany } from '../src/geom/polygon.js';

const SAMPLES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../samples');

async function loadSample(filename, dpi = 96) {
  const svgText = await fs.readFile(path.join(SAMPLES_DIR, filename), 'utf8');
  const parsed = parseSvg(svgText, { dpi });
  return { svgText, parsed };
}

test('every sample file parses into usable geometry', async () => {
  const expectations = {
    'logo-l.svg': { width: 90, height: 90 },
    'star-badge.svg': { width: 64.56, height: 62.46 },
    'name-bar.svg': { width: 120, height: 24 },
    'ring.svg': { width: 56, height: 56, holes: 1 },
    'arrow-sticker.svg': { width: 80, height: 64 },
    'outline-only.svg': { minArea: 200 },
    'pixels-96dpi.svg': { width: 50.8, height: 50.8 },
  };

  for (const [filename, expect] of Object.entries(expectations)) {
    const { parsed } = await loadSample(filename);
    assert.ok(parsed.ok, `${filename}: ${parsed.errors.join()}`);
    assert.ok(parsed.contours.length > 0, `${filename}: no contours`);

    if (expect.width !== undefined) {
      assert.ok(
        Math.abs(parsed.widthMm - expect.width) < 0.6,
        `${filename}: width ${parsed.widthMm.toFixed(2)} expected ~${expect.width}`,
      );
    }
    if (expect.height !== undefined) {
      assert.ok(
        Math.abs(parsed.heightMm - expect.height) < 0.6,
        `${filename}: height ${parsed.heightMm.toFixed(2)} expected ~${expect.height}`,
      );
    }
    if (expect.holes !== undefined) {
      assert.equal(parsed.holes.length, expect.holes, `${filename}: hole count`);
    }
    if (expect.minArea !== undefined) {
      assert.ok(parsed.areaMm2 > expect.minArea, `${filename}: area ${parsed.areaMm2} too small`);
    }
  }
});

test('the unitless sample changes size with the assumed DPI', async () => {
  const at96 = await loadSample('pixels-96dpi.svg', 96);
  const at72 = await loadSample('pixels-96dpi.svg', 72);
  assert.ok(Math.abs(at96.parsed.widthMm - 50.8) < 0.1, `96dpi: ${at96.parsed.widthMm}`);
  assert.ok(Math.abs(at72.parsed.widthMm - 67.73) < 0.1, `72dpi: ${at72.parsed.widthMm}`);
  assert.ok(at96.parsed.warnings.some((w) => /Confirm the scale/i.test(w)), 'expected a scale warning');
});

test('round trip: nest the samples, export, re-parse the sheet, verify placement', async () => {
  const files = ['logo-l.svg', 'star-badge.svg', 'name-bar.svg', 'ring.svg', 'arrow-sticker.svg'];
  const quantities = [6, 8, 4, 6, 4];

  const designs = [];
  const designsById = new Map();
  for (let i = 0; i < files.length; i++) {
    const { svgText, parsed } = await loadSample(files[i]);
    assert.ok(parsed.ok, `${files[i]}: ${parsed.errors.join()}`);
    const id = `d${i}`;
    designs.push({
      id,
      name: files[i],
      contours: parsed.contours,
      holes: parsed.holes,
      quantity: quantities[i],
      rotation: 'quarter',
    });
    designsById.set(id, {
      name: files[i],
      svgText,
      contours: parsed.contours,
      holes: parsed.holes,
      source: parsed.source,
    });
  }

  const config = { rollWidthMm: 559, spacingMm: 3, edgeMarginMm: 5, timeBudgetMs: 8000, populationSize: 8 };
  const out = nest(designs, config);
  assert.ok(out.ok, JSON.stringify(out.errors));

  const totalParts = quantities.reduce((a, b) => a + b, 0);
  assert.equal(out.result.placements.length, totalParts);
  assert.ok(
    out.result.usedLengthMm <= out.baseline.usedLengthMm,
    `nfp ${out.result.usedLengthMm} vs shelf ${out.baseline.usedLengthMm}`,
  );

  // --- export, with nothing but the artwork on the sheet ---
  const { svg } = buildGangSheetSvg(out.result, designsById, {
    includeArtwork: true,
    includeOutlines: false,
    includeRollBorder: false,
    background: null,
    title: 'Round trip',
  });

  assert.match(svg, new RegExp(`width="${config.rollWidthMm}mm"`));
  // Count only the <use> elements that instance a design. Sample artwork can
  // contain <use> of its own (arrow-sticker.svg does), and that markup is
  // embedded verbatim, so a bare /<use /g count would over-report.
  assert.equal((svg.match(/<use href="#design-\d+"/g) || []).length, totalParts);

  // --- re-parse the exported sheet as if it were a fresh upload ---
  const reparsed = parseSvg(svg, { dpi: 96 });
  assert.ok(reparsed.ok, `re-parsing the sheet failed: ${reparsed.errors.join()}`);

  // 1. Recovered artwork must sit inside the roll, honouring the edge margin.
  //    (parse.js re-origins to the artwork bbox, so add the recorded origin back.)
  const origin = reparsed.source.originMm;
  const recovered = boundsOfMany(reparsed.contours);
  const sheetMinX = recovered.minX + origin.x;
  const sheetMaxX = recovered.maxX + origin.x;
  const sheetMaxY = recovered.maxY + origin.y;

  assert.ok(sheetMinX >= config.edgeMarginMm - 0.6, `artwork crosses the left margin at x=${sheetMinX.toFixed(2)}`);
  assert.ok(
    sheetMaxX <= config.rollWidthMm - config.edgeMarginMm + 0.6,
    `artwork crosses the right margin at x=${sheetMaxX.toFixed(2)}`,
  );
  assert.ok(
    sheetMaxY <= out.result.usedLengthMm - config.edgeMarginMm + 0.6,
    `artwork runs past the reported sheet length: ${sheetMaxY.toFixed(2)} > ${out.result.usedLengthMm.toFixed(2)}`,
  );

  // 2. Total recovered area must match the sum of the placed parts. This is what
  //    catches a wrong scale or a dropped transform — a 72-vs-96 DPI slip would
  //    show up here as a ~1.78x area error.
  const recoveredArea =
    reparsed.contours.reduce((s, r) => s + area(r), 0) - reparsed.holes.reduce((s, r) => s + area(r), 0);
  const expectedArea = out.result.partAreaMm2;
  const ratio = recoveredArea / expectedArea;
  assert.ok(
    ratio > 0.97 && ratio < 1.03,
    `recovered artwork area ${recoveredArea.toFixed(0)} mm² vs expected ${expectedArea.toFixed(0)} mm² (ratio ${ratio.toFixed(4)})`,
  );

  // 3. The PDF must render the real artwork at the real size.
  const pdf = await buildGangSheetPdf(out.result, designsById, { title: 'Round trip' });
  assert.equal(pdf.mode, 'artwork', `PDF fell back to outlines: ${pdf.warnings.join(' | ')}`);
  assert.equal(pdf.pages, 1);
  assert.equal(pdf.buffer.subarray(0, 5).toString(), '%PDF-');

  const mediaBox = /MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(pdf.buffer.toString('latin1'));
  assert.ok(mediaBox, 'expected a MediaBox');
  assert.ok(Math.abs(Number(mediaBox[1]) - (config.rollWidthMm * 72) / 25.4) < 0.5, 'pdf width');
  assert.ok(Math.abs(Number(mediaBox[2]) - (out.result.usedLengthMm * 72) / 25.4) < 0.5, 'pdf height');

  // Keep the artefacts around when debugging locally.
  if (process.env.KEEP_EXPORTS) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'film-saving-export-'));
    await fs.writeFile(path.join(dir, 'sheet.svg'), svg);
    await fs.writeFile(path.join(dir, 'sheet.pdf'), pdf.buffer);
    console.log(`exports written to ${dir}`);
  }
});

test('stroke-only artwork survives the round trip with area intact', async () => {
  const { svgText, parsed } = await loadSample('outline-only.svg');
  const designsById = new Map([
    ['s', { name: 'outline', svgText, contours: parsed.contours, holes: parsed.holes, source: parsed.source }],
  ]);
  const out = nest(
    [{ id: 's', name: 'outline', contours: parsed.contours, holes: parsed.holes, quantity: 4, rotation: 'none' }],
    { rollWidthMm: 300, spacingMm: 2, edgeMarginMm: 3, timeBudgetMs: 2000 },
  );
  assert.ok(out.ok, JSON.stringify(out.errors));

  const { svg } = buildGangSheetSvg(out.result, designsById, { background: null, includeRollBorder: false });
  const reparsed = parseSvg(svg);
  assert.ok(reparsed.ok, reparsed.errors.join());

  const recovered = reparsed.contours.reduce((s, r) => s + area(r), 0);
  const ratio = recovered / out.result.partAreaMm2;
  assert.ok(ratio > 0.95 && ratio < 1.05, `stroke area ratio ${ratio.toFixed(3)}`);
});
