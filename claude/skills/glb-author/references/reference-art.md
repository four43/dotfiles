# Reference art: gathering it, and measuring a model against it

A painted 3/4 view or a contact sheet shows the style. It doesn't fix the shape: matched by eye at thumbnail
size, a fuselage comes out as a "basic oval" and every check still passes. For anything whose shape matters
(vehicles, characters, buildings), get an **orthographic three-view**. Trace the build numbers from it, then
overlay renders on it.

## Stage 0: gather the resources before the spec

Nothing is modelled until this kit is on disk (next to the build script, e.g. `ref/`) and each piece has been
Read at full size. When a piece is missing, stop and ask the user for it, with the prompt below filled in.

| # | Resource | Why | File |
|---|---|---|---|
| 1 | **A text description** of the design and its core styling choices: what it is, era, materials, palette, how chunky or detailed, edge treatment (crisp or soft), what makes it recognisable | the spec's `title`, `description` and the style checks; settles what the pictures leave open | `ref/description.md` |
| 2 | **A side, top and front view of one design, at one scale and lined up**: the classic three-view. Plain dark silhouettes or line art on white beat a blueprint grid. Nose and tail at the same x in every view | every outline in the build is traced from it, and every render is overlaid on it | `ref/three-view.png` |
| 3 | **Two or three cross-sections** of the main body (for an aircraft: at the windscreen, mid-cabin and tail cone) | the section is the hardest thing to guess from a perspective picture: it is where an "oval" fuselage goes wrong | on the same sheet, or `ref/sections.png` |
| 4 | **A few numbers**: length, span or width, height, plus anything that must hold ("the snout is 70% of the cabin width", "3 blades", "5 windows a side") | the scale, and checks the drawing can't make by itself | in `description.md` and the spec |
| 5 | **One painted 3/4 view** for style (a contact sheet crop is fine) | colours, wear, edge rounding: the `--ref` comparison | `ref/style.png` |
| 6 | **Close-ups of the details** that matter (windscreen, door, lights, controls) when the three-view is too small to show them | the detail inventory (SKILL.md, the details pass) is traced from these | `ref/detail-*.png` |

A small prop (a crate, a lamp) needs only 1, 4 and 5. Anything with a silhouette someone will recognise needs
1-5.

### Asking an image model for them

`art-pipeline.md` runs the whole thing: style doc, questions, hero image, `OBJECT.md`, and each sheet through
OpenRouter with `scripts/imagegen.mjs` (which applies the rules below). By hand, with Nano Banana / Gemini
image or similar:

- **Attach the style art** as an input image in every request, or the generator invents a different design.
- **One design, said once:** "Using the attached <thing> as the design ...". Ask for the views of *that* design.
- **Say every count** (blades, windows, wheels, doors): otherwise the model chooses, differently in each view.
- **Ask for plain line art on white**, no perspective, no shadows, no blueprint blue or grid, no texture.
- **Ask for the numbers in a specification block** on the sheet, so they travel with the drawing.
- **One sheet at a time**, and check it (the table under *Check the sheet*) before asking for the next.

The description (resource 1) can come from the same model or from you: ask the user to confirm it.

```
Describe the attached <thing> as a brief for a 3D modeller: what it is and its era; overall proportions;
the shapes that make it recognisable; materials and finish; colour palette with hex values; edge treatment
(crisp, bevelled, soft); level of detail (what is modelled, what is painted). Then list every visible
detail (windows, doors, lights, hinges, panel lines, antennas) with its count and where it sits.
```

## Generating a three-view (resources 2-5 on one sheet)

Attach the art the model must match (the contact-sheet crop) as an input image, or the generator invents a
different design. The first "blueprints" for the twin did: a nose-wheel teardrop, while the art was a tail-dragger.

Prompt that worked (Nano Banana 3, the Skerry Twin):

```
Using the attached plane as the design, make a classic aircraft three-view drawing on one sheet:
- TOP view, SIDE view and FRONT view, orthographic (no perspective, no shadows), at the SAME scale,
  lined up: nose and tail at the same x in the top and side views, dashed projection lines between them.
- Clean black line art on a white background. No blueprint blue, no grid, no texture.
- Side view in level attitude with the ground line under the main wheels.
- FUSELAGE CROSS-SECTIONS A-A (windscreen/cockpit), B-B (mid-cabin), C-C (tail cone), each marked on the side view.
- A KEY SPECIFICATIONS block: length <m>, wingspan <m>, height <m>, gear (tail-dragger: main gear forward,
  rear tailwheel), <N>-blade propellers, and any proportion that must hold (snout width = 70% of cabin width).
- A small STYLE REFERENCE 3/4 view in the game's colours (<livery>) in one corner.
```

A details sheet (resource 6) for the parts the three-view draws too small:

