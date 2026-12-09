"""Template (Blender): inn signpost. A timber post and arm, a painted sign hanging from two rings, and a lantern with
glowing glass hanging beside it. One clip, 'Sway', moves two nodes (the sign and the lantern) out of phase.
Shows: pivots as empties at the joints, a clip shared by several objects, unbaked emissive glass, sockets.

  bash $SKILL/blender/run.sh /abs/path/signpost.blend.py   ->  signpost.glb, look/signpost-blender.png
validate WARNs OFF_CENTER on purpose: the post is the origin and the arm reaches to +X.
Nodes (glTF): signpost > post, sign_hinge > sign, lamp_hinge > lamp > lamp_glass; Socket_Light at the flame.
"""
import os, math
import bpy
import lib
from lib import board, bar, cyl
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'signpost.glb')

# ---------- numbers (metres). Blender frame: Z up, front = -Y, +X = model's left ----------
POST_H, ARM_Z, ARM_L = 2.6, 2.4, 1.2
SIGN_W, SIGN_H, SIGN_T, SIGN_X = 0.55, 0.4, 0.04, 0.6       # sign hangs under the arm at x = SIGN_X
HANG = 0.12                                                   # ring drop from arm to sign top
LAMP_X = 1.07                                                 # clear of the sign's swing
FPS, DUR = 30, 2.0

sc = lib.reset(seed=7)
wood = lib.wood('wood', '#583B1E', '#7C5027', '#A6773C', edge='#CE9F57')
paint = lib.paint('paint', '#406D73', '#355C61', scale=6, edge='#FAE2BD', edge_amt=0.5)
iron = lib.paint('iron', '#3A302A', '#2A221E', scale=30, edge='#9A8670', edge_amt=0.6, rough=0.5)
glow = lib.emissive('glow', '#F6B94A', strength=1.6)

# ---- static post (world coords) ----
post = lib.join([
    board('post', (0.14, 0.14, POST_H), (0, 0, POST_H / 2), mat=wood, bevel=0.012),
    board('arm', (ARM_L + 0.1, 0.1, 0.12), (ARM_L / 2, 0, ARM_Z), mat=wood, bevel=0.01),
    bar('brace', (0, 0, ARM_Z - 0.4), (0.28, 0, ARM_Z - 0.06), 0.07, 0.07, mat=wood),
], 'post')

# ---- swinging parts, built in place (world coords); parenting below keeps them there ----
top = ARM_Z - 0.06 - HANG
sign = [board('board', (SIGN_W, SIGN_T, SIGN_H), (SIGN_X, 0, top - SIGN_H / 2), mat=paint, bevel=0.01)]
for dx in (-SIGN_W / 3, SIGN_W / 3):
    sign.append(bar('chain', (SIGN_X + dx, 0, ARM_Z - 0.06), (SIGN_X + dx, 0, top), 0.012, mat=iron, bevel=0.003))
sign = lib.join(sign, 'sign')
LZ = ARM_Z - 0.45
lamp = lib.join([
    bar('hook', (LAMP_X, 0, ARM_Z - 0.06), (LAMP_X, 0, LZ + 0.16), 0.015, mat=iron, bevel=0.004),
    board('roof', (0.2, 0.2, 0.04), (LAMP_X, 0, LZ + 0.15), mat=iron, bevel=0.006),
    board('base', (0.2, 0.2, 0.04), (LAMP_X, 0, LZ - 0.14), mat=iron, bevel=0.006),
] + [board('corner', (0.02, 0.02, 0.28), (LAMP_X + sx * 0.085, sy * 0.085, LZ), mat=iron, bevel=0.004, segs=1)
     for sx in (-1, 1) for sy in (-1, 1)], 'lamp')
glass = board('lamp_glass', (0.15, 0.15, 0.24), (LAMP_X, 0, LZ), mat=glow, bevel=0.004, segs=1)


# ---- hierarchy: empties at the joints; meshes parented keeping their world placement ----
def empty(name, loc, parent=None):
    e = bpy.data.objects.new(name, None); sc.collection.objects.link(e)
    e.location = Vector(loc) - (parent.matrix_world.translation if parent else Vector())
    e.parent = parent
    bpy.context.view_layer.update()
    return e


def adopt(child, parent):
    child.parent = parent
    child.matrix_parent_inverse = parent.matrix_world.inverted()


root = empty('signpost', (0, 0, 0))            # the model's name: no part may use it
adopt(post, root)
sign_hinge = empty('sign_hinge', (SIGN_X, 0, ARM_Z - 0.06), root)
adopt(sign, sign_hinge)
lamp_hinge = empty('lamp_hinge', (LAMP_X, 0, ARM_Z - 0.06), root)
adopt(lamp, lamp_hinge)
adopt(glass, lamp)
light = lib.socket('Socket_Light', lamp, (LAMP_X, 0, LZ))
light.matrix_parent_inverse = lamp.matrix_world.inverted()

# ---- Sway: one action shared by both hinges -> one glTF clip. Swing about X (front-back, Blender -Y = front). ----
sc.render.fps = FPS
sc.frame_start, sc.frame_end = 0, int(DUR * FPS)
lib.shared_clip('Sway', [sign_hinge, lamp_hinge])          # call while both are at rest
for ob, deg, phase in ((sign_hinge, 6.0, 0.0), (lamp_hinge, 9.0, 0.25)):
    for f in range(0, sc.frame_end + 1, 3):
        t = f / sc.frame_end
        # sin(2πt) - sin(2π·phase) shifted so frame 0 is exactly the rest pose (offset 0) and the loop closes
        ob.rotation_euler = (math.radians(deg * (math.sin(2 * math.pi * (t + phase)) - math.sin(2 * math.pi * phase))), 0, 0)
        ob.keyframe_insert('rotation_euler', frame=f)
sc.frame_set(0)

lib.bake_export([post, sign, lamp], OUT, tex=1024, keep=[glass], extra=[root, sign_hinge, lamp_hinge, light], anim=True)
