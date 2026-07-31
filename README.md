# film-saving

Gang-sheet nesting for print shops (DTF, vinyl, stickers). Upload SVG designs
with quantities, and it arranges them onto a roll of fixed width as tightly as
it can, so you buy less film.

This is the 2D irregular strip-packing problem: the roll has a fixed width and
effectively unlimited length, so the goal is to minimise the length consumed.

On the bundled sample artwork — 54 mixed parts on a 559 mm (22″) roll:

| | Film used | Utilisation |
| --- | --- | --- |
| Bounding-box packing | 530.9 mm | 43.7% |
| True-shape nesting | **405.7 mm** | **57.2%** |

**23.6% less film for the same job.**

## Quick start

```bash
npm install
npm run dev
```

Then open http://localhost:5173. Drag the files from [`samples/`](samples/) onto
the drop zone to try it immediately.

For a single deployable process:

```bash
npm run build     # builds the client
npm start         # server serves the API and the built client on :5174
npm test          # 48 tests
```

Requires Node 20+ (developed on 24).

## How it works

### 1. SVG → silhouette

Real uploads are messy, so nothing is trusted. Every shape becomes a path, the
transform is baked in, curves are flattened in **millimetres** (not arbitrary
user units), and then everything is reduced to *painted area* and unioned:

- Filled subpaths become rings — an unclosed filled path is closed, exactly as a
  renderer would.
- Stroke-only artwork is offset by half the stroke width, so an outline design
  still has area to nest.
- Compound paths, `fill-rule: evenodd`, self-intersections and overlapping
  shapes all resolve correctly because Clipper does the union.
- Live text, raster images, unresolved `<use>`, CSS-only styling and sloppy XML
  produce **warnings shown next to the design** — never a silent wrong result.

Unit scale is read from `width`/`height` + `viewBox`. When a file only has
pixels, the assumed DPI is a per-design control (96 vs 72), because nothing in
the file resolves that ambiguity and guessing wrong prints at the wrong size.

Every design has a **debug view** (`/api/designs/:id/outline.svg`, the toggle
under each thumbnail) that renders the polygons the nester actually uses, with
vertices marked — so you can confirm parsing before blaming the nesting.

### 2. Nesting

Two algorithms behind one interface, so they are directly comparable:

**Shelf packing (v0)** stacks bounding boxes into rows. Instant, predictable,
and the baseline every result is measured against.

**True-shape nesting (NFP + genetic algorithm)** is the headline feature. A
*no-fit polygon* NFP(A, B) is the set of translations where B would overlap A;
a placement is legal exactly when its translation is outside every NFP. Placing
a part is then: take the inner-fit rectangle of the roll, subtract the NFPs of
everything already placed, and pick the best vertex of what remains.

A genetic algorithm searches the two things that greedy placement cannot decide
for itself: **the order parts are placed in**, and **each part's rotation**.

#### Why NFPs are computed by convex decomposition

Clipper ships `MinkowskiSum`, and NFP(A, B) = A ⊕ (−B), so the obvious approach
is to call it. **It produces wrong answers for concave inputs** — it invents
spurious holes, i.e. it reports overlapping placements as legal. Instead:

1. Convex-decompose both polygons (ear clipping + Hertel–Mehlhorn merge).
2. Minkowski each convex pair — that is exactly the convex hull of pairwise
   vertex sums, and is exact.
3. Union the results, since Minkowski distributes over union.

This is exact for arbitrary concave shapes, and it handles multi-piece designs
for free (a design made of disjoint parts nests as one rigid group).
[`test/nfp.test.js`](server/test/nfp.test.js) verifies it against brute-force
overlap testing on L, C, T and star shapes — thousands of sampled positions,
zero mismatches.

#### What makes it fast enough to be interactive

- **Variants, not instances.** A variant is (design, rotation). 50 copies of one
  design share one variant, so NFP work is paid per variant *pair*. On the
  benchmark that is ~2,000 NFPs computed against ~400,000 cache hits.
- **Bounded look-back.** The search window covers a band around the packing
  frontier, so placing part N costs the same as placing part 1.
