---
name: glb-author
description: Use when making, rigging, animating, editing, fixing or inspecting a 3D model, .glb or .gltf asset for three.js or a web game (props, vehicles, animals, characters, buildings, trees), including models built in headless Blender (bpy scripts, baked textures, LODs), smooth curved bodies built with Forma (lofts, booleans, bevels), multi-mesh hierarchies, pivots, attachment sockets/empties, textures, bones/skins and animation clips, or when a GLB loads wrong (renders black or inside-out, nodes renamed, clips not playing, sockets missing, model floating or facing backwards, or which axis is up/forward in an engine).
---

# glb-author

Treat the GLB as **compiled output**. The source is a build script. There are two ways to build:

- **Blender (default):** `<name>.blend.py`, run in headless Blender with `blender/lib.py`. Bevelled edges, procedural wood/paint/foliage, crease shadow and worn edges baked into one texture. Use it for anything that should look finished: props, buildings, trees, set dressing.
- **The kit (second way):** `<name>.model.mjs`, three.js shapes or Forma solids + glTF-Transform. Flat colours or vertex-colour liveries, no baking. Use it when the game's style is flat-coloured low-poly, for smooth Forma bodies with a painted livery (aircraft, cars), for a rig that is mostly pivots and clips, or when Blender isn't installed.

A model built from plain kit shapes with flat colours, no rounded edges and no baked shading looks flat next to painted reference art. If the reference has worn edges, wood grain or soft shadows in the creases, build it in Blender.

Both ways produce ordinary GLBs, so validate, inspect, look, optimize and the showcase work the same on either. Every build is checked twice:

- **Scripts check the facts:** names, weights, normals, size, track bindings, loop seams, ground contact.
- **You check the look in rendered PNGs:** silhouette, proportions, whether the motion reads.

Writing code that runs is easy. What goes wrong is spatial: floating or misaligned parts, wrong axes, pivots in the wrong place. Plus glTF defects that load with no error. So validate before you look, and look before you call it done.

**Related:** to load the model into a game, see `references/game-code.md`. For Rapier physics and Kenney kits, use the `web-3d-game` skill.

## Setup (once per machine)

`SKILL` below means the directory containing this file.

```bash
cd "$SKILL" && [ -d node_modules ] || npm install
```

For Blender builds, Blender 5 (`blender` on PATH, or the flatpak `org.blender.Blender`). Check with `flatpak run org.blender.Blender --version`. `blender/run.sh` picks whichever is there; `BLENDER=...` overrides it.

For collision hulls (`collide.mjs`, optional), a Python venv with CoACD:

```bash
cd "$SKILL" && [ -d .venv ] || (uv venv --python 3.12 .venv && uv pip install --python .venv/bin/python coacd trimesh)
```

Chromium comes from Playwright's cache. If look.mjs says no Chromium was found, run `npx playwright install chromium-headless-shell` in `$SKILL`.

## Conventions (every model)

- **Units:** meters.
- **Axes:** +Y up. The model's **front faces +Z**, so **+X is the model's LEFT**. This is glTF's own rule (see *Axes in engines and tools*).
- **Origin:** bottom-center. The lowest point sits at y=0, centered in x and z.
- **A game with its own frame wins.** If the game already loads models another way (an aircraft facing −Z with its origin at the centre of gravity, wheels at y=−1.27), build to the game and declare it in the spec's `frame` (section 1). validate and look then check and render against it. Don't fight a working game contract.
- **Names:** `A-Z a-z 0-9 _ -` only, and unique. three.js strips `. : / [ ]` and spaces, so `Arm.L` becomes `ArmL` and lookups and clips break. Use `Arm_L`, `wheel_FL`, `Socket_Hitch`.
- **Pivots:** every part that moves is (or hangs from) a node whose **origin is the joint**: hinge, axle, hip, neck. Animation rotates that node. `anchor` = **the side of the shape that touches the joint**: a leg hanging from a hip is `'top'`, a tail sticking out the back is `'front'`, a lid hinged at its back edge is `'back'`.
- **Vehicles are built in parts (destructible):** every piece that could break off (wing, strut, tail, gear leg, wheel, prop, door) is **its own mesh** under a `part_<name>` node whose **origin is that part's CG** (its volume centroid). The game keeps each part's rest position, so a part can detach and tumble about its own centre. Moving pieces hang from a `hinge_<name>` pivot empty on the joint line inside their part (pivot = joint, part = CG: never animate a part node). Things carried by a part go with it (struts with their wing, prop with the engine). Never join, decimate or bake across a part boundary. In Blender: `lib.parts(root, {name: [meshes]})` and `lib.hinge(...)`.
- **Sockets:** empty nodes named `Socket_<Thing>`, made with `m.socket()`. Game code finds them with `getObjectByName`.
- **Rigging:** rigid parts → node rig, no skin (wheels, doors, arms, most low-poly animals). Skin only when one continuous surface must bend.
- **Blender builds:** one baked texture (`<name>_col.png`, embedded as JPEG) and one material per model; glowing parts keep their own emissive material. The bullets on colours, UVs and shading below are about the kit.
- **Colors (kit):** one flat colour per part → `color` on the part. A part with a livery (stripes, painted tips, windows) → **vertex colours**: `m.paint` (cut by regions) or `m.combine` (pieces you already have), so the part is one mesh, one shared white material, one draw call. Texture only when asked for, or when a pattern is needed (planks, straw, a face).
- **UVs:** every mesh has UVs (`TEXCOORD_0`), even untextured ones, so a texture can be added later. Kit shapes come in **meters** (1 UV unit = 1 m): square texels, the same density on every part, no stretch. `uvScale` sizes a pattern. `uv: 'fit'` (each face 0..1) is only for a decal on one face. `UV_STRETCH` and `--sheet uv` catch distortion.
- **Shading:** `model(name)` is faceted low-poly. Use `model(name, { flat: false })` for smooth round things (snakes, fruit, skinned tubes). Forma shapes keep their own smooth normals per part.

### Axes in engines and tools

