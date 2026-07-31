# Build Prompt: Film-Saving Gang-Sheet Nesting Tool (MVP)

Copy everything below into Claude Code as your starting instruction.

---

## Project Overview

Build a web application for print shops (DTF, vinyl, sticker printing) that takes multiple SVG designs with quantities and automatically arranges ("nests") them onto a roll of material as tightly as possible to minimize film/material waste, then exports a print-ready gang sheet.

This solves the **2D irregular strip-packing problem**: material comes on a roll of fixed width and effectively unlimited length, so the goal is to minimize the total length used while fitting all requested copies of all shapes.

## Reference Implementation

Base the core nesting engine on the open-source **SVGnest** project (MIT-licensed, JavaScript): https://github.com/Jack000/SVGnest

It solves this exact problem using:
- **No-Fit Polygon (NFP)** computation to know every valid placement of shape B relative to shape A without overlap (this is what makes it work for *irregular* concave shapes, not just rectangles).
- A **genetic algorithm** to search over placement order and rotation angles, improving the packing over successive generations.
- Curve flattening (SVG paths → line-segment polygons) as a preprocessing step.

You should study/adapt its nesting logic (NFP computation + GA loop) rather than reinventing it, but wrap it in a proper multi-file-upload product with quantities, job management, and clean export — SVGnest itself is a single-file demo, not a product.

## Tech Stack

- **Backend:** Node.js + Express (or Fastify)
- **Nesting engine:** Adapted from SVGnest's JS core (NFP + GA), run as a background job (worker thread or queue), since nesting is CPU-intensive and can take seconds to minutes
- **Frontend:** React + Tailwind, with an SVG/canvas preview of the nested layout
- **Polygon math:** Clipper2 (JS port, e.g. `js-angusj-clipper` or `clipper-lib`) for polygon offsetting (bleed/spacing margins) and boolean ops
- **Storage:** Simple local filesystem or S3-compatible storage for uploaded SVGs and generated gang sheets; SQLite or Postgres for job/design metadata
- **Job queue:** Simple in-process queue is fine for MVP (e.g. `p-queue` or a basic worker_threads pool) — no need for Redis/BullMQ yet unless you want it

## Core User Flow (MVP scope)

1. User uploads one or more SVG files, each representing a distinct design.
2. For each design, user specifies:
   - Quantity needed
   - Whether rotation is allowed (none / 180° flip only / free rotation)
3. User sets material parameters: roll width, spacing/margin between parts (mm), and optional bleed offset.
4. User clicks "Generate Layout."
5. Backend:
   - Parses each SVG, flattens curves into polygons, extracts outlines (treating interior paths as holes where relevant)
   - Cleans/repairs input (closes open paths, removes degenerate/zero-area shapes, warns on invalid files rather than silently failing)
   - Applies the spacing/bleed offset via polygon offsetting
   - Expands each design into its full quantity as individual parts to nest
   - Runs the NFP + genetic algorithm nesting loop against the fixed roll width, for either a fixed time budget (e.g. 30–60 seconds) or until improvement stalls across generations
   - Returns the current best layout as progress updates (this is an "anytime" algorithm — show a live preview and a running "material used" estimate, let the user stop early and grab the current best)
6. User can download the final gang sheet as SVG and PDF.
7. Show a simple efficiency stat: total area of parts vs. total material area used (i.e., % utilization), so the user sees the concrete savings.

## Key Technical Requirements

- **Robust SVG preprocessing:** real user-uploaded files are messy — open paths, disjoint subpaths, self-intersecting curves, embedded raster junk, compound paths. Validate and clean defensively; surface clear errors rather than silent failures or crashes.
- **Rotation handling:** support fixed rotation increments (0/90/180/270) as a v1 fallback, but implement free-angle rotation (e.g. every 5–15°) as the main mode, respecting each design's allowed-rotation setting.
- **Quantity-aware nesting:** don't treat N copies of the same design as N unrelated random shapes — the algorithm should still nest them correctly but you may want basic grouping/ordering heuristics (e.g. try placing larger/more complex shapes first) for better real-world results.
- **Progress + cancellation:** genetic algorithm nesting runs indefinitely improving results — the UI must show live progress (current generation, best utilization %) and let the user stop and accept the current best at any time.
- **Export fidelity:** exported SVG/PDF must preserve exact part outlines and scale/units correctly (watch SVG unit conversion — typically 72px = 1 inch, but this varies by exporting software, so let the user confirm/set the unit scale on upload).

## Suggested Build Order (do this incrementally, confirming each step works before moving on)

1. **Project scaffold:** Express backend + React frontend, basic file upload endpoint, in-memory job model.
2. **SVG parsing pipeline:** parse an uploaded SVG into clean closed polygons (flatten beziers/arcs to line segments), with a debug view that just renders the parsed polygon back out so you can visually confirm correctness before touching nesting logic at all.
3. **Basic bounding-box packing (fallback/v0):** simple shelf/guillotine packing of bounding boxes with quantity expansion and fixed rotations, to get an end-to-end working product fast even before real nesting is wired in.
4. **NFP + genetic algorithm nesting:** port/adapt SVGnest's core NFP computation and GA optimization loop, wire it in behind the same interface as step 3 so you can compare utilization improvement directly.
5. **Job queue + progress reporting:** move nesting to a background worker, stream progress/best-so-far back to the frontend.
6. **Export:** generate final SVG and PDF output from the accepted layout, with correct real-world units and offsets applied.
7. **Polish:** utilization stats, per-design rotation settings UI, error handling/validation messages for bad SVGs, basic job history.

## What to explicitly leave out of MVP (call these out, don't build them yet)

- User accounts/auth (single-user/local is fine for MVP)
- Multiple material profiles/printer integrations
- DXF/AI/EPS export (SVG + PDF only for now)
- Payment/billing
- Team/multi-user collaboration features

## Deliverable

A working local (or simply deployable) web app implementing the flow above, with the bounding-box fallback (step 3) working end-to-end first, then the real irregular NFP-based nesting (step 4) as the headline feature. Prioritize a working vertical slice over completeness — I'd rather see upload → nest → export working roughly than every feature partially done.

Ask me clarifying questions before starting if anything about scope, stack choices, or the nesting approach is ambiguous.
