/**
 * Gang-sheet PDF export.
 *
 * PDF's native unit is the point (1/72 inch), so millimetres convert exactly:
 * pt = mm * 72 / 25.4. The page is sized to the real sheet, which means the file
 * prints 1:1 with no scaling-dialog guesswork.
 *
 * The primary path renders the same SVG the SVG exporter produces, so both
 * formats are guaranteed to show the same thing. If a source file uses SVG
 * features the renderer chokes on, the whole document is re-rendered from the
 * parsed silhouettes — dimensionally exact, visually degraded — and the response
 * says so rather than shipping a silently broken file.
 */
import PDFDocument from 'pdfkit';
import SVGtoPDF from 'svg-to-pdfkit';

import { placedContours, placedHoles } from './layout.js';
import { buildGangSheetSvg } from './svg.js';

export const MM_TO_PT = 72 / 25.4;

/** PDF coordinates are capped at 14400 pt (200 in) per side. */
const MAX_PAGE_PT = 14400;

function drawOutlines(doc, layout, designsById, offsetMm) {
  doc.save();
  doc.translate(0, -offsetMm * MM_TO_PT);
  for (const p of layout.placements) {
    const design = designsById.get(p.designId);
    if (!design) continue;
    const rings = [...placedContours(p, design), ...placedHoles(p, design)];
    if (!rings.length) continue;
    for (const ring of rings) {
      doc.moveTo(ring[0].x * MM_TO_PT, ring[0].y * MM_TO_PT);
      for (let i = 1; i < ring.length; i++) doc.lineTo(ring[i].x * MM_TO_PT, ring[i].y * MM_TO_PT);
      doc.closePath();
    }
    doc.fillColor('#111111').fill('even-odd');
  }
  doc.restore();
}

/**
 * @returns {Promise<{buffer: Buffer, pages: number, mode: 'artwork'|'outline', warnings: string[]}>}
 */
export async function buildGangSheetPdf(layout, designsById, options = {}) {
  const { includeOutlines = false, includeRollBorder = false, title = 'Gang sheet' } = options;

  const warnings = [];
  const widthMm = layout.rollWidthMm;
  const totalHeightMm = Math.max(layout.usedLengthMm, 1);
  const widthPt = widthMm * MM_TO_PT;

  const maxPageMm = MAX_PAGE_PT / MM_TO_PT;
  const pageCount = Math.max(1, Math.ceil(totalHeightMm / maxPageMm));
  if (pageCount > 1) {
    warnings.push(
      `The sheet is ${(totalHeightMm / 1000).toFixed(2)} m long, beyond the 5.08 m PDF page limit, ` +
        `so it was split across ${pageCount} pages that butt together end to end. The SVG export is a single sheet.`,
    );
  }

  const { svg, warnings: svgWarnings } = buildGangSheetSvg(layout, designsById, {
    includeArtwork: true,
    includeOutlines,
    includeRollBorder,
    background: null,
    title,
  });
  warnings.push(...svgWarnings);

  /**
   * Render the whole document in one mode. On failure the caller starts over
   * with a fresh document, so a half-drawn page can never reach the output.
   */
  const render = (mode) =>
    new Promise((resolve, reject) => {
      const doc = new PDFDocument({
        autoFirstPage: false,
        compress: true,
        info: {
          Title: title,
          Creator: 'film-saving gang-sheet nester',
          Subject:
            `${layout.placements.length} parts, ${widthMm.toFixed(1)} x ${totalHeightMm.toFixed(1)} mm, ` +
            `${(layout.utilization * 100).toFixed(1)}% utilisation`,
        },
      });

      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('error', reject);
      doc.on('end', () => resolve(Buffer.concat(chunks)));

      try {
        for (let page = 0; page < pageCount; page++) {
          const offsetMm = page * maxPageMm;
          const pageHeightMm = Math.min(maxPageMm, totalHeightMm - offsetMm);
          doc.addPage({ size: [widthPt, pageHeightMm * MM_TO_PT], margin: 0 });
          doc.save();
          doc.rect(0, 0, widthPt, pageHeightMm * MM_TO_PT).clip();
          if (mode === 'artwork') {
            // The full sheet is drawn each time; the clip window selects the page.
            SVGtoPDF(doc, svg, 0, -offsetMm * MM_TO_PT, {
              width: widthPt,
              height: totalHeightMm * MM_TO_PT,
              preserveAspectRatio: 'none',
            });
          } else {
            drawOutlines(doc, layout, designsById, offsetMm);
          }
          doc.restore();
        }
        doc.end();
      } catch (err) {
        reject(err);
      }
    });

  try {
    const buffer = await render('artwork');
    return { buffer, pages: pageCount, mode: 'artwork', warnings };
  } catch (err) {
    warnings.push(
      `The artwork could not be rendered into PDF (${err.message}). The sheet was drawn from the parsed ` +
        'outlines instead — dimensions are correct, but gradients and fine paint detail are lost. ' +
        'The SVG export is unaffected.',
    );
    const buffer = await render('outline');
    return { buffer, pages: pageCount, mode: 'outline', warnings };
  }
}