| Tool | Handedness | Up | Model front | Notes |
|---|---|---|---|---|
| **glTF 2.0** | right | +Y | **+Z** | The spec says the front of an asset faces +Z. Units are meters. |
| **three.js** | right | +Y | +Z (as loaded) | Loads glTF unchanged. Cameras look down **−Z**. `Object3D.lookAt` points a mesh's +Z at the target. Many games therefore fly or drive along −Z: that's a game choice, so declare it in `frame`. |
| **Babylon.js** | left (default) | +Y | +Z | The glTF loader adds a `__root__` node that converts handedness. |
| **Godot 4** | right | +Y | +Z for imported models | `Vector3.FORWARD` is −Z (cameras, `look_at`). Godot 4.3+ adds `Vector3.MODEL_FRONT` = +Z for assets. |
| **Unity** | left | +Y | +Z | glTF importers convert handedness. |
| **Unreal** | left | **+Z** | **+X** | Units are centimeters. The importer converts. |
| **Blender** | right | **+Z** | **−Y** (Front view looks along +Y) | The glTF exporter's "+Y Up" option converts. |
| **Forma** | right | **+Z** | (no rule) | Its GLB export maps Forma (x, y, z) → glTF (x, z, −y). Use `fp()` (Forma section). |
| **Flight dynamics** (body axes) | right | **−Z** (z down) | +X | x forward, y right, z down. Convert in code, never in the asset. |

Rule: **assets follow glTF (+Y up, front +Z)** unless a game contract already says otherwise. Any rotation between the asset and the game lives in one place in game code, not baked differently into each model.

## Workflow

Copy this checklist and track it:

```
- [ ] 0 GATHER the reference kit on disk and Read at full size: description, three-view, sections, numbers, style 3/4 (+ detail close-ups);
               missing pieces -> stop and give the user the image-model prompts (references/reference-art.md, Stage 0);
               nothing yet -> references/art-pipeline.md: STYLE.md, questions, hero, OBJECT.md, sheets via scripts/imagegen.mjs
- [ ] 1 SPEC   decide the detail level (close-up / everyday / far) and whether it needs levels; crop each view, list its shape traits;
               inventory every detail the reference shows (spec "details"); write <name>.spec.json (numbers + visual checks) BEFORE any code
- [ ] 2 BUILD  Blender: <name>.blend.py from a template; bash $SKILL/blender/run.sh /abs/<name>.blend.py   (kit: <name>.model.mjs; node <name>.model.mjs)
               the build checks the master's topology ([master] lines) and stops on errors
- [ ] 3 CHECK  node $SKILL/scripts/validate.mjs <name>.glb (and <name>_master.glb)   -> fix until PASS
- [ ] 3b LODS  node $SKILL/scripts/lods.mjs <name>.glb   -> each level against lod0 on screen; Read look/<name>-lods.png; put the suggested distances in the spec
- [ ] 4 LOOK   three-view: refsheet.py overlay on the side and top views; look.mjs <name>.glb --ref <reference image> (+ --sheet diag, + --sheet uv if textured, + --sheet anim per clip); Blender: also look/<name>-blender.png; Read every PNG
- [ ] 5 JUDGE  answer each spec check Yes/No/Unclear citing a tile; fix Nos at node level; repeat 2-5
- [ ] 5b DETAILS  per "details" entry: overlay --crop on each view, look --focus close-up (+ diag), its function check (--eye for a cockpit),
               then the same on the game model; error table in cm against the drawing (references/details.md)
- [ ] 6 Z-FIGHT  validate has no [Z_FIGHT]; then look --zoom <part> --tile 700 at every seam where two colours meet (paint lines, caps, tips, decals) and Read it
- [ ] 7 OPTIMIZE  node $SKILL/scripts/optimize.mjs <name>.glb <name>.opt.glb --join [--meshopt] [--simplify 0.4 for an LOD]; validate the output
- [ ] 8 HAND OFF  publish the showcase viewer, list kept WARNs with reasons, give the game-code snippet
```

**Pass order:**
0. **Gather:** the reference kit (step 0). No modelling without it.
1. **Blockout:** parts, names, pivots, sockets and size.
2. **Form and color:** outlines traced and overlaid on the three-view.
3. **Details:** every inventory item traced from the drawings, built with the recipes, checked one by one (`references/details.md`).
4. **Clips.**

For a small asset (under ~20 parts), build passes 1, 2 and 4 at once, then judge them in that order; its details may be a short list. For bigger ones, get the blockout's geo sheet right before adding form, and the form's overlays right before details: a detail traced onto a wrong body moves when the body is fixed.

**Loop caps:**
- `validate` failures: loop freely, up to 5 builds per pass. The messages say exactly what to fix.
- Visual fixes (a "No" in step 5): at most **3 per pass and 6 in total**. At the cap, stop and show the user the current sheets with the open Nos. Don't keep polishing.

**Edits stay local.** Change the named part and rebuild; never regenerate the whole script. `look.mjs` keeps the previous render as `*-prev.png`, one version back. To keep a baseline across several rebuilds, render it once with `--out before.png`. Read both before you claim a fix worked.

## 1. Spec (`<name>.spec.json`, next to the GLB)

**Decide the level of detail first.** It sets the budget, and a budget that is too small is what makes a model look flat: a 300-triangle crate cannot have bevelled planks.

