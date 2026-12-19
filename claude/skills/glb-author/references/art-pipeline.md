# Art pipeline: from a style to the reference kit

How to get the Stage 0 reference kit (`reference-art.md`) when nothing exists yet: a style, then an object
designed in it, then the sheets the build is traced from. Two documents carry everything, and
`scripts/imagegen.mjs` reads both, so a prompt lives in one place:

| Doc | One per | Holds |
|---|---|---|
| `STYLE.md` | game (or art direction) | the look in words, prompt blocks, production overrides, which style images to attach for what |
| `ref/OBJECT.md` | model | the brief, the numbers and counts, the detail list, the object's prompt block, the hero image |

**Each step ends with the user.** Show the images, ask, wait. The user chooses the style, answers the
questions, picks the hero and accepts each sheet. Never pick for them, and never go on to the next sheet
while the last one is unchecked.

## 1. The style

Ask the user for the game's `STYLE.md`. If there is one, check it has the sections below and run the
**API check**. If there isn't, make one with them:

1. **Style images, in the Gemini app** (or any image tool the user likes). A Gemini app *style* (`@style`, a
   shared-style link) does not work through the API: no API accepts it. Rebuild it from what it is made of:
   images and words. Have the user make 4–8 images with it, each showing it on something different: a
   vehicle or character of the game's kind, a plain prop, a material and palette sheet, a scene. Save them
   next to `STYLE.md`.
2. **The words.** Have the app describe its own style, with the style applied:
   ```
   Write a style guide for a 3D artist reproducing this exact style without seeing it. Cover: rendering
   approach, line/outline treatment, shading model, edge treatment (bevel radius relative to object size),
   surface detail (what is modelled vs painted), wear, palette with hex values and where each is used,
   lighting direction and colour, proportions, and 5 "never do" rules. End with a 60-word prompt block
   that reproduces the style.
   ```
3. **Review it** with the user, image by image: an image that breaks the doc's own rules (realistic
   proportions in a toy style, ink outlines in a no-outline style) is left out or regenerated. One stray
   image pulls every generation toward it.
4. **Add the sections the script reads** (below).

### What `STYLE.md` must contain

imagegen finds blocks by heading; a prompt block is the `>` blockquote under its heading.

| Heading | Content |
|---|---|
| `Prompt Block` | the main style prompt (colour, material, light) |
| `Vehicle Prompt Block`, `Big Jet Prompt Block`, … | optional shape blocks per kind of object |
| `Blueprints` | the override for line art: black on white, orthographic, no shading. Blueprints attach **no** style image: the style pulls line art toward paint, and `refsheet.py trace` needs black on white |
| `Texture References` | the override for texture sheets: flat neutral light, no shadows. Baked light is wrong colour |
| `Reference Images` | a table: `\| **Label** \| \`a.jpeg\`, \`b.jpeg\` \| notes \|`. One row must start with `Palette` (the texture preset uses it) |

Example: `flight-sim/docs/specs/style-ref/STYLE.md`.

### API check (once per style, and after any change to it)

An OpenRouter render must look like the app's. Regenerate two of the style images' subjects through the API
with `--draft`, and put each beside its original (`magick a.jpeg b.png -resize 1000x +append cmp.jpg`):

```bash
node $SKILL/scripts/imagegen.mjs --style STYLE.md --refs "Vehicle style" --block "Prompt Block" \
  --block "Vehicle Prompt Block" --prompt "<the subject of takeoff-orchard.jpeg, in words>" --out check/1.png --draft
```

List what drifted (outlines, too glossy, too many colours, realistic proportions) and turn each into a line of
`STYLE.md`, usually a "never" rule. Two rounds with no drift: the style is ready.

