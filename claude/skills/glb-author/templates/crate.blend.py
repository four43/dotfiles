"""Template (Blender): shipping crate, as a master and its levels of detail. Plank walls on a dark core, a proud batten
frame with a diagonal brace on each side, a planked lid with a rim, nail heads, a Socket_Top.
Copy it next to the game's models, rename, and change the numbers.

  bash $SKILL/blender/run.sh /abs/path/crate.blend.py
  -> crate_master.glb   the master: full detail, checked by lib.check_master, baked texture (review only, not shipped)
     crate.glb          what ships: lod0..lod2 decimated from the master + its texture + a normal map baked from it,
                        lod3 three crossed cutout cards; Socket_Top under lod0
     crate_col.png, crate_nrm.png, crate_cards.png (kept for inspection), look/crate*-blender.png
"""
import os, math, random
import lib                      # run.sh puts $SKILL/blender on sys.path
from lib import board, bar, cyl
from mathutils import Matrix

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'crate.glb')     # absolute, never under /tmp (the Blender flatpak cannot see it)
MASTER = os.path.join(HERE, 'crate_master.glb')

# ---------- palette (sRGB hex; match the game's art) ----------
TIMBER, HONEY, WHEAT, SAND = '#7C5027', '#A6773C', '#CE9F57', '#E7C184'
DARK_TIMBER, IRON = '#583B1E', '#4A3A32'

# ---------- numbers (metres) ----------
S = 0.9; H = S / 2                       # outer size; the box is centred at z = H
PT, BT = 0.022, 0.026                    # plank and batten thickness
C = H - PT - BT                          # core half-size
PLANKS, GAP = 4, 0.007                   # planks per wall, gap between them
BW, DW = 0.095, 0.085                    # batten width, diagonal width
NAIL_R = 0.0085

lib.reset(seed=43)
plank = lib.wood('plank', TIMBER, HONEY, WHEAT, edge=SAND)
batten = lib.wood('batten', '#4A3018', DARK_TIMBER, TIMBER, edge=HONEY, tone_spread=0.15)
core = lib.paint('core', DARK_TIMBER, '#3E2914', edge_amt=0.0)
iron = lib.paint('iron', IRON, '#2E241F', scale=40, edge='#8A7A6A', edge_amt=0.6, rough=0.5)

parts = []
add = parts.append
jit = lambda a: random.uniform(-a, a)

add(board('core', (2 * C, 2 * C, 2 * C), (0, 0, H), mat=core, bevel=0.004, segs=1))


def wall(rot_z, half_u, full):
    """One side wall built as the front (-Y) face: u = x, z = height, w = outward = -y. Then turned about Z."""
    mine = []
    P = lambda u, z, w: (u, -w, z)
    # planks: horizontal boards, each a hair off level
    ph = (2 * C - (PLANKS - 1) * GAP) / PLANKS
    for i in range(PLANKS):
        z = H - C + ph / 2 + i * (ph + GAP)
        mine.append(board('plank', (2 * half_u, PT, ph), P(0, z, C + PT / 2 + jit(0.002)),
                          rot=(0, jit(0.5), 0), mat=plank, bevel=0.005))
    w = C + PT + BT / 2
    # frame: top and bottom rails full width, stiles between them
    edge_u = H if full else C + PT          # front/back frames wrap the corners; side frames butt into them
    for z in (BW / 2, S - BW / 2):
        mine.append(board('rail', (2 * edge_u, BT, BW), P(0, z, w), mat=batten))
    stile_u = edge_u - BW / 2
    for u in (-stile_u, stile_u):
        mine.append(board('stile', (BW, BT, S - 2 * BW + 0.004), P(u, H, w), mat=batten))
    # diagonal brace, low corner to high corner, sitting a little under the frame face
    k = stile_u - BW / 2
    mine.append(bar('brace', P(-k, BW, w - 0.003), P(k, S - BW, w - 0.003), BT, DW, mat=batten))
    # nail heads: two at each end of the rails, one at each end of the brace
    for z in (BW / 2, S - BW / 2):
        for u in (-stile_u, stile_u):
            for dz in (-0.025, 0.025):
                mine.append(cyl('nail', NAIL_R, 0.008, P(u + jit(0.004), z + dz, w + BT / 2 + 0.002),
                                rot=(90, 0, 0), mat=iron, sides=10))
    for o in mine:
        o.data.transform(Matrix.Rotation(math.radians(rot_z), 4, 'Z'))
    parts.extend(mine)


# front/back walls run the full width; side walls tuck in behind them
wall(0, C + PT, True)
wall(180, C + PT, True)
wall(90, C, False)
wall(270, C, False)

# lid: planks along X with gaps, a rim frame on top of them
lid_z = H + C + PT / 2
lw = (2 * (C + PT) - (PLANKS - 1) * GAP) / PLANKS
for i in range(PLANKS):
    y = -(C + PT) + lw / 2 + i * (lw + GAP)
    add(board('lid', (2 * (C + PT), lw, PT), (0, y, lid_z + jit(0.002)), rot=(jit(0.4), 0, 0), mat=plank, bevel=0.005))
rim_z = H + C + PT + BT / 2 - 0.004
for y in (-(H - BW / 2), H - BW / 2):
    add(board('rim', (S, BW, BT), (0, y, rim_z), mat=batten))
for x in (-(H - BW / 2), H - BW / 2):
    add(board('rim', (BW, S - 2 * BW + 0.004, BT), (x, 0, rim_z), mat=batten))

ob = lib.join(parts, 'crate')
top = lib.socket('Socket_Top', ob, (0, 0, S))
lib.bake_export(ob, MASTER, tex=2048, extra=[top])  # checks the master's topology, bakes its texture

# levels: an everyday crate (detail table in SKILL.md). `material` is the game's registry id (Lion-Hawk).
lib.lods(ob, OUT, 'crate', tris=(3000, 1500, 700), cards=3, material='wood', sockets=[top])
# then: node $SKILL/scripts/lods.mjs crate.glb  (each level against lod0 on screen; suggests switch distances)