| Detail | Seen | Triangles (typical prop) | Texture |
|---|---|---|---|
| **close-up** | the player stops next to it or it fills the screen (hero prop, the player's vehicle) | 5k–30k | 2048 px |
| **everyday** | in the scene at a few to tens of metres (crates, fences, carts, lamps, trees) | 1k–8k | 1024 px |
| **far** | only beyond ~50 m, or as the far LOD of a near model | 100–1k | the near model's texture |

Write it in the spec as `"detail"` and derive `budget` from it; with levels, `budget.tris` is lod0's.

**Levels of detail are a normal step, not an optimization for later.** Anything placed many times or seen across a big map gets them: build one **master** at full detail, check its topology, then derive `lod0`…`lod3` from it in one GLB (see *Master and levels of detail*). Add the switch distances to the spec once `lods.mjs` has suggested them:

```json
"lods": { "distances": [12, 40, 120, 400], "screen": 1080, "fov": 60, "maxError": 0.1 }
```

**Look at existing models first.** Before writing numbers, find two or three low-poly examples of the thing you're building:

| Source | What's there |
|---|---|
| [Poly Pizza](https://poly.pizza/) | Thousands of low-poly models, searchable, GLB downloads. License is per model (CC0 or CC-BY): check the model page and credit the author for CC-BY. |
| [Kenney 3D assets](https://kenney.nl/assets/category:3D) | Themed kits (vehicles, furniture, nature, characters…). All CC0. Download includes GLB. |

Keep the reference image (concept art, a contact sheet, a screenshot of the game) as a file: step 4 renders the model beside it with `--ref`.

**Gather first (step 0).** When there is no art yet, `references/art-pipeline.md` makes it with the user: a game `STYLE.md`, questions about the object, a hero image they pick, `ref/OBJECT.md`, then each sheet through OpenRouter with `scripts/imagegen.mjs`. `references/reference-art.md` *Stage 0* lists the kit: a text description of the design and its style, a lined-up three-view, two or three cross-sections, the key numbers, a painted 3/4 view, and close-ups of the details that matter. When a piece is missing, stop and give the user the prompt for it.

**Shape from a three-view, not from a painting.** When the shape matters (vehicles, characters, buildings), get an orthographic three-view of the design: top, side and front at one scale, cross-sections, and the key numbers. `references/reference-art.md` has the image-model prompt that produced one, the checks to run on it, and how to trace it into the build. Before writing code, crop each view, Read it at full size, and list its shape traits (profile lines, steps, cross-section shape, fillets) as spec checks. A painted 3/4 view only fixes the style; matched by eye, it gives a generic shape that passes every check.

Use them to:
- **Borrow proportions and part breakdown.** How many pieces, which parts are separate, what the silhouette emphasizes. Feed this into `size`, `nodes` and `checks`.
- **Match a style.** If the game already uses a Kenney kit, match its scale, palette and level of detail.
- **Skip building.** If a model already fits, download it and go to *Repairing a GLB you didn't build* to add names, pivots, sockets or clips. Tell the user its source and license.

```json
{
  "title": "Hay wagon",
  "description": "Four-wheel farm wagon: wheels spin on axle pivots, hitch socket at the tongue tip, load socket on the bed.",
  "size": [1.3, 1.0, 2.4],
  "tolerance": 0.1,
  "grounded": true,
  "nodes": ["bed", "wheel_FL", "wheel_FR", "wheel_BL", "wheel_BR"],
  "sockets": ["Socket_Hitch"],
  "contacts": ["tire_FL", "tire_FR", "tire_BL", "tire_BR"],
  "clips": { "Roll": { "duration": 1, "loop": true, "moves": ["wheel_FL"] } },
  "detail": "everyday",
  "budget": { "tris": 6000, "materials": 8, "textureSize": 1024, "kb": 600 },
  "frame": { "front": "+z", "ground": 0, "origin": "bottom-center" },
  "checks": [
    "FRONT tile: the hitch tongue points toward the camera",
    "LEFT tile: four wheels touch the grid line, none float",
    "3/4 tile: the bed has side boards on both sides and a tailboard at the back",
    "anim Roll: the red rim mark is at a different angle in every frame"
  ]
}
```

- Work out `size` from the numbers you plan to build with (wheel radius, body height, …), not by guessing.
- `size` is the x, y, z extent in meters.
- `frame` is optional (defaults shown). For a game with its own convention set `front` (`+z` `-z` `+x` `-x`), `ground` (the y the model stands on) and `origin: "any"` (no bottom-center warning). validate measures grounding and `contacts` from `ground`. look turns the model so its front faces the FRONT tile and draws the grid at `ground`. Tile labels then mean the model's own front, left and so on. `--front -z` overrides it for one render.
- `contacts` lists parts that must touch the ground (y=0, or `frame.ground`): wheels, feet, legs. The model-wide ground check passes if *anything* touches, so a wheel can float 5 mm unnoticed without this.
- `tolerance` is a **fraction** of each axis (0.1 = ±10%). It can be one number or `[x, y, z]`, and is never tighter than 1 cm.
- `details` is the inventory of small features (windows, doors, lights, hinges, tabs), each with the drawing regions it is checked against, where to look, and an optional function check. Format and fields in `references/details.md`; validate fails a malformed entry (`DETAIL_SPEC`) and warns `NO_DETAILS` on a close-up model without one.
- `checks` are yes/no questions written **before** you render. Name the tile each one is judged from, and make each one observable.
- Side tiles are mirror images of each other. The tile label says where the front is (`front is <-`), so phrase checks with "front end" and "back end", not screen left or right.
- Undersides need `--view bottom`.
- `validate.mjs` reads `<name>.spec.json` automatically, or `--spec <file>` when the names differ (e.g. repairing `broken.glb` into `fixed.glb`). It fails on size, missing nodes, sockets or clips, clip duration, `moves`, and budgets. `WARN [NO_SPEC]` means nothing was checked against intent.

## 2. Build in Blender (default)

Start from a template in `$SKILL/templates/`:
- `crate.blend.py`: a static prop as a master and its levels. Bevelled boards with grain along each one, a batten frame, nails, a socket; lod0–lod2 decimated from the master with a baked normal map, lod3 crossed cards.
- `signpost.blend.py`: pivots as empties, one clip that moves two nodes, glowing glass that is not baked, a light socket.

Copy it next to the game's models and set `OUT` (absolute path). Put dimensions in named constants at the top and derive every position from them. Then:

```bash
bash $SKILL/blender/run.sh /abs/path/crate.blend.py [/abs/path/barrel.blend.py ...]
```

run.sh puts `$SKILL/blender` on `sys.path` (scripts just `import lib`), builds each script, prints the `[lib]` and `[master]` lines and any traceback, and renders every GLB the script wrote with `preview.py` to `<glb dir>/look/<name>-blender.png` (lod0 of a model with levels; `--preview … --level=k` for another). Env: `PREVIEW=0` skips the render, `REF=/abs/ref.png` adds the reference tile, `GOLDEN=1` uses a golden-hour light. Exit status 1 on a traceback, a master topology error or a clip whose frame 0 is not the rest pose.

Blender's frame while building: **Z up, front faces −Y, +X is the model's left**, origin bottom-centre. The exporter turns this into glTF +Y up, front +Z.

| Call (`lib.`) | Does |
|---|---|
| `reset(seed)` | empty scene, Cycles on the GPU if there is one; returns the scene |
| `board(name, (x,y,z), loc, rot, mat, bevel)` `bar(name, a, b, w, d, mat)` `cyl(name, r, h, loc, rot, mat, sides, bevel)` | bevelled pieces; each stores its own wood-grain direction and a random tone |
| `lathe(name, [(r,z),…], loc, mat, segs)` `tube(name, [(x,y,z,r),…], mat)` `staves(...)` `hoop(...)` | turned shapes, tapered branches/trunks, barrel walls and bands |
| `mesh_obj(name, bm, mat)` + `tag(ob, order)` | your own bmesh; `tag` adds grain/tone so the materials work on it |
| `wood(name, dark, mid, light)` `paint(name, base, var)` `foliage(name, dark, mid, light)` `emissive(name, color, strength)` | procedural materials; all but emissive add crease shadow (AO) and worn edges (Bevel node) |
| `join(objs, name)` | one mesh, sharp edges from 32° |
| `socket(name, parent, loc)` | empty `Socket_<Thing>` |
| `parts(root, {name: [meshes]})` `hinge(name, part, loc, *meshes)` `centroid(obs)` `empty(name, loc, parent)` `adopt(child, parent)` | destructible parts: one `part_<name>` empty per group at its meshes' volume centroid, meshes adopted in place; `hinge_<name>` pivots at joints inside a part. Returns `{name: node}` |
| `shared_clip(name, objs)` | one action, one glTF clip, that moves several objects. Call it with them at rest, then key them |
| `bake_export(objs, out, tex, extra=[empties], keep=[unbaked meshes], anim, open_ok=[])` | check the master's topology (`check_master`), smart-UV all `objs` into one atlas, bake the base colour, swap to one textured material, export |
| `lods(master, out, name, tris=(…), cards=3, material, sockets=[…], keep=[…])` | the levels from a baked master, in one GLB (next section) |
| `check_master(objs, open_ok=[])` | the topology checks on their own (bake_export runs them) |
| `far_copy(ob, name, ratio)` + `export([far], path)` | a single decimated copy with the same UVs, clamped to the ground (a quick far model without the level pipeline) |
| `frame_at` `rrect` `prism` `ring_prism` `boolean(ob, cutters, name, op)` `plane_fit` `flat_pane` | details cut into a finished skin: recessed windows, frames, flat panes of glass on a curve, grooves, slots (`references/details.md`) |

Hierarchy for moving parts: build the meshes in place (world coordinates), make an empty at each joint, parent the mesh to it keeping its world placement (`lib.adopt`), animate the empty. See `signpost.blend.py`.

**Vehicles: build one part at a time.** One function per part (`build_wing()`, `build_gear()`…) that returns its meshes in world coordinates. Build it, render it, compare it with its drawing crops, then go to the next part. Blender results are much better this way than from one script that makes the whole vehicle at once: a mistake stays in one part, and each check is small. At the end, group them (`P = lib.parts(root, {'wing': wing, 'gear': gear, ...})`), add the hinges (`lib.hinge('aileronL', P['wing'], joint, aileron_mesh)`), then the sockets and clips. `bake_export` bakes them into one atlas and keeps the meshes separate. `lods()` takes one master mesh, so it is for single-mesh props; for a vehicle, make a far level by decimating each part's meshes on their own (a Decimate modifier per mesh) under the same part and hinge nodes.

### Master and levels of detail

One **master** is the source of everything: build it at the highest detail you would ever show (more bevel segments, real nail heads, planks with gaps), check it, bake it. It is not shipped. The game gets levels derived from it, so every level matches it and the detail you can't afford in triangles survives as shading.

```python
lib.bake_export(ob, MASTER, tex=2048, extra=[top])            # checks the master's topology, bakes its texture
lib.lods(ob, OUT, 'crate', tris=(3000, 1500, 700), cards=3, material='wood', sockets=[top])
```

**The master's checks** (`[master]` lines; errors stop the build):

| Error | Why it matters |
|---|---|
| loose vertices or edges, degenerate faces, zero-length edges | the bake, the decimate and normals break on them |
| open edges (holes) | you see through the model from behind; decimating widens them. A mesh meant to be open (a leaf card, a flag): `open_ok=[ob]` |
| edges shared by 3+ faces, flipped neighbours | normals and the normal-map bake come out wrong |
| faces crossing within one piece | a self-intersecting piece (an over-sized bevel, a lathe folding through its axis). Separate pieces may pass through each other (a board into the core): that is fine |

Warnings (n-gons, few quads, poles with 6+ edges, sliver faces) are worth a look and often fine on hard-surface props.

**The levels** `lods()` writes into one GLB: a root named `name` with empties `lod0`…`lodN`, the shape Lion-Hawk reads ([A-12]: at most `lod3`, `lod0` = most detail) and easy to split for another engine.
- `lod0`…: the master decimated to each count in `tris`, all sharing the master's baked texture (as JPEG) and one normal map baked from the master onto lod0 (tangents exported).
- the last level (`cards=3`): three vertical cards crossed at 60°, each an unlit cutout render of the master seen square-on, packed in one square image (`alphaMode: MASK`, double-sided). Good for trees, bushes and posts; a boxy prop looks thin from 45° on them (lods.mjs says so with `LOD_NEVER_MATCHES`), so end it with `cards=0` and a low mesh level instead.
- `material` is the game's material registry id (Lion-Hawk); the cards get `<material>_card`. Register both, or map them with the bake's `rename.materials`. Lion-Hawk draws textured, normal-mapped and cutout levels from [A-19] (after 0.17.0); 0.17.0 drops their textures.
- Static props only: sockets go under lod0, clips are not carried.

**Then check the levels on screen:** `node $SKILL/scripts/lods.mjs <name>.glb`. It renders each level against lod0 from 8 directions at the size it really has on a 1080 px screen (`--screen`, `--fov`) and counts the pixels that differ. With no distances it suggests them (where each level ends, the last one the cull at 4 px); with `--distances` or the spec's `lods.distances` it fails a level that switches in too early. Read `look/<name>-lods.png`: lod0 | lodk | red difference, at real pixel size, enlarged. A level that only passes very far away has too few triangles (raise its `tris`), or the decimate moved its texture (red inside the faces, not just at the outline).

### Blender problems already solved

| Problem | What to do |
|---|---|
| The flatpak cannot see `/tmp` and does not start in your working directory | Absolute paths under `$HOME` for scripts and outputs. run.sh makes paths absolute and refuses `/tmp` |
| One clip must move several objects | Blender 5 slotted actions: `lib.shared_clip(name, objs)` assigns one action to all of them (one slot each), and `export(anim=True)` exports per action (`export_animation_mode='ACTIONS'`). One action per object gives one clip per object |
| The model jumps when a clip starts or stops | The glTF node keeps the pose of the frame Blender is on at export. Every animated node must be at its rest pose (offset 0) on frame 0. export checks this and stops with the node name. Use a sine that is 0 at frame 0, then `sc.frame_set(0)` |
| A level sinks below the ground (`BELOW_GROUND`) | Decimating moves vertices. `lods`/`far_copy` clamp them to z = 0; do the same (`lib.ground(ob)`) after any decimate or tilted piece |
| A lathe with a profile point at radius 0 leaves a loose edge on the axis | `lib.lathe` removes it (and the zero-area faces) |
| Validate fails `IMAGE_FEATURES_UNSUPPORTED` or `GENERATED_TANGENT_SPACE` | WebP from Blender carries a colour profile the validator rejects: export JPEG/PNG (`AUTO`). A normal map needs `export_tangents=True`. `lods()` does both |
| Glass or a lamp fails `NO_UV` | Unbaked meshes get no UVs from the bake. Pass them as `keep=[…]`: they keep their own material and still get a smart-UV unwrap |
| Glowing material looks washed out in the Blender preview | preview.py uses AgX and no bloom. Judge glow in look.mjs or the game, not there |
| Wood grain runs across a board | Grain follows each piece's longest side. For a custom bmesh, `tag(ob, order)` with the long axis first |

## 2b. Build with the kit (second way)

Start from a template in `$SKILL/templates/`:
- `prop.model.mjs`: rigid parts, wheels on pivots, sockets, generated texture, clip.
- `critter.model.mjs`: node-rigged animal with Walk and Idle.
- `skinned.model.mjs`: one bending skinned mesh, rigid parts on bones, clip.
- `forma.model.mjs`: vehicle with a smooth Forma body (lofted fuselage, bevelled wing and tail), control surfaces hinged in place, wheels, prop, sockets, clips. Start here for anything curved (aircraft, cars, boats, rounded furniture).

Copy it next to the game's models. Change the import to the absolute path of `$SKILL/scripts/kit.mjs`. Put dimensions in named constants at the top, and derive every position from them.

| Call | Does |
|---|---|
| `const m = model('name')` | new model; root node `name` |
| `m.box(w,h,d)` `m.cyl(rTop,rBot,h,sides)` `m.cone(r,h,sides)` `m.sphere(r)` `m.torus(r,tube)` `m.lathe([[r,y],...])` `m.extrude([[x,y],...], depth)` `m.wedge(w,h,d)` | shapes (three.js geometry) |
| `const s = await m.forma(script)` + `fp(x,y,z)` | smooth solids from a Forma-Pipe script: `{ partName: shape }` in the kit frame, built where the script put them. `fp` writes a kit point for the script. See *Smooth shapes with Forma* |
| `m.part(name, shape, {parent, at\|world, rot, anchor, geoRot, color, map, flat, ...})` | mesh node. `at` = parent-local, `world` = world position, `rot` = node degrees, `anchor` = side of the shape on the node origin (`center` `bottom` `top` `front`=+Z `back`=−Z `left`=−X `right`=+X `none`=leave the shape where it is relative to the node, `world`=the shape is in model coordinates: keep it exactly there and only move the node, which is how a hinge is put on a part built in place), `geoRot` = rotate the shape only (e.g. `[0,0,90]` lays a cylinder along X), `flat` = per-part shading override |
| `m.beam(name, worldA, worldB, {size, round, parent, color})` | bar from point A to point B (rails, struts, braces, axles); pivots at A |
| `m.group(name, {parent, at\|world, rot})` | empty pivot node |
| `m.socket(name, {parent, at\|world})` | empty attachment node (`userData.socket = true`) |
| `m.bone(name, {parent, at\|world})` | joint for `m.skinned` |
| `m.skinned(name, [{geo, world, anchor}], {bones, weights:'smooth'\|'rigid'\|fn, blend, color})` | one skinned mesh. Pieces are in **world** rest pose and are re-centered by `anchor` like parts (`anchor:'none'` keeps coordinates you already built). Add segments where it bends; a tapered tube is `m.lathe(...)` turned along Z with `geoRot:[90,0,0]` |
| `m.texture(name, {width, height, pixel:(u,v)=>[r,g,b]})` / `{file}` | PNG texture → use as `map` |
| `m.clip(name, {duration, loop}, {node: {rot\|pos\|scale: keys}})` | keys `[[t,[x,y,z]],...]` are **offsets from rest**: rot = degrees, pos = meters added, scale = multiplier |
| `m.wave([x,y,z], {phase, cycles, abs, keys})` | looping sine keys. `cycles: 6` = six wags in one clip; `abs: true` = a dip every half cycle (body bob in a walk). Down a chain (head→tail), `phase: -0.1*i` makes the wave travel toward the tail |
| `m.worldOf(name)` | world position, for debugging placement |
| `await m.csg(a, 'subtract'\|'intersect'\|'union', b, {smooth})` | robust boolean (Manifold) of two closed shapes (kit or Forma), in place; `smooth` = crease angle for the result's normals (0 = faceted) |
| `await m.split(shape, region)` | `{ inside, outside }`: the shape cut in two by a region solid |
| `await m.paint(shape, [{region, color}], {base, smooth})` | **livery**: one mesh with vertex colours, cut by each region in order (earlier wins); paint lines are real edges, normals computed once over the whole part |
| `m.combine([{geo, color}], {smooth})` | pieces you already have (adjoining lofts: skin + tip + winglet) → one vertex-coloured mesh |
| `await m.write(path)` | dedup, prune (keeps sockets), write .glb, print a summary |

The kit throws on bad names, duplicates, unknown parents, loop clips whose first and last keys differ, and keys out of range. It splits rotations over 90° into extra keys so slerp can't take a shortcut. Full options and raw glTF-Transform escape hatches: `references/kit-api.md`.

### Smooth shapes with Forma

Kit primitives make faceted, blocky shapes. For anything that should read as curved (a fuselage, cowling, hull, car body, wheel spat, rounded wing), write those solids in [Forma](https://github.com/wrong-nebula/forma) and let the kit do everything else. Forma (`forma-3d`, a pinned WASM dependency of the skill) does lofts, booleans, bevels, subdivision, sweeps and revolves, and every result is checked watertight. The kit does what Forma can't: pivots, sockets, clips, materials, meter UVs and validation.

```js
import { model, fp } from '/abs/path/glb-author/scripts/kit.mjs';
const s = await m.forma(`
body = loft([...], segs=48) | rot(90,0,0) | smooth(angle=40)
wing = box(7, 1.2, 0.15, at=${fp(0, 1.57, 0)}) | bevel(all, 0.05, segs=2) | smooth(angle=40)
elevator = box(2.2, 0.3, 0.05, at=${fp(0, 1.05, -2.7)}) | bevel(all, 0.02, segs=2)
_cutter = box(...)                       // _names stay inside Forma
`);
m.part('wing', s.wing, { anchor: 'world', color: '#f2f0ea' });               // stays where it was built
m.group('elevator_hinge', { at: [0, 1.05, -2.55] });                        // pivot ON the hinge line
m.part('elevator', s.elevator, { parent: 'elevator_hinge', anchor: 'world' }); // swings about the hinge
```

- **Language:** run `npx forma-3d spec` in `$SKILL` for the ~500-token reference, and `--topic curves|deform|uv|scene` for more. Prims: `box cyl cone sphere torus pipe revolve extrude2d loft sweep tube`. Ops: `add cut intersect bevel shell subsurf smooth move rot scale`.
- **Frames:** Forma is Z-up. Write every kit-frame point as `${fp(x, y, z)}`. A Forma `box(sx, sy, sz)` is (kit x, kit **z** depth, kit **y** height). A loft runs along Forma z: `| rot(90,0,0)` lays it along the kit's z with profile (kit x, kit y) and station = kit z.
- **Lofts:** generate the profiles in JS (a superellipse section function: see the template). Every station needs the same point count. **Always pass `segs=48`**: the default resamples profiles to 24 points and the body goes coarse.
- **Paint and glass: `m.paint`, don't overlay.** Export the solid and its regions (boxes, or side-view `extrude2d` prisms swept across x) as named Forma parts, then `await m.paint(s.hull, [{ region: s.windows, color: '#1b2230' }, { region: s.belly, color: '#c8281e' }], { base: '#f4c20d' })`. Manifold cuts the solid into pieces that tile the surface exactly: flush, a real edge on every paint line, nothing drawn twice, nothing coplanar, one mesh with vertex colours. (The same partition can be done inside Forma with `cut`/`intersect`, but that gives one mesh per colour and Forma's booleans are the fragile part; see below.) An inflated overlay copy (grown 1–3 cm and intersected) draws the hidden body under it, stands proud with a lip, and **z-fights** wherever a face coincides, typically the loft's flat end caps. Use an overlay only for parts meant to stand proud or to move (a door panel that opens, a raised strip). When you do, push the overlay's first and last loft stations out by the same amount you grew it.
- **Keep prism vertices off loft stations.** A region whose outline has a vertex at exactly a station's z (a paint line sampled at the stations) gives coincident vertices. `intersect` may pass while `cut` fails strict. Sample the line between stations, or offset it by a few cm.
- **Booleans: do them with Manifold.** Forma's `cut` and `intersect` on thin solids (an 8 mm trailing edge), on mirrored lofts, on thin shells, or with cutters whose vertices land on loft stations often fail strict with `non-manifold result`. Manifold (`m.csg`, `m.split`, `m.paint`) handled every one of those cases in tests, in milliseconds. So export plain solids from Forma and combine them in the kit. Forma booleans are still fine for a big solid against a simple prism. Colour splits along the span (a red wing tip) are simplest as **adjoining lofts** (stations 0..split and split..tip) joined with `m.combine`.
- **Mirrored parts:** generate the right side from the same JS function with x negated and stations re-sorted ascending. Don't use Forma `mirror`.
- **Interior cameras:** a region that spans the body (a glass band across the cabin) makes solid pieces whose cut faces sit inside the cabin. If the game puts a camera inside the model, keep regions on the outer wall (two side prisms, |x| > the cabin half-width less ~0.2 m), or drop their inward-facing triangles in a post-step.
- **Look early:** Forma errors throw `[kit] forma: line N: …` with the script line. Only named parts come back. A typo in `s.name` throws with the list of names.

## 3–4. Check and look

```bash
node $SKILL/scripts/validate.mjs wagon.glb          # PASS / FAIL [CODE] lines, exit 1 on FAIL
node $SKILL/scripts/inspect.mjs wagon.glb [--attrs] # tree with world positions/sizes, materials, skins, clips; --attrs dumps vertex data
node $SKILL/scripts/look.mjs wagon.glb              # geo sheet: FRONT, LEFT, 3/4, BACK, RIGHT, TOP
node $SKILL/scripts/look.mjs wagon.glb --ref ref.jpg # the reference image beside the geo sheet (any sheet)
node $SKILL/scripts/look.mjs crate.glb --level 2     # a model with lod0…lodN: one level (default lod0)
node $SKILL/scripts/lods.mjs crate.glb [--distances 12,40,120,400]   # levels against lod0 on screen; suggests distances
bash $SKILL/blender/run.sh --preview /abs/wagon.glb /abs/look/wagon-blender.png --ref=/abs/ref.jpg   # finished look (Cycles, soft shadow) beside the reference
node $SKILL/scripts/look.mjs wagon.glb --sheet diag # faces (red = inside showing), clay or skin weights, wireframe, labeled pivots/sockets/bones
node $SKILL/scripts/look.mjs wagon.glb --sheet uv   # labelled UV checker, 6 views: square cells = no stretch, magenta = no UVs
node $SKILL/scripts/look.mjs wagon.glb --sheet anim --clip Roll [--view front] [--frames 8]
node $SKILL/scripts/look.mjs wagon.glb --zoom wheel_FL        # a part isolated and framed; an empty/socket: framed in context, marked magenta
node $SKILL/scripts/look.mjs wagon.glb --view bottom,front     # geo sheet with just these views (front back left right top bottom 34 34back)
node $SKILL/scripts/look.mjs wagon.glb --clip Walk --t 0.4    # any sheet, posed mid-clip
node $SKILL/scripts/look.mjs plane.glb --zoom part_hull --tile 700   # bigger tiles (default 400 px) for big models and seam checks
node $SKILL/scripts/look.mjs plane.glb --focus 0,0.7,-2.7,1.2 --view 34,front,top   # one detail in context: nothing hidden; a point (GLB metres, r) or a node
node $SKILL/scripts/look.mjs plane.glb --eye Socket_Cockpit [--fov 75] [--pitch 5]  # the view from a socket toward the front, horizon and 10/20 deg-down lines
```

PNGs go to `<glb dir>/look/`. **Read each one.** Each sheet is about 1.2k image tokens.

**Overlay a three-view.** With an orthographic reference, overlay the side and top renders on it at the drawing's scale (`scripts/refsheet.py overlay`, see `references/reference-art.md`) and list every place the outlines part. For a detail, add `--crop x,y,w,h --zoom 5`: a whole-model overlay hides a 10 px error on a window. `--ref` side by side shrinks both until shape errors don't show.

**Compare with the reference on the first render.** look.mjs uses neutral studio light: a model can pass every check and still look flat next to the art. Render with `--ref` and answer one question before any other: *does this look like it belongs in the reference?* Compare edge rounding, surface texture, shading in creases, and amount of detail. If not, the fix is usually the build method (Blender) or the detail level, not a tweak. Crop the reference to the matching object when it is a sheet of many.

How to read the sheets:
- The grid is at y=0 (or the spec's `frame.ground`), so anything above it floats and anything below it sinks. The cell size is in the footer. With a spec `frame`, the footer says the front was turned to the FRONT tile.
- Orange is the bounding box.
- In the side tiles the label says which way the front is.

**Mesh quality** (WARNs; each one names the mesh):
- `SLIVER`: flat "cap" triangles (a corner over 177°) on a curved surface, usually left on a boolean's cut line. Their shading sparkles. Redo the boolean with `m.csg`/`m.paint`, which collapse them. Long thin triangles along sparse loft panels are fine and not counted.
- `T_JUNCTION`: a vertex inside another triangle's edge, giving hairline cracks. Usually pieces merged without sharing seam vertices.
- `SHADING_SEAM`: edges where the normals on either side split by 2–15° while the surface barely bends there, a visible line in smooth shading. Typically separate pieces shaded separately: `m.paint`/`m.combine` compute normals once over the whole part.
- `DENSE`: a mesh more than 12× the model's median triangles per m², e.g. a 1,000-triangle sphere for a 10 cm inlet. Lower its `segs`.

**Z-fighting** (`Z_FIGHT`, a FAIL): faces of two meshes with different materials in the same plane, facing the same way and overlapping. The GPU can't order them, so they flicker in game. validate reports the pair, the area and a point near it. The usual causes:
- an overlay skin's end cap on the body's cap;
- a trim part flush with what it covers (a hoof bottom flush with the leg bottom, a tip box ending in the blade's end plane);
- a decal laid exactly on a face.

The fix: make one face sit **inside** the other part (shorten the leg 2 cm into the hoof, run the tip 1 cm past the blade), partition instead of overlaying, or lift a decal by ~1 mm per 10 m of viewing distance. Back-to-back faces (two adjoining lofts meeting at a split) face opposite ways and are fine. The check works on exact planes, so finish step 6 by eye at a large tile size: near-coplanar faces a few mm apart can still shimmer at range.

Treat every WARN as a question. Keep it only if you can say why (e.g. "OFF_CENTER: the tongue sticks out the front on purpose").

## Repairing a GLB you didn't build

1. `validate.mjs broken.glb --spec <spec>`: the full list of problems, in one pass.
2. `node $SKILL/scripts/fix.mjs broken.glb fixed.glb [--ground]` fixes the mechanical ones and prints each change:
   - names
   - weights and unused joint slots
   - normals
   - missing UVs (box-projected: fine for tiling textures; a painted texture needs a real unwrap)
   - inside-out winding
   - metallic=1
   - a skinned mesh that isn't at the root
3. Fix what's left (missing sockets or clips, motion, holes) with glTF-Transform. See `references/gltf-rules.md`.
4. Validate with `--spec` and look, as for a new model. Report every defect and the fix you made.

## 5. Judge (checklist, not vibes)

1. Answer every spec check: **Yes / No / Unclear**, plus the tile it was judged from.
2. **Unclear is not Yes.** Re-render with `--zoom <node>` or `--view <v>` and answer again.
3. For each No, name the node and the numeric fix ("wheel_FL at y=0.30 floats 0.02: set WHEEL_R 0.32"). Then rebuild, re-run validate, re-render, and compare against `*-prev.png`.
4. Vision models miss counts, small gaps and detached parts. Count with `inspect.mjs`, not with your eyes. Use `m.worldOf()` and inspect's world sizes to confirm contact between parts.
5. Never accept in the same turn you first wrote the code. Accept only after a render you have actually Read.

## 7. Optimize for the game

`node $SKILL/scripts/optimize.mjs in.glb out.glb [--join] [--keep a,b] [--simplify 0.4] [--error 0.01] [--meshopt]`, then validate the output.
- `--join` merges sibling meshes that share a material into one draw call. Groups, pivots, sockets, animated nodes and `--keep` names are never merged, so a `part_*`/`hinge_*` contract and every clip survive. Merged meshes lose their own names, so point spec `contacts`/`nodes` at groups. With vertex-coloured liveries every part shares one material, so a part ends up close to one draw call per moving piece.
- `--simplify 0.4` makes a simplified copy with meshoptimizer: 40% of the vertices, stopping at 1% of each mesh's radius of error (the kit's way to a lower level; Blender builds use `lib.lods`). Put the levels under `lod0`…`lodN` groups and judge them with lods.mjs.
- `--meshopt` applies EXT_meshopt_compression, about 2–3× smaller, lossless on animation so loops stay closed. The game's loader then needs `loader.setMeshoptDecoder(MeshoptDecoder)` from `three/addons/libs/meshopt_decoder.module.js`. validate, look and the showcase already decode it.

### Collision hulls for physics (optional)

`node $SKILL/scripts/collide.mjs model.glb [--parts a,b | --prefix part_] [--threshold 0.05] [--max-hulls 8] [--preview hulls.glb]`
- Splits each part, its whole subtree in the model frame, into a few convex hulls with CoACD. A concave part (a boat hull with a step, a U bracket, a wing with a winglet) then collides as its shape, not as one blob over its gaps.
- Writes `<model>.hulls.json`: `{ part: [[x,y,z, …] per hull] }`, at most 64 vertices per hull.
- Props and discs are excluded by default (`--exclude`).
- **Look at the fit:** `--preview` writes a GLB with each hull coloured. Render it with look.mjs (pass `--front` for a game frame).
- **Tuning:** lower `--threshold` gives more, tighter hulls. A big aircraft takes about 40 s, so run it offline, not in the game.
- **The game decides how hulls become colliders:** usually one compound body with several convex children per part.

## 8. Hand off: show the user

When a model passes and its checks are all Yes, give the user something they can turn around and play with, not just PNGs:

```bash
node $SKILL/scripts/showcase.mjs --out <dir>/showcase --title "Farm animals" [--group "Animals"] dog.glb pig.glb [--group "Props"] wagon.glb
```

This builds an interactive viewer (`viewer/template.html`):
- orbit the model and play each clip;
- toggle socket/pivot markers, bones, a turntable, a wireframe (every triangle edge, to judge density and edge flow), a plain grey clay surface, and a UV checker (square cells = no stretch);
- the validate verdict appears next to each model;
- the spec's `title` and `description` become each model's name and note.

Publish the printed `.html` with the Artifact tool and pass `models.js` in `files`, exactly as the script prints. The page is already designed and themed, so publish it as is. For a later version of the same models, republish the same file path so the link stays the same.

In your reply, give the link plus three short items:
- what was built: parts, sockets, clips;
- any WARNs you kept, with the reason;
- the game-code snippet from `references/game-code.md`, with this model's names filled in.

If the session has no Artifact tool, tell the user to open the `.html` locally in a browser. It loads three.js from a CDN.

## Common mistakes

| Symptom | Fix |
|---|---|
| Proportions right but the shape is generic ("just an oval") | You matched a painting by eye. Get a three-view, trace its profile lines into pixel tables, overlay renders on it (`references/reference-art.md`) |
| A detail the reference shows is missing (windscreen, door, lights) | No inventory: list every detail in the spec's `details` before modelling them, and check each one (`references/details.md`) |
| Windows overlap, or sit too high or deep to see out of | Traced by eye from one view. Trace the corners from both views, fit flat panes (`lib.plane_fit` + `lib.flat_pane`), check with `overlay --crop` and `look --eye` |
| Details squash or bend in the game model | The part carrying them was decimated. Keep it out of decimation; let the rest of the budget go |
| Model looks flat or toy-like next to the reference | Plain shapes, flat colours, no bevels or baked shading. Build it in Blender, and check the detail level: a too-small budget forces it |
| `[kit] "x" is the model's own name` | The root node already has the model's name; call the part `x_body` |
| A level pops or looks wrong when it switches in | `lods.mjs` with the game's distances: raise that level's `tris`, or move the switch to the suggested distance |
| Build stops with `[lib] master topology errors` | Read the `[master]` line; `GLB_DEBUG=1 bash run.sh …` prints where a piece crosses itself |
| Blender clip exported once per object | Use `lib.shared_clip` so all the objects share one action |
| Part rotates around its center instead of its hinge | Put the pivot node at the joint and hang the mesh with `anchor` (leg: `anchor:'top'`; lid: `anchor:'back'`) |
| Model faces backwards in game | Front must face +Z: in the FRONT tile you see the face/hitch. If the game wants another front (e.g. −Z), build to it and declare `frame.front` in the spec |
| Forma part lands at the model origin instead of where the script built it | `m.part` re-centres by default (`anchor: 'center'`): pass `anchor: 'world'` |
| `[kit] forma: … non-manifold result` | A boolean on a thin, mirrored or shell solid. Split into adjoining lofts, or make the cutter a simple prism that doesn't graze a surface |
| Forma body looks faceted or lumpy | Lofts default to 24 profile points: `loft([...], segs=48)`. Add `| smooth(angle=40)`. Give every station the same point count |
| `[kit] forma: … non-manifold` on a cut/intersect | Export both solids from Forma and do the boolean with `m.csg` / `m.split` / `m.paint` (Manifold) |
| A part has 5 meshes, one per colour (5 draw calls) | Make it one vertex-coloured mesh: `m.combine([{geo, color}, …])` or `m.paint`, then `optimize.mjs --join` |
| Colours flicker where two parts meet (`Z_FIGHT`) | Coplanar faces with different materials. Sink the hidden face inside the other part, partition instead of overlaying, or push an overlay's end stations out |
| `forma: … non-manifold` on `cut` but `intersect` with the same region passes | Coincident vertices: the region's outline has vertices exactly on the loft's stations. Sample it between stations |
| Everything is rotated 90° from a Forma script | A raw Forma point was used. Write kit points with `${fp(x, y, z)}`. `box(sx, sy, sz)` = (x, kit depth z, kit height y) |
| Left/right swapped | +X is the model's LEFT. `_L` parts have x > 0 |
| Wheel spin invisible in filmstrip | Add ONE off-center mark. A plain wheel, a spoke bar or a cross looks the same every 180°/90°, and 8 frames over 360° alias with it |
| Wheel floats a few mm (CONTACT) | A cylinder laid on its side rests on a flat face unless `sides` is a multiple of 4 |
| Walk feet slide or float (AIRBORNE / BELOW_GROUND) | The body drops `legLength*(1-cos(swing))` at each peak swing, twice per cycle: `pos: m.wave([0,-drop,0], {abs:true})`. Or reduce the swing |
| `getObjectByName('Arm.L')` is undefined | Bad name: rename to `Arm_L` |
| Socket gone after optimizing | `prune({ keepLeaves: true })` (kit does this) |
| Skinned mesh offset or doubled transform | Skinned mesh at scene root with no transform (kit does this) |
| Renders black or very dark | No normals (NO_NORMALS), or metallic 1 with no env map (METALLIC; glTF's default when unset) |
| Red in diag faces tile | Inside-out winding or a hole (OPEN_SHELL); solid patch = real defect, hairline specks along edges = seams |
| Clip plays but nothing moves (STATIC_TRACK) | 360° between two keys is a no-op (kit splits), or keys equal the rest pose |
| Loop pops (LOOP_SEAM) | First and last keys must match as poses (0° and 360° match); `m.wave` loops by construction |
| Texture smeared or streaked on one part (UV_STRETCH) | That part has `uv: 'fit'` on a long face, or a non-kit unwrap. Use the default meter UVs; check with `--sheet uv` |
| Texture pattern too big / too small on a part | `uvScale` (UV units per meter): `uvScale: 4` repeats the texture every 25 cm |
| NO_UV on a downloaded model | `fix.mjs` box-projects UVs; see UV mapping in `references/gltf-rules.md` |
| MATERIAL_BUDGET exceeded | Each distinct color + roughness + metalness is its own material: reuse exact values, or share one with `m.material(name, …)` |

## References

| File | Read when |
|---|---|
| `blender/lib.py` | A Blender helper's full arguments (docstrings), or a new procedural material |
| `references/kit-api.md` | You need an option not in the table above, morph targets, or raw glTF-Transform |
| `references/gltf-rules.md` | Fixing a GLB not made with the kit, a validate code you don't understand, or UV mapping technique (seams, density, poles) |
| `references/game-code.md` | Handing off: loading, sockets, AnimationMixer, cloning skinned models |
| `references/art-pipeline.md` | Step 0 with no art yet: the style doc, the questions, the hero image, `OBJECT.md`, and `imagegen.mjs` (OpenRouter) for every sheet |
| `references/reference-art.md` | Step 0: the reference kit to gather and the image-model prompts for it; checking a three-view, tracing it into the build, overlaying renders on it |
| `references/details.md` | The details pass: the inventory format, tracing details from two views, Blender recipes (windows, flat panes, frames, grooves, slots), function checks, per-detail checks |
