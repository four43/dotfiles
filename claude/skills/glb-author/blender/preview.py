"""Render an exported GLB as a finished prop (Cycles, soft warm key light, soft ground shadow on an off-white
page): three views side by side. This shows the look; look.mjs shows the facts.

  bash run.sh --preview /abs/model.glb /abs/out.png [--golden] [--ref=/abs/reference.png] [--repeat=N:DX] [--with=/abs/b.glb:X]
--level=k: a model with lod0…lodN nodes renders level k only (default lod0).
--ref=IMG puts the reference image (scaled to the tile height) left of the three views.
--repeat=N:DX tiles copies along X, --with=/abs/other.glb:X adds a model at x = X.
--golden: low golden-hour sun and a peach/lavender sky instead of the studio look.
Emissive materials wash out here (no bloom, AgX): judge glow in look.mjs or the game.
"""
import sys, os, math
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import bpy
import numpy as np
from mathutils import Vector
import lib

argv = sys.argv[sys.argv.index('--') + 1:]
glb, out = argv[0], argv[1]
golden = '--golden' in argv
TILE = 640

sc = lib.reset()
# --repeat N:DX  places N copies along X;  --with other.glb:X  adds another model at x = X
rep = next((a.split(':') for a in argv if a.startswith('--repeat=')), None)
n, dx = (int(rep[0][9:]), float(rep[1])) if rep else (1, 0.0)
for i in range(n):
    before = set(sc.objects)
    bpy.ops.import_scene.gltf(filepath=glb)
    for o in set(sc.objects) - before:
        if o.parent is None:
            o.location.x += i * dx
for a in argv:
    if a.startswith('--with='):
        path, x = a[7:].rsplit(':', 1)
        before = set(sc.objects)
        bpy.ops.import_scene.gltf(filepath=path)
        for o in set(sc.objects) - before:
            if o.parent is None:
                o.location.x += float(x)
# levels of detail: render lod0 only (--level=k for another)
lvl = int(next((a[8:] for a in argv if a.startswith('--level=')), 0))
gone = {c for o in sc.objects if o.name.startswith('lod') and o.name[3:].isdigit() and int(o.name[3:]) != lvl
        for c in [o] + list(o.children_recursive)}
for c in gone:
    bpy.data.objects.remove(c)
bpy.context.view_layer.update()
objs = [o for o in sc.objects if o.type == 'MESH']
lo = Vector((1e9,) * 3); hi = Vector((-1e9,) * 3)
for o in objs:
    for c in o.bound_box:
        w = o.matrix_world @ Vector(c)
        lo = Vector(map(min, lo, w)); hi = Vector(map(max, hi, w))
centre = (lo + hi) / 2; size = hi - lo; radius = size.length / 2

# ground: catches the shadow, tinted like the page
bpy.ops.mesh.primitive_plane_add(size=radius * 40, location=(centre.x, centre.y, lo.z))
ground = sc.objects[-1] if sc.objects[-1].type == 'MESH' else bpy.context.active_object
gm = bpy.data.materials.new('ground'); gm.use_nodes = True
bg = '#EFE9DE' if not golden else '#C9B07A'
gm.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = lib.lin(bg)
gm.node_tree.nodes['Principled BSDF'].inputs['Roughness'].default_value = 1.0
bpy.context.active_object.data.materials.append(gm)
bpy.context.active_object.is_shadow_catcher = True

# light: warm sun with soft shadow + a warm sky fill
sun_d = bpy.data.lights.new('sun', 'SUN')
sun_d.energy = 3.2 if not golden else 4.0
sun_d.color = (1.0, 0.93, 0.82) if not golden else (1.0, 0.78, 0.52)
sun_d.angle = math.radians(8)
sun = bpy.data.objects.new('sun', sun_d); sc.collection.objects.link(sun)
sun.rotation_euler = (math.radians(50 if not golden else 72), 0, math.radians(-35))
world = bpy.data.worlds.new('w'); sc.world = world; world.use_nodes = True
wb = world.node_tree.nodes['Background']
wb.inputs['Color'].default_value = lib.lin('#F2ECE2' if not golden else '#E2B795')
wb.inputs['Strength'].default_value = 0.9 if not golden else 0.7

sc.cycles.samples = 96
sc.cycles.use_denoising = True
sc.render.resolution_x = sc.render.resolution_y = TILE
sc.render.film_transparent = True
sc.view_settings.view_transform = 'AgX'
sc.view_settings.look = 'AgX - Base Contrast' if 'AgX - Base Contrast' in [l.identifier for l in bpy.types.ColorManagedViewSettings.bl_rna.properties['look'].enum_items] else 'None'

cam_d = bpy.data.cameras.new('cam'); cam_d.lens = 70
cam = bpy.data.objects.new('cam', cam_d); sc.collection.objects.link(cam); sc.camera = cam
# Blender front is -Y. Views like the contact sheet: 3/4 front-left, front-ish, 3/4 front-right
views = [(-35, 24), (-8, 18), (35, 24)]
tiles = []
for az, el in views:
    a, e = math.radians(az), math.radians(el)
    dist = radius / math.tan(math.atan(18 / cam_d.lens)) * 1.15
    d = Vector((math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e)))
    cam.location = centre + d * dist
    cam.rotation_euler = (-d).to_track_quat('-Z', 'Y').to_euler()
    path = out + f'.tile{len(tiles)}.png'
    sc.render.filepath = path
    bpy.ops.render.render(write_still=True)
    im = bpy.data.images.load(path)
    px = np.array(im.pixels[:], dtype=np.float32).reshape(TILE, TILE, 4)
    tiles.append(px)
    bpy.data.images.remove(im); os.remove(path)

ref = next((a[6:] for a in argv if a.startswith('--ref=')), None)
if ref:   # nearest-neighbour resize to the tile height; Blender image rows run bottom-up, like the tiles
    im = bpy.data.images.load(ref)
    w, h = im.size
    px = np.array(im.pixels[:], dtype=np.float32).reshape(h, w, im.channels)
    if im.channels == 3:
        px = np.concatenate([px, np.ones((h, w, 1), np.float32)], axis=-1)
    nw = max(1, round(w * TILE / h))
    px = px[(np.arange(TILE) * h // TILE)][:, (np.arange(nw) * w // nw)]
    px[..., 3] = 1.0
    tiles.insert(0, px)
    bpy.data.images.remove(im)
sheet = np.concatenate(tiles, axis=1)
# over a flat page colour (display space): the shadow catcher's alpha carries the soft ground shadow
page = np.array([int(bg.lstrip('#')[i:i + 2], 16) / 255 for i in (0, 2, 4)], dtype=np.float32)
a = sheet[..., 3:4]
sheet = np.concatenate([sheet[..., :3] * a + page * (1 - a), np.ones_like(a)], axis=-1)
img = bpy.data.images.new('sheet', sheet.shape[1], sheet.shape[0], alpha=True)
img.pixels = sheet.ravel()
img.filepath_raw = out; img.file_format = 'PNG'; img.save()
print('[preview] wrote', out)
