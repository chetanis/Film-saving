# Sample designs

Drop these on the upload area to try the nester without hunting for artwork.
They deliberately cover the cases that break naive SVG importers:

| File | What it exercises |
| --- | --- |
| `logo-l.svg` | Concave L outline — the shape where true-shape nesting beats bounding boxes most |
| `star-badge.svg` | Deeply concave star, declared in `mm` |
| `name-bar.svg` | Rounded rectangle (`rx`/`ry`), wide and short |
| `ring.svg` | Compound path with `fill-rule="evenodd"` — a real hole, not a filled disc |
| `arrow-sticker.svg` | Transformed group, `<use>` reference, and a gradient fill |
| `outline-only.svg` | Stroke-only artwork with no fill — must still get area |
| `pixels-96dpi.svg` | Unitless coordinates — the file whose size depends on the assumed DPI |

`pixels-96dpi.svg` is the one to try the **DPI** control on: at 96 DPI it is
50.8 × 50.8 mm, at 72 DPI it is 67.7 × 67.7 mm. Nothing in the file says which
is right, which is exactly why the app asks instead of guessing.
