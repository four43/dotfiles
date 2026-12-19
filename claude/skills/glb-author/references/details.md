# The details pass

Blockout and form give a model the right silhouette. The details make it read as a real thing: windows,
doors, hinges, lights, panel lines, trim tabs, handles. They are also where a model goes wrong in ways no
whole-model check sees: a missing windscreen, panes that overlap, a window 10 px off the drawing, a cockpit
a pilot could not see out of. This pass finds every detail, places it from the drawing, and checks each one
on its own.

## 1. Inventory (before any detail code)

Go through each view of the reference (three-view, sections, detail sheets, the style art) and list every
detail you can see. Write it in the spec as `details`:

```json
"details": [
  { "name": "windscreen", "count": 6, "nodes": ["Socket_Cockpit"],
    "crops": { "side": [100, 200, 140, 90], "top": [110, 320, 130, 100] },
    "focus": [0, 0.7, -2.74, 1.2],
    "check": "overlay crops + focus 34/front/top: three flat framed panes each side, skin between them, every corner within 10 px of both views",
    "function": "eye Socket_Cockpit: glass ahead from the horizon to at least 8 deg down" }
]
```

| Field | Meaning |
|---|---|
| `name`, `count` | what it is and how many (both sides counted) |
| `crops` | per view, `[x, y, w, h]` in that view's crop pixels: the region `refsheet.py overlay --crop` checks |
| `focus` | where `look.mjs --focus` frames it: `[x, y, z, r]` in the GLB's metres, or a node name |
| `nodes` | nodes it must have (validate fails `MISSING_NODE` without them) |
| `check` | the yes/no question, naming the image it is judged from |
| `function` | optional: what it has to *do*, and how that is checked (section 4) |

validate checks the fields (`DETAIL_SPEC`) and the nodes, and warns `NO_DETAILS` on a close-up model without
an inventory. Count what the drawing shows, not what you plan to build: a detail you skip stays on the list
with a reason ("hatch: painted on, not modelled") so the user sees it.

Typical inventory for a vehicle: windows and windscreen, doors and hatches, handles and hinges, lights (head,
tail, nav, landing), antennas and masts, intakes and exhausts, panel lines, control surfaces and their tabs,
fuel caps, steps, wheels and gear details, mirrors, wipers, registration or livery marks.

## 2. Trace each detail from the drawings

Put the detail's corners in the build script as drawing pixels, as for the outlines
(`references/reference-art.md`): one table per detail, converted with the same `PX` and datum.

- **Fore-aft** from both side and top views; **height** from the side view; **out from the centre line** from
  the top view; **angle round the body** from the sections.
- **When views disagree** (generated sheets often do, by 5-15 px): average them, put the difference in a
  comment, and tell the user. On the Skerry Twin the side view drew the windscreen ~8 px further forward than
  the top view, and the front pane's inner edge 13 cm apart in height.
- Place the detail on the surface it sits on (lift the 2D corner onto the skin), not at a guessed height.
- **Measure the error, don't eyeball it:** print model-minus-drawing per corner (cm) from the build and keep
  iterating until it is under the drawing's own disagreement.

## 3. Build: recipes (Blender, `lib.py`)

Details cut into a finished skin are booleans with prism cutters laid in a frame on the surface
(`frame_at(point, normal, along)`: u, v across the surface, w out of it).

| Detail | Recipe |
|---|---|
| Recessed window | `prism(name, rrect(w, h, r), -depth, 0.3, M, [glass, seal])` subtracted: the bottom cap becomes the glass, the walls the reveal (material TRANSFER) |
| Window frame | `ring_prism(name, rrect(w+2b, ...), rrect(w, ...), -0.025, 0.01, M, frame_mat)`, a separate part joined after the cuts |
| Flat pane of glass on a curved skin (windscreen) | `M, outline, flat = plane_fit(corners3d, outward)`, then `flat_pane(name, M, outline, glass, seal, skin, frame=...)`: a fill block (UNION) and a cap (DIFFERENCE) make the skin flat round the pane (a facet), the glass is recessed into the facet. `flat` says how far the corners are off one plane: over ~3 cm, split the pane |
| Panel line, door outline | `ring_prism` a few mm wide, ±6 mm through the skin, subtracted: a groove |
| Trim tab, slot | `ring_prism` all the way through the surface (`-0.3, 0.3`), subtracted |
| Hinge, handle, light, mast, pitot | separate small parts (`cyl`, `bar`, `lathe`), joined to the part they move with |

**Booleans:** `boolean(ob, cutters, name, op)` does all cutters in one exact boolean and cleans the cut line.
Do every UNION before the DIFFERENCEs, keep facets and cutters apart (a strip of skin between neighbouring
panes) and off a mirror line: otherwise the cut leaves edges shared by 3 faces, and the master check stops.
A pane's facet changes the skin's silhouette a little: re-run the outline overlay after adding facets.

**Changing a section to carry a detail:** if the detail cannot sit where the drawing puts it (the panes would
stand too far proud or too deep), the body's cross-section there is wrong, not the detail. Check the section
drawing (the twin needed an arched section at the cockpit) and blend the change in over a short length, or
the nose gets a crease.

## 4. Function checks

A detail with a job gets one check that the job is possible:

| Detail | Check |
|---|---|
| Windscreen, cockpit, driver's window | `look.mjs --eye Socket_Cockpit`: the eye tile shows the view from the socket toward the front, both sides of every face drawn, with the horizon and 10/20 deg-down lines. Glass (dark) must cover the horizon ahead; note how far down the view over the nose reaches (light aircraft ~8-15 deg, cars more) |
| Door, hatch | opening at least the size of a person (0.6 x 1.2 m for a cabin door), on the side the spec says, clear of wings and wheels |
| Moving part | its full travel (`--sheet anim`) clears its neighbours: no control surface through a fin, no door through a wheel |
| Light | faces the way it should shine (nav red left, green right, white aft) |
| Wheel, foot | touches the ground (`contacts`) |

The pilot's eye socket (`Socket_Cockpit`) is placed from the drawing (seat height + ~0.8 m sitting eye
height), not from the windows: then the eye check tests the windows.

## 5. Check each detail

For each inventory entry, in this order:

1. **Overlay crop**, each view in `crops`:
   ```bash
   uv run --with pillow --with numpy python $SKILL/scripts/refsheet.py overlay side-tile.png side.png ws-side.png \
       --px-per-m 96.6 --size 12.87,5.42 --at 24,19 --crop 100,200,140,90 --zoom 5
   ```
   Every edge of the detail on the drawing's edge, or within the views' own disagreement.
2. **Close-up in context**: `node $SKILL/scripts/look.mjs model.glb --focus 0,0.7,-2.74,1.2 --view 34,front,top --tile 600`.
   Nothing overlaps, frames are continuous, skin between parts as drawn, no slivers or holes on the cut line.
   Add `--sheet diag` with the same `--focus` for the wireframe: the cut should not fan long slivers across
   the skin.
3. **Function**, if the entry has one.
4. **Game model**: the same focus on the decimated game model, at the distance the player sees it. Details
   must survive: a part carrying cut details is kept out of decimation (or decimated with its cut lines
   marked sharp) and the rest goes into the baked texture. Bands, seams and frames that bend or squash in
   the game model mean that part was decimated.

Loop cap: at most 3 fixes per detail, 6 in all for the pass, as for other visual fixes. At the cap, show the
user the crops and close-ups with the open items.