Look at a crop of each at full size, not only the side by side: contour lines and a painted finish only show
up close. Name the medium positively in the prompt block ("a real-time 3D render, like a stylized Unreal or
Blender Cycles game"): texture words such as "hand-painted" pulled Nano Banana 3 into a storybook illustration
with ink edges, and "no outlines" alone did not stop it.

Describing a style image's own subject makes the model copy that image almost shot for shot: that shows the
rendering matches, nothing more. Also run one subject the style images don't show.

## 2. Questions about the object

Ask the user, a few at a time, and write the answers into a draft `ref/OBJECT.md`. For a vehicle:

| Topic | Ask |
|---|---|
| What and why | What is it, what does it do in the game, what real things inspire it (and which must it **not** look like)? |
| Size | Length, span/width, height in metres. Or a real-world size class, and we derive them |
| Layout | Wing position, tail type, gear (tail-dragger, tricycle, floats, skis), engine placement; for a car: cab, bed, axles |
| Counts | Engines, blades, wheels, windows a side, doors, hatches. Every count, said once, goes in every prompt |
| Livery | Which palette colours where; stripes, numbers, markings |
| Moving parts | Control surfaces, doors, gear, propellers, wheels, lids: each needs a pivot (SKILL.md *Pivots*) |
| Sockets | Cargo, cockpit camera, lights, exhaust, tow points |
| Detail level | Close-up (player's vehicle), everyday or far (SKILL.md section 1) — it sets how much the sheets must show |
| Interior | Does a camera go inside? Then the cockpit needs its own detail sheet |
| Variants | Other liveries or versions later? Keep the design shared and the paint separate |

## 3. Design: iterate to a hero image

With the draft object block, make 3–4 concepts with `--draft` (1K: about $0.05 each), show
them side by side, and ask which is closest and what to change. Feed a chosen concept back as `--design` with
the change in `--prompt` until the user accepts one. Then render it once more at full quality, with the chosen
concept as `--design`, and save it as `ref/hero.png`: from here on it *is* the design. Changing the design
later means a new hero and new sheets, never a patched sheet.

## 4. Save the object doc

`ref/OBJECT.md` is Stage 0's resource 1 (the description) and 4 (the numbers):

```markdown
# Skerry Twin

Chunky high-wing twin-prop freighter, the player's mid-game plane. <what makes it recognisable>

## Numbers
Length 12.8 m, span 19.4 m, height 4.8 m. Fuselage width 1.9 m. Bevels 8–15 cm (STYLE: 4–8% of width).

## Counts
2 engines, 3-blade propellers, tail-dragger (2 main wheels + tailwheel), 4 cabin windows a side, 1 cargo door left.

## Details
- windscreen: 3 panes, ...
- cargo door: left side, aft of the wing, hinged forward

#### Object Prompt Block

> Chunky high-wing twin-prop freighter: 2 engines, 3-blade propellers, tail-dragger with 2 main wheels and a
> tailwheel, 4 cabin windows a side, cargo door on the left. Cream-yellow with a terracotta cheat-line.

#### Generation

- Style: `../../docs/specs/style-ref/STYLE.md`
- Style refs: Vehicle style
- Style blocks: Prompt Block, Vehicle Prompt Block
- Design: `hero.png`
```

Paths are relative to `OBJECT.md`. The object block holds every count and the livery: the model forgets
what a prompt doesn't say.

## 5. The sheets

Before the first detail sheet, write the object's **detail level** into `OBJECT.md`: what is modelled, what is
painted, what is left out, read off the hero image. Detail prompts name only parts the hero shows. Otherwise the
sheets come back as engineering drawings (shock struts, brakes, rivets) and the model drifts toward them.

One at a time. Read each at full size, run the checks in `reference-art.md` (*Check the sheet before tracing
it*), and show the user before asking for the next. Write the task prompts to files next to the sheets, so a
sheet can be regenerated exactly (the `.json` sidecar also records the full request).

| Sheet | Command | Task prompt |
|---|---|---|
| `ref/three-view.png` (+ sections) | `--preset blueprint --aspect 16:9 --res 4K` | the three-view prompt in `reference-art.md`, numbers filled in |
| `ref/detail-<part>.png` | `--preset blueprint` | the details-sheet prompt in `reference-art.md` |
| `ref/style.png` | (preset art) | "the design in a 3/4 view from front-left, in its setting" — often the hero itself |
| `ref/tex/livery.png` | `--preset texture --aspect 16:9` | "Orthographic TOP, BOTTOM, LEFT and FRONT views of the design, paint scheme only: base colours, stripes, panel colours and markings exactly placed. No outlines." |
| `ref/tex/<material>.png` | `--preset texture --aspect 1:1` | "One seamless tileable square texture, seen straight on, of <painted riveted alloy> as on the design." Check the seam by tiling it 2×2 (`magick x.png x.png +append \( +clone \) -append +repage check.png`) |
| `ref/tex/decals.png` | `--preset texture --transparent --aspect 1:1` | "The design's markings (roundels, registration, stencils), each flat-on, spaced apart, on a transparent background." |
| `ref/tex/wear.png` | (preset art) | "Close-up of the design's <wing root / cowling>, showing exactly where and how wear and grime sit." |

```bash
cd <model dir>
node $SKILL/scripts/imagegen.mjs --object ref/OBJECT.md --preset blueprint --prompt-file ref/prompts/three-view.txt \
  --out ref/three-view.png --res 4K
```

Texture sheets are references, not UV textures: the livery gives the paint regions (`m.paint` regions or
Blender paint masks) and exact colours, tileables become image textures in the procedural materials, decals
are cut out and placed, the wear close-up tunes the AO and edge-wear masks.

## 6. Build

Stage 0 is done: `ref/` holds the description and numbers (`OBJECT.md`), the three-view, the detail sheets,
the style view and the texture references. Go on with SKILL.md step 1 (the spec): `OBJECT.md`'s counts and
details become the spec's `checks` and `details`, its numbers the `size`.

## imagegen.mjs

```
node $SKILL/scripts/imagegen.mjs [--object OBJECT.md] [--style STYLE.md] [--preset art|blueprint|texture]
  [--refs <row label>]... [--block <heading>]... [--design <image>]...
  --prompt "<task>" | --prompt-file <file>  --out <file>  [--draft | --model <id>] [--aspect 16:9] [--res 2K]
  [--transparent] [--dry-run]
```

- **Presets:** `art` = style blocks + style images + object block + design. `blueprint` = the Blueprints
  override + object block + design only. `texture` = the Texture References override + the `Palette` row +
  object block + design.
- `--refs` and `--block` replace OBJECT.md's lists; `--design` adds to them. Without `--object`, `--style` is
  required and only the flags are used (step 1 and the first concepts).
- The prompt says what each image is ("Images 1–4: STYLE references only … Image 5: THE DESIGN"), so the
  model doesn't take a style image's plane for the design.
- References are scaled to 1536 px on the long edge before sending. Up to 14 images per request.
- **Models:** default `google/gemini-nano-banana-3`, at 2K, or 1K with `--draft` (about $0.05 a 1K image in
  Dec 2026). The cheaper-looking `google/gemini-3.1-flash-image` (Nano Banana 2) cost more at 1K in tests and
  drifted from the style (glossy plastic, wrong plane type): don't use it to judge a style.
  `google/gemini-3-pro-image` is the alternative full model. Check a model's aspect ratios and
  resolutions with `curl -s https://openrouter.ai/api/v1/images/models | jq '.data[] | select(.id=="<id>")'`.
- **Output:** the image (its extension follows what the model returned) and `<out>.json` with the model, the
  full prompt, the images sent, size, cost and time.
- `--dry-run` prints the images and the full prompt and sends nothing: check it before a 4K request.
- Needs `OPENROUTER_API_KEY`. `OPENROUTER_BASE_URL` points it elsewhere (the self-test uses a mock server).