```
Using the attached <thing> as the design, draw close-up orthographic details of the <windscreen / door /
landing gear> at a larger scale: front and side views, clean black line art on white, no perspective, no
shadows. Draw it at the design's own level of detail: only the parts the design shows, with their counts and
sizes; mark its position on a small side-view silhouette of the whole <thing> at the same scale as the
three-view.
```

A detail sheet draws as much detail as its prompt names: list mechanical parts (shock strut, brake, leaf
spring) and it draws an engineering manual, whatever the design looks like. Name only what the design shows, and
write the object's detail level (what is modelled, what is painted, what is left out) in its description first.

Fill in the numbers. Say every count you care about (blades, windows, wheels): the model will otherwise
choose, and may choose differently in each view.

### Check the sheet before tracing it

| Check | How | Seen on the twin |
|---|---|---|
| Top and side share a scale and an x axis | nose and tail tip at the same x in both crops | yes, to the pixel |
| Front view at the same scale | its fuselage width = the top view's; its span = the stated span | **no**: wings ~16% short; used only for dihedral and gear layout |
| Counts agree across views | blades, windows, gear legs | front view 4 blades, art and style view 3 |
| Numbers agree with the drawing | stated length ÷ traced length gives the scale; check span and height with it | height 5.41 m traced vs 4.8 m stated (stated is in ground attitude) |
| Hidden lines | belly behind a nacelle, tail cone under a fin, fuselage edge under a wing root | bridge them smoothly and say so in the script |

A view that disagrees is not traced: take only what it shows reliably, and tell the user.

## Tracing it into the build

1. Crop each view (`magick sheet.jpg -crop WxH+X+Y +repage side.png`) and **Read each crop at full size**. Write
   down the shape traits before any code: profile lines, steps (a windscreen step), the cross-section shape
   (flat floor, boxy sides), fillets, where the widest point is. Each becomes a spec `check`.
2. Scale: `PX = traced length in px / stated length in m`. Datum: an x (the CG, wing quarter chord) and a y
   (mid-fuselage) in the side crop. Use the same crop x origin for top and side.
3. Trace the outline columns:
   ```bash
   uv run --with pillow --with numpy python $SKILL/scripts/refsheet.py trace side.png --x 0:1290:20 --y 120:420
   uv run --with pillow --with numpy python $SKILL/scripts/refsheet.py trace top.png  --x 0:1290:20 --y 0:820 --centre 416.5
   ```
   Side: first/last outline pixel per column = roof/belly. Top: `--centre` gives half-widths. Drop columns where
   another part hides the outline.
4. Put the tables **in pixels** in the build script, converted by `PX` and the datum. Anyone can then check a
   number against the drawing:
   ```python
   PX, X0, Z0, CL = 96.6, 435, 303, 416.5
   ym = lambda x: (X0 - x) / PX; zm = lambda y: (Z0 - y) / PX; wm = lambda d: d / PX
   FUS_PX = [(40, 293, 354, 29.5), (60, 280, 368, 45), ...]   # x, roof y, belly y, half-width
   ```
   Build the fuselage as rings along those profile lines: a superellipse per station, with separate exponents
   above and below the widest line, set from the cross-sections. Planforms (wing, stab, fin) come from the
   leading/trailing-edge pixels the same way. See `flight-sim/tools/blender-twin/twin.blend.py`.

## Overlaying renders on the drawing

`look.mjs --ref` puts the reference *beside* the model, and the sheet is shrunk until shape errors don't show.
For shape, overlay instead:

```bash
node $SKILL/scripts/look.mjs plane.glb --view left --tile 1400 --out side-tile.png
uv run --with pillow --with numpy python $SKILL/scripts/refsheet.py overlay side-tile.png side.png overlay-side.png \
    --px-per-m 96.6 --size 12.8,5.38 --at 24,23
node $SKILL/scripts/look.mjs plane.glb --view top --tile 1400 --out top-tile.png
uv run --with pillow --with numpy python $SKILL/scripts/refsheet.py overlay top-tile.png top.png overlay-top.png \
    --px-per-m 96.6 --size 12.8,19.4 --at 24,-520.5 --rotate 90
```

`--size` is the model's bounding box in that view (metres, width x height, from validate's `rest bbox`).
`--at` is where the box's top-left corner falls in the drawing, from the datum: x of the nose, and Z0 minus
the top's height times PX (side view) or CL minus the half-span times PX (top view). Read the overlay and list
every place the outlines part: each is a numeric fix (this one found the windscreen panes covering the roof).

For one detail, keep only its region and enlarge it: `--crop x,y,w,h --zoom 5` (drawing pixels, the `crops` of
its `details` entry). The details pass checks every inventory item this way (`references/details.md`).