- **Integer-space caching.** NFPs are cached in Clipper's integer coordinates,
  so the hot loop does no unit conversion.
- **Cheap mutation.** Reordering reuses cached NFPs; changing a rotation forces
  new ones. When the search stalls it agitates *ordering* and leaves rotations
  alone.

#### Spacing, bleed and margins

Each silhouette is inflated by `bleed + spacing/2` into a **keep-out outline**.
Two parts are legal exactly when their keep-out outlines do not overlap, which
puts the real artwork at least `spacing` apart. All collision logic reduces to
plain overlap — no special cases.

### 3. Anytime results

Nesting runs in a worker thread and streams progress over SSE: current
generation, best-so-far length, live utilisation, and the layout itself. There
is always a current best, so **Stop & keep best** is available at any moment and
the result is fully exportable. (Cancellation flips a flag in a
`SharedArrayBuffer` — a `postMessage` would sit unread, because the worker's
event loop never gets a turn during a synchronous search.)

### 4. Export

`1 user unit = 1 mm`, with physical `width`/`height` in mm, which removes the
DPI ambiguity from the printed result. PDF pages are sized in points
(`pt = mm × 72/25.4`), so sheets print 1:1.

Artwork is **never redrawn**. Each uploaded file's own markup is embedded in
`<defs>` and instanced with `<use>`, so gradients, fill rules and hairlines
survive exactly; ids are namespaced per design so gradients from different files
cannot collide. PDF renders that same SVG, and falls back to drawing parsed
outlines — reporting that it did — rather than shipping a silently broken file.

[`test/samples.test.js`](server/test/samples.test.js) closes the loop: it nests
the real sample artwork, exports the sheet, then **re-parses the exported sheet
with our own SVG parser** and checks the recovered artwork area and position.
A wrong scale or dropped transform anywhere in the chain fails that test.

## Layout

```
server/src/
  geom/        polygon maths, Clipper wrapper, convex decomposition, NFP
  svg/         units, transforms, shape→path, curve flattening, the parser
  nest/        parts/variants, placement, shelf packer, genetic algorithm
  jobs/        worker thread, queue, SSE fan-out, cancellation
  export/      gang-sheet SVG and PDF
  routes/      HTTP API
client/src/    React UI (upload, settings, live preview, stats, history)
samples/       artwork covering the cases that break naive importers
```

Benchmark: `node server/bench/nest-bench.js 45000`

## API

| | |
| --- | --- |
| `POST /api/designs` | Upload SVGs (multipart). Returns parsed designs + per-file rejection reasons |
| `PATCH /api/designs/:id` | Quantity, rotation mode, name, DPI (re-parses) |
| `GET /api/designs/:id/outline.svg` | Debug view of the parsed polygons |
| `POST /api/jobs` | Queue a nesting job |
| `GET /api/jobs/:id/events` | SSE progress + live layout |
| `POST /api/jobs/:id/cancel` | Stop, keeping the best layout |
| `GET /api/jobs/:id/export.svg` | Gang sheet (`?outlines=1`, `?background=0`, `?border=0`) |
| `GET /api/jobs/:id/export.pdf` | Gang sheet, sized in points |

Storage is deliberately boring: files on disk plus one atomically-written JSON
document, under `server/data/` (`FILM_SAVING_DATA_DIR` to relocate). It survives
restarts and needs no service running; the read/write surface is small enough
that SQLite or Postgres is a contained swap.

## Deliberately not in the MVP

Accounts/auth (single-user local), multiple material profiles or printer
integrations, DXF/AI/EPS export (SVG + PDF only), payment/billing, and
team/multi-user features.

Known limits worth naming:

- **CSS `<style>` blocks are not applied.** Paint comes from presentation
  attributes and inline `style`. Files styled purely by CSS class are flagged
  with a warning.
- **Holes are not packed into.** A part's hole is treated as solid for nesting
  purposes — conservative, never overlapping, but leaves some area unused.
- **Rotation is quantised** (default 15°) so the NFP cache stays finite.
- Sheets over 5.08 m split across PDF pages; the SVG stays one sheet.
