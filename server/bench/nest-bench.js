/**
 * Nesting benchmark. Run with:  node bench/nest-bench.js [timeBudgetMs]
 *
 * Prints shelf-vs-NFP utilisation and timing for a realistic mixed DTF job so
 * the engine's behaviour on production-sized sheets is easy to re-check.
 */
import { nest } from '../src/nest/index.js';
import { parseSvg } from '../src/svg/parse.js';

const timeBudgetMs = Number(process.argv[2]) || 20000;

const svg = (body, w, h) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}">${body}</svg>`;

const star = (cx, cy, outer, inner, points) => {
  const pts = [];
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = (Math.PI * i) / points - Math.PI / 2;
    pts.push(`${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`);
  }
  return `<polygon points="${pts.join(' ')}" fill="black"/>`;
};

const catalogue = [
  ['logo-L', svg('<path d="M0,0 H90 V36 H36 V90 H0 Z" fill="black"/>', 90, 90), 18, 'quarter'],
  ['star-badge', svg(star(35, 35, 34, 15, 5), 70, 70), 24, 'free'],
  ['name-bar', svg('<rect x="0" y="0" width="120" height="22" rx="8" fill="black"/>', 120, 22), 20, 'quarter'],
  ['circle-patch', svg('<circle cx="26" cy="26" r="25" fill="black"/>', 52, 52), 30, 'none'],
  [
    'arrow',
    svg('<path d="M0,20 L40,20 L40,0 L80,32 L40,64 L40,44 L0,44 Z" fill="black"/>', 80, 64),
    12,
    'free',
  ],
];

const designs = catalogue.map(([id, text, quantity, rotation]) => {
  const parsed = parseSvg(text);
  if (!parsed.ok) throw new Error(`${id}: ${parsed.errors.join()}`);
  return { id, name: id, contours: parsed.contours, holes: parsed.holes, quantity, rotation };
});

const totalParts = designs.reduce((s, d) => s + d.quantity, 0);
console.log(`Job: ${designs.length} designs, ${totalParts} parts, 560 mm roll, ${timeBudgetMs} ms budget\n`);

let lastLine = 0;
const started = Date.now();
const out = nest(
  designs,
  {
    rollWidthMm: 560,
    spacingMm: 3,
    edgeMarginMm: 5,
    rotationStepDeg: 15,
    timeBudgetMs,
    populationSize: 10,
    stallGenerations: 40,
  },
  {
    onProgress: (e) => {
      if (!e.improved && Date.now() - lastLine < 1500) return;
      lastLine = Date.now();
      console.log(
        `  gen ${String(e.generation).padStart(3)} | ` +
          `${((Date.now() - started) / 1000).toFixed(1)}s | ` +
          `length ${e.bestUsedLengthMm.toFixed(1)} mm | ` +
          `util ${(e.utilization * 100).toFixed(1)}% | ` +
          `nfp cache ${e.nfpCache.size} (${e.nfpCache.misses} computed)`,
      );
    },
  },
);

if (!out.ok) {
  console.error('FAILED', out.errors);
  process.exit(1);
}

const { result, baseline } = out;
const pct = (v) => `${(v * 100).toFixed(1)}%`;
const saving = 1 - result.usedLengthMm / baseline.usedLengthMm;

console.log('\n--- result ---');
console.log(`parts placed     ${result.partCount}/${totalParts}`);
console.log(`shelf baseline   ${baseline.usedLengthMm.toFixed(1)} mm   util ${pct(baseline.utilization)}`);
console.log(`NFP + GA         ${result.usedLengthMm.toFixed(1)} mm   util ${pct(result.utilization)}`);
console.log(`film saved       ${pct(saving)}  (${(baseline.usedLengthMm - result.usedLengthMm).toFixed(1)} mm)`);
console.log(`generations      ${result.generations} (${result.evaluations} layouts evaluated)`);
console.log(`stopped because  ${result.stopReason}`);
console.log(`nfp cache        ${result.nfpCache.size} entries, ${result.nfpCache.misses} computed, ${result.nfpCache.hits} hits`);
console.log(`wall time        ${((Date.now() - started) / 1000).toFixed(1)}s`);
