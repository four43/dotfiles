"""glb-author's Blender kit: build props in headless Blender with rounded edges, procedural materials,
baked crease shadow and worn edges, then export one GLB with one baked texture.

Run build scripts with run.sh (it puts this folder on sys.path, so scripts just `import lib`):
  bash $SKILL/blender/run.sh /abs/path/crate.blend.py [...]
The Blender flatpak cannot see /tmp, and it does not start in your working directory: use absolute paths
under $HOME for scripts and outputs.

Pipeline per prop:
  1. pieces: bmesh boxes / cylinders / lathes / tubes with real bevels; each stores its own 'grain' (local coords,
     long axis first) and a random 'tone', so the wood shader runs along every board after the join.
  2. procedural materials (wood / paint / foliage / emissive) with crease shadow (AO node) and worn edges (Bevel node).
  3. join -> one mesh, smart UV, bake the light-free base colour (DIFFUSE colour pass) into one image.
  4. swap to one Principled material with that image; export GLB (+Y up; Blender -Y front -> glTF +Z front).
Blender frame while building: Z up, front faces -Y, +X is the model's LEFT (as glTF), origin bottom-centre.
"""
import bpy, bmesh, math, random, os
from mathutils import Matrix, Vector, Euler
from mathutils.bvhtree import BVHTree

D2R = math.pi / 180



def lin(hexstr):
    """'#RRGGBB' sRGB -> linear RGBA tuple for node sockets."""
    h = hexstr.lstrip('#')
    out = []
    for i in (0, 2, 4):
        c = int(h[i:i + 2], 16) / 255
        out.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return (*out, 1.0)


def reset(seed=1):
    random.seed(seed)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    prefs = bpy.context.preferences.addons['cycles'].preferences
    try:
        prefs.compute_device_type = 'OPTIX'
        prefs.get_devices()
        for d in prefs.devices:
            d.use = d.type == 'OPTIX'
        sc.cycles.device = 'GPU'
    except Exception as e:  # no GPU: CPU still works, only slower
        print('[lib] GPU unavailable, using CPU:', e)
    return sc


# ---------------------------------------------------------------- pieces
def _finish(name, bm, mat, loc, rot, grain_axis_order, tone=None):
    """bmesh (local, centred) -> object; store grain + tone attributes, then bake the transform into the mesh."""
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    g = me.attributes.new('grain', 'FLOAT_VECTOR', 'POINT')
    t = me.attributes.new('tone', 'FLOAT', 'POINT')
    tone = random.random() if tone is None else tone
    off = Vector((random.uniform(0, 50), random.uniform(0, 50), random.uniform(0, 50)))
    for i, v in enumerate(me.vertices):
        co = v.co
        g.data[i].vector = Vector([co[a] for a in grain_axis_order]) + off
        t.data[i].value = tone
    m = Matrix.Translation(Vector(loc)) @ Euler([r * D2R for r in rot], 'XYZ').to_matrix().to_4x4()
    me.transform(m)
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    if mat:
        me.materials.append(mat)
    return ob


def board(name, size, loc, rot=(0, 0, 0), mat=None, bevel=0.008, segs=2, tone=None):
    """A box of size (x, y, z) centred at loc, with rounded edges. Grain runs along its longest side."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co = Vector((v.co.x * size[0], v.co.y * size[1], v.co.z * size[2]))
    if bevel > 0:
        b = min(bevel, min(size) * 0.45)
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=b, segments=segs, profile=0.5, affect='EDGES', clamp_overlap=True)
    order = sorted(range(3), key=lambda a: -size[a])  # long axis first
    return _finish(name, bm, mat, loc, rot, order, tone)


def cyl(name, r, h, loc, rot=(0, 0, 0), mat=None, sides=12, bevel=0.0, segs=1, r_top=None, tone=None):
    """Cylinder along local Z (rot to lay it down). Grain runs along Z."""
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=sides, radius1=r,
                          radius2=r if r_top is None else r_top, depth=h)
    if bevel > 0:
        rim = [e for e in bm.edges if all(abs(abs(v.co.z) - h / 2) < 1e-5 for v in e.verts)
               and abs(e.verts[0].co.z - e.verts[1].co.z) < 1e-6 and e.is_boundary is False
               and len(e.link_faces) == 2 and any(len(f.verts) > 4 for f in e.link_faces)]
        bmesh.ops.bevel(bm, geom=rim, offset=bevel, segments=segs, profile=0.5, affect='EDGES', clamp_overlap=True)
    return _finish(name, bm, mat, loc, rot, (2, 0, 1), tone)


def bar(name, a, b, w, d=None, mat=None, bevel=0.008, segs=2, roll=0.0):
    """Board from point a to point b (centre line), w x d cross-section."""
    a, b = Vector(a), Vector(b)
    d = w if d is None else d
    v = b - a
    L = v.length
    q = Vector((1, 0, 0)).rotation_difference(v.normalized())
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for vv in bm.verts:
        vv.co = Vector((vv.co.x * L, vv.co.y * w, vv.co.z * d))
    if bevel > 0:
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=min(bevel, min(w, d) * 0.45), segments=segs,
                        profile=0.5, affect='EDGES', clamp_overlap=True)
    me_name = name
    ob = _finish(me_name, bm, mat, (0, 0, 0), (0, 0, 0), (0, 1, 2))
    m = Matrix.Translation((a + b) / 2) @ q.to_matrix().to_4x4() @ Matrix.Rotation(roll * D2R, 4, 'X')
    ob.data.transform(m)
    return ob


# ---------------------------------------------------------------- materials
def _nodes(name):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    return mat, nt, nt.nodes.new, nt.links.new


def _ramp(nt, stops):
    r = nt.nodes.new('ShaderNodeValToRGB')
    el = r.color_ramp.elements
    while len(el) < len(stops):
        el.new(0.5)
    for e, (pos, col) in zip(el, stops):
        e.position = pos
        e.color = lin(col) if isinstance(col, str) else col
    return r


def _mix(nt, a_out, b_out, fac, blend='MIX', fac_value=None):
    m = nt.nodes.new('ShaderNodeMix')
    m.data_type = 'RGBA'
    m.blend_type = blend
    if fac is not None:
        nt.links.new(fac, m.inputs['Factor'])
    else:
        m.inputs['Factor'].default_value = fac_value
    for sock, src in ((m.inputs[6], a_out), (m.inputs[7], b_out)):
        if isinstance(src, tuple):
            sock.default_value = src
        else:
            nt.links.new(src, sock)
    return m.outputs[2]


def _finish_mat(nt, color_out, ao_dist, shade, edge_col, edge_amt, rough):
    """colour -> x crease shadow (AO, toward a warm violet) -> + worn edges -> Principled."""
    new, link = nt.nodes.new, nt.links.new
    # worn edges: where the rounded-edge normal differs from the true normal
    bev = new('ShaderNodeBevel'); bev.samples = 8; bev.inputs['Radius'].default_value = 0.012
    geo = new('ShaderNodeNewGeometry')
    dot = new('ShaderNodeVectorMath'); dot.operation = 'DOT_PRODUCT'
    link(bev.outputs['Normal'], dot.inputs[0]); link(geo.outputs['Normal'], dot.inputs[1])
    edge = new('ShaderNodeMapRange')
    edge.inputs['From Min'].default_value = 0.995; edge.inputs['From Max'].default_value = 0.93
    link(dot.outputs['Value'], edge.inputs['Value'])
    em = new('ShaderNodeMath'); em.operation = 'MULTIPLY'; em.inputs[1].default_value = edge_amt
    link(edge.outputs['Result'], em.inputs[0])
    col = _mix(nt, color_out, lin(edge_col), em.outputs[0])
    # crease shadow
    ao = new('ShaderNodeAmbientOcclusion'); ao.samples = 32; ao.inputs['Distance'].default_value = ao_dist
    aoc = new('ShaderNodeMapRange'); aoc.inputs['From Min'].default_value = 0.15; aoc.inputs['From Max'].default_value = 1.0
    link(ao.outputs['AO'], aoc.inputs['Value'])
    shadow = _mix(nt, lin(shade), (1, 1, 1, 1), aoc.outputs['Result'])
    final = _mix(nt, col, shadow, None, blend='MULTIPLY', fac_value=1.0)
    bsdf = new('ShaderNodeBsdfPrincipled')
    bsdf.inputs['Roughness'].default_value = rough
    link(final, bsdf.inputs['Base Color'])
    out = new('ShaderNodeOutputMaterial')
    link(bsdf.outputs['BSDF'], out.inputs['Surface'])


def wood(name, dark, mid, light, grain=(1.0, 18.0, 18.0), ao_dist=0.18, edge=None, edge_amt=0.55,
         shade='#4A3540', tone_spread=0.25, knots=True):
    """Stretched-noise wood grain along each piece's long axis, with per-piece tone variation."""
    mat, nt, new, link = _nodes(name)
    attr = new('ShaderNodeAttribute'); attr.attribute_type = 'GEOMETRY'; attr.attribute_name = 'grain'
    tone = new('ShaderNodeAttribute'); tone.attribute_type = 'GEOMETRY'; tone.attribute_name = 'tone'
    mp = new('ShaderNodeMapping'); mp.inputs['Scale'].default_value = grain
    link(attr.outputs['Vector'], mp.inputs['Vector'])
    # warp the grain a little so the lines wander
    warp = new('ShaderNodeTexNoise'); warp.inputs['Scale'].default_value = 1.2; warp.inputs['Detail'].default_value = 2
    link(attr.outputs['Vector'], warp.inputs['Vector'])
    wv = new('ShaderNodeVectorMath'); wv.operation = 'MULTIPLY_ADD'
    wv.inputs[1].default_value = (0.0, 0.35, 0.35)
    link(warp.outputs['Color'], wv.inputs[0]); link(mp.outputs['Vector'], wv.inputs[2])
    n = new('ShaderNodeTexNoise'); n.inputs['Scale'].default_value = 1.0; n.inputs['Detail'].default_value = 6
    n.inputs['Roughness'].default_value = 0.6
    link(wv.outputs['Vector'], n.inputs['Vector'])
    r = _ramp(nt, [(0.30, dark), (0.50, mid), (0.72, light)])
    link(n.outputs['Fac'], r.inputs['Fac'])
    col = r.outputs['Color']
    # per-board tone: lerp toward dark or light
    tr = _ramp(nt, [(0.0, dark), (0.5, mid), (1.0, light)])
    link(tone.outputs['Fac'], tr.inputs['Fac'])
    col = _mix(nt, col, tr.outputs['Color'], None, fac_value=tone_spread)
    if knots:
        k = new('ShaderNodeTexVoronoi'); k.inputs['Scale'].default_value = 1.6
        km = new('ShaderNodeMapping'); km.inputs['Scale'].default_value = (1.0, 4.0, 4.0)
        link(attr.outputs['Vector'], km.inputs['Vector']); link(km.outputs['Vector'], k.inputs['Vector'])
        kr = new('ShaderNodeMapRange'); kr.inputs['From Min'].default_value = 0.06; kr.inputs['From Max'].default_value = 0.0
        link(k.outputs['Distance'], kr.inputs['Value'])
        col = _mix(nt, col, lin(dark), kr.outputs['Result'])
    _finish_mat(nt, col, ao_dist, shade, edge or light, edge_amt, 0.85)
    return mat


def paint(name, base, var=None, scale=6.0, ao_dist=0.15, edge=None, edge_amt=0.35, shade='#4A3540', rough=0.7):
    """Flat paint with a soft mottle (metal, stone, fabric)."""
    mat, nt, new, link = _nodes(name)
    attr = new('ShaderNodeAttribute'); attr.attribute_type = 'GEOMETRY'; attr.attribute_name = 'grain'
    n = new('ShaderNodeTexNoise'); n.inputs['Scale'].default_value = scale; n.inputs['Detail'].default_value = 4
    link(attr.outputs['Vector'], n.inputs['Vector'])
    r = _ramp(nt, [(0.35, var or base), (0.65, base)])
    link(n.outputs['Fac'], r.inputs['Fac'])
    _finish_mat(nt, r.outputs['Color'], ao_dist, shade, edge or base, edge_amt, rough)
    return mat


# ---------------------------------------------------------------- join, bake, export
def join(objs, name):
    for o in bpy.context.selected_objects:
        o.select_set(False)
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    ob = bpy.context.view_layer.objects.active
    ob.name = name
    ob.data.name = name
    ob.data.set_sharp_from_angle(angle=32 * D2R)
    return ob


def ground(ob, z=0.0):
    """Clamp anything below the ground plane up to it (tilted bar ends, decimation drift)."""
    for v in ob.data.vertices:
        if v.co.z < z:
            v.co.z = z
    return ob


def socket(name, parent, loc):
    e = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(e)
    e.parent = parent
    e.location = loc
    e.empty_display_size = 0.1
    return e


# ---------------------------------------------------------------- parts (destructible vehicles)
def empty(name, loc, parent=None, size=0.1):
    """An empty placed in world space (loc is world coordinates even with a parent)."""
    e = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(e)
    e.empty_display_size = size
    if parent is not None:
        e.parent = parent
        e.matrix_parent_inverse = parent.matrix_world.inverted()
    e.matrix_world = Matrix.Translation(Vector(loc))
    return e


def adopt(child, parent):
    """Parent child to parent without moving it in the world."""
    bpy.context.view_layer.update()
    child.parent = parent
    child.matrix_parent_inverse = parent.matrix_world.inverted()


def centroid(obs):
    """World volume centroid (the CG at uniform density) and volume of closed meshes.
    Falls back to the bounding-box centre for open or flat meshes (|volume| ~ 0)."""
    bpy.context.view_layer.update()
    V, C = 0.0, Vector()
    lo, hi = Vector((1e9,) * 3), Vector((-1e9,) * 3)
    for ob in obs:
        M, me = ob.matrix_world, ob.data
        ws = [M @ v.co for v in me.vertices]
        for w in ws:
            lo = Vector(map(min, lo, w)); hi = Vector(map(max, hi, w))
        for p in me.polygons:
            vs = [ws[i] for i in p.vertices]
            for k in range(1, len(vs) - 1):
                a, b, c = vs[0], vs[k], vs[k + 1]
                v = a.dot(b.cross(c)) / 6
                V += v; C += v * (a + b + c) / 4
    if abs(V) < 1e-9:
        return (lo + hi) / 2, 0.0
    return C / V, abs(V)


def parts(root, groups, prefix='part_'):
    """One node per breakable part: {name: [meshes]} -> {name: empty 'part_<name>'} under root,
    each empty at its meshes' volume centroid (CG), meshes adopted in place.
    The game keeps each node's rest position, so a part can detach and fly about its own CG."""
    out = {}
    for name, obs in groups.items():
        c, _ = centroid(obs)
        out[name] = empty(f'{prefix}{name}', c, root)
        for ob in obs:
            adopt(ob, out[name])
    return out


def hinge(name, part, loc, *meshes):
    """A pivot empty 'hinge_<name>' at the joint (world loc) under a part; meshes adopted in place.
    Animate the hinge, never the part (the part's position is its CG, not its joint)."""
    h = empty(f'hinge_{name}', loc, part)
    for m in meshes:
        adopt(m, h)
    return h


def tag(ob, order=(0, 1, 2), tone=None, scale=1.0):
    """Write 'grain' (current local coords, axes reordered so the long axis is first) and 'tone' onto a mesh."""
    me = ob.data
    for n in ('grain', 'tone'):
        if me.attributes.get(n):
            me.attributes.remove(me.attributes[n])
    g = me.attributes.new('grain', 'FLOAT_VECTOR', 'POINT')
    t = me.attributes.new('tone', 'FLOAT', 'POINT')
    tone = random.random() if tone is None else tone
    off = Vector((random.uniform(0, 50), random.uniform(0, 50), random.uniform(0, 50)))
    for i, v in enumerate(me.vertices):
        g.data[i].vector = Vector([v.co[a] * scale for a in order]) + off
        t.data[i].value = tone
    return ob


def apply_mods(ob):
    """Bake every modifier into the mesh data (no operator context needed)."""
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    old = ob.data
    ob.modifiers.clear()
    ob.data = me
    bpy.data.meshes.remove(old)
    return ob


def mesh_obj(name, bm, mat=None):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me); bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    if mat:
        me.materials.append(mat)
    return ob


def lathe(name, prof, loc=(0, 0, 0), mat=None, segs=24, order=(2, 0, 1), rot=(0, 0, 0), smooth=True):
    """Spin a CLOSED profile [(r, z), ...] (counter-clockwise in r-z) around Z into a solid ring/disc."""
    bm = bmesh.new()
    verts = [bm.verts.new((r, 0, z)) for r, z in prof]
    edges = [bm.edges.new((verts[i], verts[(i + 1) % len(verts)])) for i in range(len(verts))]
    bmesh.ops.spin(bm, geom=verts + edges, cent=(0, 0, 0), axis=(0, 0, 1), angle=2 * math.pi, steps=segs, use_duplicate=False)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    # a profile point at radius 0 spins into a fan of zero-area faces and a loose edge on the axis: remove them
    bmesh.ops.dissolve_degenerate(bm, dist=1e-6, edges=bm.edges[:])
    bmesh.ops.delete(bm, geom=[e for e in bm.edges if not e.link_faces], context='EDGES')
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_edges], context='VERTS')
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for f in bm.faces:
        f.smooth = smooth
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    ob = bpy.data.objects.new(name, me); bpy.context.collection.objects.link(ob)
    if mat:
        me.materials.append(mat)
    tag(ob, order)
    m = Matrix.Translation(Vector(loc)) @ Euler([r * D2R for r in rot], 'XYZ').to_matrix().to_4x4()
    me.transform(m)
    return ob


def tube(name, pts, mat=None, res=4, sides=4):
    """Tapered round tube through [(x, y, z, r), ...] (a curve with per-point radius), as a mesh. Trunks, branches."""
    cu = bpy.data.curves.new(name, 'CURVE')
    cu.dimensions = '3D'; cu.bevel_depth = 1.0; cu.bevel_resolution = sides; cu.resolution_u = res
    cu.use_fill_caps = True
    sp = cu.splines.new('NURBS' if len(pts) > 2 else 'POLY')
    sp.points.add(len(pts) - 1)
    for p, (x, y, z, r) in zip(sp.points, pts):
        p.co = (x, y, z, 1); p.radius = r
    sp.use_endpoint_u = True; sp.order_u = min(4, len(pts))
    tmp = bpy.data.objects.new(name + '_c', cu); bpy.context.collection.objects.link(tmp)
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(tmp.evaluated_get(dg))
    bpy.data.objects.remove(tmp); bpy.data.curves.remove(cu)
    ob = bpy.data.objects.new(name, me); bpy.context.collection.objects.link(ob)
    for f in me.polygons:
        f.use_smooth = True
    if mat:
        me.materials.clear(); me.materials.append(mat)
    tag(ob, (2, 0, 1))
    return ob


def emissive(name, color, strength=3.0):
    """Glowing material (lantern glass, windows). Not baked: pass the mesh to bake_export(keep=[...]), which exports it
    with this material and still gives it UVs (validate fails NO_UV otherwise). preview.py washes glow out: judge
    emissive parts in look.mjs or the game."""
    mat, nt, new, link = _nodes(name)
    b = new('ShaderNodeBsdfPrincipled')
    b.inputs['Base Color'].default_value = lin(color)
    b.inputs['Emission Color'].default_value = lin(color)
    b.inputs['Emission Strength'].default_value = strength
    b.inputs['Roughness'].default_value = 0.3
    o = new('ShaderNodeOutputMaterial'); link(b.outputs['BSDF'], o.inputs['Surface'])
    return mat


# ---------------------------------------------------------------- master topology
def _islands(bm):
    """Connected pieces of a bmesh, as lists of faces (a joined prop is many closed boards)."""
    seen, out = set(), []
    for f in bm.faces:
        if f.index in seen:
            continue
        stack, isl = [f], []
        seen.add(f.index)
        while stack:
            g = stack.pop(); isl.append(g)
            for e in g.edges:
                for h in e.link_faces:
                    if h.index not in seen:
                        seen.add(h.index); stack.append(h)
        out.append(isl)
    return out


def check_master(objs, open_ok=(), strict=True):
    """Topology checks for a master (the high-detail source every LOD and bake comes from). Prints one [master] line per
    mesh and returns { name: {errors, warnings, ...} }. With strict, any error stops the build (SystemExit).
    Errors (a bake or a decimate goes wrong on them): loose vertices or edges, degenerate faces, zero-length edges,
    open edges (holes; pass the object in open_ok if it is meant to be open, like a leaf card), edges shared by 3+ faces,
    flipped neighbours (inconsistent winding), and faces of one connected piece crossing each other.
    Warnings (worth a look, often fine): n-gons, few quads, poles with 6+ edges, sliver faces (an angle under 1°).
    Separate pieces may pass through each other (a board into the crate's core): only a piece crossing ITSELF fails."""
    open_ok = {o.name for o in open_ok}
    report, bad = {}, []
    dg = bpy.context.evaluated_depsgraph_get()
    for ob in objs:
        if ob.type != 'MESH':
            continue
        bm = bmesh.new(); bm.from_object(ob, dg)
        bm.verts.ensure_lookup_table(); bm.faces.ensure_lookup_table(); bm.faces.index_update()
        E, W = [], []
        loose_v = sum(1 for v in bm.verts if not v.link_edges)
        loose_e = sum(1 for e in bm.edges if not e.link_faces)
        degen = sum(1 for f in bm.faces if f.calc_area() < 1e-10)
        short = sum(1 for e in bm.edges if e.calc_length() < 1e-6)
        holes = sum(1 for e in bm.edges if len(e.link_faces) == 1)
        multi = sum(1 for e in bm.edges if len(e.link_faces) > 2)
        flipped = sum(1 for e in bm.edges if len(e.link_faces) == 2 and not e.is_contiguous)
        crossing = 0
        for isl in _islands(bm):
            if len(isl) < 4:
                continue
            vs = sorted({v.index for f in isl for v in f.verts}); at = {i: k for k, i in enumerate(vs)}
            t = BVHTree.FromPolygons([bm.verts[i].co for i in vs], [[at[v.index] for v in f.verts] for f in isl])
            fv = [{v.index for v in f.verts} for f in isl]
            pairs = [(i, j) for i, j in t.overlap(t) if i < j and not (fv[i] & fv[j])]  # touching at a shared corner is not crossing
            crossing += len(pairs)
            if pairs and os.environ.get('GLB_DEBUG'):
                c = sum((bm.verts[i].co for i in vs), Vector()) / len(vs)
                print(f'[master]   {ob.name}: piece of {len(isl)} faces at {tuple(round(x, 3) for x in ob.matrix_world @ c)} crosses itself {len(pairs)}x')
        for n, what in ((loose_v, 'loose vertices'), (loose_e, 'loose edges'), (degen, 'degenerate faces'), (short, 'zero-length edges'),
                        (multi, 'edges shared by 3+ faces'), (flipped, 'flipped neighbours (inconsistent winding)'),
                        (crossing, 'face pairs crossing within one piece')):
            if n:
                E.append(f'{n} {what}')
        if holes and ob.name not in open_ok:
            E.append(f'{holes} open edges (holes; open_ok=[...] if it is meant to be open)')
        nf = len(bm.faces) or 1
        quads = sum(1 for f in bm.faces if len(f.verts) == 4) / nf
        ngons = sum(1 for f in bm.faces if len(f.verts) > 4)
        poles = sum(1 for v in bm.verts if len(v.link_edges) >= 6)
        def min_angle(f):
            cs = [v.co for v in f.verts]; k = len(cs); best = math.pi
            for i in range(k):
                a, b = cs[i - 1] - cs[i], cs[(i + 1) % k] - cs[i]
                if a.length > 1e-9 and b.length > 1e-9:
                    best = min(best, a.angle(b))
            return best
        slivers = sum(1 for f in bm.faces if min_angle(f) < math.radians(1))
        if ngons: W.append(f'{ngons} n-gons')
        if quads < 0.6: W.append(f'quads {quads:.0%}')
        if poles: W.append(f'{poles} poles (6+ edges)')
        if slivers: W.append(f'{slivers} sliver faces')
        tris = sum(len(f.verts) - 2 for f in bm.faces)
        report[ob.name] = dict(errors=E, warnings=W, faces=len(bm.faces), tris=tris, quads=quads)
        print(f"[master] {ob.name}: {tris} tris, {len(bm.faces)} faces, quads {quads:.0%}" +
              (f"; ERRORS: {'; '.join(E)}" if E else '; ok') + (f"; warnings: {'; '.join(W)}" if W else ''))
        if E:
            bad.append(ob.name)
        bm.free()
    if bad and strict:
        raise SystemExit(f'[lib] master topology errors in {", ".join(bad)}: fix the build (see the [master] lines)')
    return report


def _select(objs, active=None):
    for o in bpy.context.selected_objects:
        o.select_set(False)
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = active or objs[0]


def bake_export(objs, out_glb, tex=1024, samples=64, margin=8, extra=(), anim=False, keep=(), check=True, open_ok=()):
    """Smart-UV all objs into ONE shared atlas, bake their base colour into it, give them all one material with
    that image, export them (+ extra empties/sockets, + keep: unbaked meshes like emissive glass) as one GLB."""
    if not isinstance(objs, (list, tuple)):
        objs = [objs]
    if check:   # the master's topology, before anything is baked from it
        check_master(list(objs) + list(keep), open_ok=open_ok)
    sc = bpy.context.scene
    if keep:   # unbaked meshes (glass) still get UVs, so a texture can be added later
        _select(list(keep))
        bpy.ops.object.mode_set(mode='EDIT')
        bpy.ops.mesh.select_all(action='SELECT')
        bpy.ops.uv.smart_project(angle_limit=60 * D2R, island_margin=0.01)
        bpy.ops.object.mode_set(mode='OBJECT')
    _select(objs)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=60 * D2R, island_margin=0.004, scale_to_bounds=False)
    bpy.ops.uv.pack_islands(margin=0.004, rotate=True)
    bpy.ops.object.mode_set(mode='OBJECT')

    stem = os.path.splitext(out_glb)[0]
    img = bpy.data.images.new(os.path.basename(stem) + '_col', tex, tex, alpha=False)
    mats = {m for o in objs for m in o.data.materials if m}
    for mat in mats:
        nt = mat.node_tree
        t = nt.nodes.new('ShaderNodeTexImage'); t.image = img
        nt.nodes.active = t
    sc.cycles.samples = samples
    sc.render.bake.margin = margin
    bpy.ops.object.bake(type='DIFFUSE', pass_filter={'COLOR'}, use_clear=True)
    img.filepath_raw = stem + '_col.png'
    img.file_format = 'PNG'
    img.save()

    mat, nt, new, link = _nodes(os.path.basename(stem))
    t = new('ShaderNodeTexImage'); t.image = img
    bsdf = new('ShaderNodeBsdfPrincipled'); bsdf.inputs['Roughness'].default_value = 0.85
    link(t.outputs['Color'], bsdf.inputs['Base Color'])
    o = new('ShaderNodeOutputMaterial'); link(bsdf.outputs['BSDF'], o.inputs['Surface'])
    mat.use_backface_culling = not open_ok   # closed meshes export doubleSided false
    for ob in objs:
        ob.data.materials.clear()
        ob.data.materials.append(mat)
    for ob in list(objs) + list(keep):
        for name in ('grain', 'tone'):
            a = ob.data.attributes.get(name)
            if a:
                ob.data.attributes.remove(a)
    export(list(objs) + list(extra) + list(keep), out_glb, anim)
    print(f'[lib] texture {tex}px: {img.filepath_raw}')
    return img


_REST = {}   # object name -> (location, rotation, scale) when shared_clip() was called: its rest pose


def _pose(o):
    return (tuple(o.location), tuple(o.rotation_euler), tuple(o.scale))


def shared_clip(name, objs):
    """One action shared by several objects = one glTF clip that moves them all (Blender 5 slotted actions: each
    object gets its own slot in the same action; export(anim=True) exports per action). Call it before keying,
    with the objects in their rest pose: export checks that frame_start shows that same pose."""
    act = bpy.data.actions.new(name)
    for ob in objs:
        _REST[ob.name] = _pose(ob)
        ob.animation_data_create()
        ob.animation_data.action = act
    return act


def _check_rest(objs):
    """The glTF node keeps the pose of the frame Blender is on at export, and three.js shows that pose when no clip
    plays. So export from frame_start, and frame_start must be the rest pose, or the model jumps on play/stop."""
    sc = bpy.context.scene
    sc.frame_set(sc.frame_start)
    for o in objs:
        if o.name in _REST and any(abs(a - b) > 1e-4 for x, y in zip(_REST[o.name], _pose(o)) for a, b in zip(x, y)):
            raise SystemExit(f'[lib] {o.name}: frame {sc.frame_start} is not its rest pose {_REST[o.name]}, got {_pose(o)}. '
                             f'Key offset 0 at frame {sc.frame_start} (e.g. a sine that is 0 there).')


def export(objs, out_glb, anim=False):
    if anim:
        _check_rest(objs)
    _select(objs)
    kw = dict(filepath=out_glb, export_format='GLB', use_selection=True, export_yup=True, export_apply=True,
              export_image_format='JPEG', export_jpeg_quality=90, export_extras=False, export_animations=anim)
    if anim:
        kw.update(export_animation_mode='ACTIONS', export_force_sampling=True, export_frame_range=True)
    bpy.ops.export_scene.gltf(**kw)
    tris = sum(len(p.vertices) - 2 for ob in objs if ob.type == 'MESH' for p in ob.data.polygons)
    print(f'[lib] wrote {out_glb}: {tris} tris')


def staves(name, n, rz, z0, z1, mat, thick=0.025, gap=0.012, rows=10, cols=3, jitter=0.002, top_jit=0.006):
    """n curved boards around Z following radius profile rz(z) from z0 to z1 (barrel / tank walls), real gaps."""
    out = []
    for k in range(n):
        a0 = 2 * math.pi * k / n + gap / 2
        a1 = 2 * math.pi * (k + 1) / n - gap / 2
        dr = random.uniform(-jitter, jitter)
        zt = z1 + random.uniform(-top_jit, top_jit)
        bm = bmesh.new()
        O, I = [], []
        for i in range(rows):
            z = z0 + (zt - z0) * i / (rows - 1)
            r = rz(min(max(z, z0), z1)) + dr
            ro, ri = [], []
            for j in range(cols):
                a = a0 + (a1 - a0) * j / (cols - 1)
                ro.append(bm.verts.new((r * math.cos(a), r * math.sin(a), z)))
                ri.append(bm.verts.new(((r - thick) * math.cos(a), (r - thick) * math.sin(a), z)))
            O.append(ro); I.append(ri)
        for i in range(rows - 1):
            for j in range(cols - 1):
                bm.faces.new((O[i][j], O[i][j + 1], O[i + 1][j + 1], O[i + 1][j]))
                bm.faces.new((I[i][j], I[i + 1][j], I[i + 1][j + 1], I[i][j + 1]))
            for j in (0, cols - 1):
                bm.faces.new((O[i][j], O[i + 1][j], I[i + 1][j], I[i][j]))
        for i in (0, rows - 1):
            for j in range(cols - 1):
                bm.faces.new((O[i][j], I[i][j], I[i][j + 1], O[i][j + 1]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        for f in bm.faces:
            f.smooth = True
        ob = mesh_obj(f'{name}{k}', bm, mat)
        tag(ob, (2, 0, 1))
        out.append(ob)
    return out


def hoop(name, rz, z, h, mat, proud=0.012, segs=32):
    """Iron band hugging a stave wall: inner face 3 mm inside the wall, outer face `proud` outside it."""
    zb, zt = z - h / 2, z + h / 2
    rb, rt = rz(zb), rz(zt)
    c = 0.003
    prof = [(rb - 0.003, zb), (rb + proud - c, zb), (rb + proud, zb + c), (rt + proud, zt - c), (rt + proud - c, zt), (rt - 0.003, zt)]
    return lathe(name, prof, mat=mat, segs=segs)


def foliage(name, dark, mid, light, cells=6.0, ao_dist=1.2, shade='#3A3648', top=0.75, under=0.6, broad=0.7):
    """Painted leaves: a broad tonal drift, small leaf clusters (Voronoi, darker toward each cluster's rim), a light
    top and a cool violet underside from the normal, deep shadow between puffs (AO)."""
    mat, nt, new, link = _nodes(name)
    gr = new('ShaderNodeAttribute'); gr.attribute_type = 'GEOMETRY'; gr.attribute_name = 'grain'
    bn = new('ShaderNodeTexNoise'); bn.inputs['Scale'].default_value = broad; bn.inputs['Detail'].default_value = 2
    link(gr.outputs['Vector'], bn.inputs['Vector'])
    base = _ramp(nt, [(0.35, dark), (0.65, mid)])
    link(bn.outputs['Fac'], base.inputs['Fac'])
    vo = new('ShaderNodeTexVoronoi'); vo.inputs['Scale'].default_value = cells; vo.inputs['Randomness'].default_value = 0.9
    link(gr.outputs['Vector'], vo.inputs['Vector'])
    cl = new('ShaderNodeMapRange'); cl.inputs['From Min'].default_value = 0.15; cl.inputs['From Max'].default_value = 0.75
    cl.inputs['To Max'].default_value = 0.85
    link(vo.outputs['Distance'], cl.inputs['Value'])
    col = _mix(nt, base.outputs['Color'], lin(dark), cl.outputs['Result'])     # each cluster darker toward its rim
    tint = new('ShaderNodeMapRange'); tint.inputs['To Max'].default_value = 0.25
    link(vo.outputs['Color'], tint.inputs['Value'])
    col = _mix(nt, col, lin(light), tint.outputs['Result'])                    # and its own tone
    geo = new('ShaderNodeNewGeometry')
    sep = new('ShaderNodeSeparateXYZ'); link(geo.outputs['Normal'], sep.inputs['Vector'])
    up = new('ShaderNodeMapRange'); up.inputs['From Min'].default_value = 0.0; up.inputs['From Max'].default_value = 1.0
    up.inputs['To Max'].default_value = top
    link(sep.outputs['Z'], up.inputs['Value'])
    col = _mix(nt, col, lin(light), up.outputs['Result'])
    dn = new('ShaderNodeMapRange'); dn.inputs['From Min'].default_value = 0.0; dn.inputs['From Max'].default_value = -1.0
    dn.inputs['To Max'].default_value = under
    link(sep.outputs['Z'], dn.inputs['Value'])
    col = _mix(nt, col, lin(shade), dn.outputs['Result'])
    _finish_mat(nt, col, ao_dist, '#2A2636', light, 0.0, 0.95)
    return mat


def far_copy(ob, name, ratio):
    """A decimated copy for distance (UVs kept, so it shares the baked texture). Decimation can pull vertices
    below the ground plane, so they are clamped back to z = 0."""
    me = ob.data.copy()
    cp = bpy.data.objects.new(name, me); bpy.context.collection.objects.link(cp)
    cp.matrix_world = ob.matrix_world
    d = cp.modifiers.new('dec', 'DECIMATE'); d.ratio = ratio; d.use_collapse_triangulate = True
    apply_mods(cp)
    ground(cp)
    cp.data.materials.clear(); cp.data.materials.append(ob.data.materials[0])
    print(f'[lib] {name}: {len(cp.data.polygons)} faces')
    return cp


# ---------------------------------------------------------------- levels of detail from a master
def _tris(ob):
    return sum(len(p.vertices) - 2 for p in ob.data.polygons)


def _decimated(master, name, tris):
    cp = bpy.data.objects.new(name, master.data.copy()); bpy.context.collection.objects.link(cp)
    cp.matrix_world = master.matrix_world
    r = min(1.0, tris / max(1, _tris(master)))
    if r < 1.0:
        d = cp.modifiers.new('dec', 'DECIMATE'); d.ratio = r; d.use_collapse_triangulate = True
        apply_mods(cp)
    ground(cp)
    return cp


def _lod_material(name, base_img, normal_img):
    mat, nt, new, link = _nodes(name)
    t = new('ShaderNodeTexImage'); t.image = base_img
    bsdf = new('ShaderNodeBsdfPrincipled'); bsdf.inputs['Roughness'].default_value = 0.85
    link(t.outputs['Color'], bsdf.inputs['Base Color'])
    n = new('ShaderNodeTexImage'); n.image = normal_img; n.image.colorspace_settings.name = 'Non-Color'
    nm = new('ShaderNodeNormalMap'); link(n.outputs['Color'], nm.inputs['Color']); link(nm.outputs['Normal'], bsdf.inputs['Normal'])
    o = new('ShaderNodeOutputMaterial'); link(bsdf.outputs['BSDF'], o.inputs['Surface'])
    return mat, n


def _dilate(px, passes=8):
    """Spread the colour of opaque pixels into transparent neighbours, so mipmaps of a cutout do not fade to a dark halo."""
    import numpy as np
    rgb, a = px[..., :3].copy(), px[..., 3] > 0.5
    for _ in range(passes):
        acc = np.zeros_like(rgb); cnt = np.zeros(a.shape, np.float32)
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            m = np.roll(a, (dy, dx), (0, 1)); acc += np.roll(rgb, (dy, dx), (0, 1)) * m[..., None]; cnt += m
        grow = ~a & (cnt > 0)
        rgb[grow] = acc[grow] / cnt[grow][:, None]; a = a | grow
    px[..., :3] = rgb
    return px


def _cards(master, name, n, tex, samples, keep=()):
    """n vertical cards through the model's centre, every 180/n degrees, each with an unlit cutout render of the
    master seen square-on, packed side by side in one image."""
    import numpy as np
    sc = bpy.context.scene
    pts = [master.matrix_world @ v.co for v in master.data.vertices] + [k.matrix_world @ v.co for k in keep for v in k.data.vertices]
    cx = sum(p.x for p in pts) / len(pts); cy = sum(p.y for p in pts) / len(pts)
    top = max(p.z for p in pts)
    # unlit: every material shows its base colour (the baked atlas) as emission; glass keeps its own emission
    swaps = []
    for ob in [master] + list(keep):
        for slot in ob.material_slots:
            m = slot.material
            tex_node = next((nd for nd in m.node_tree.nodes if nd.type == 'TEX_IMAGE'), None) if m and m.use_nodes else None
            if tex_node is None:
                continue
            u, nt, new, link = _nodes(m.name + '_unlit')
            t = new('ShaderNodeTexImage'); t.image = tex_node.image
            e = new('ShaderNodeEmission'); link(t.outputs['Color'], e.inputs['Color'])
            o = new('ShaderNodeOutputMaterial'); link(e.outputs['Emission'], o.inputs['Surface'])
            swaps.append((slot, m)); slot.material = u
    old = dict(view=sc.view_settings.view_transform, look=sc.view_settings.look, film=sc.render.film_transparent,
               rx=sc.render.resolution_x, ry=sc.render.resolution_y, samples=sc.cycles.samples, world=sc.world, cam=sc.camera)
    sc.view_settings.view_transform = 'Standard'; sc.view_settings.look = 'None'
    sc.render.film_transparent = True; sc.render.resolution_x = sc.render.resolution_y = tex; sc.cycles.samples = samples
    w = bpy.data.worlds.new('cards_black'); w.use_nodes = True; w.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.0; sc.world = w
    cam_d = bpy.data.cameras.new('cards_cam'); cam_d.type = 'ORTHO'
    cam = bpy.data.objects.new('cards_cam', cam_d); sc.collection.objects.link(cam); sc.camera = cam
    cols = math.ceil(math.sqrt(n)); rows = math.ceil(n / cols)   # a square sheet: square texels, power-of-two sides
    bm = bmesh.new(); uvl = bm.loops.layers.uv.new('UVMap'); tiles = []
    for k in range(n):
        yaw = math.pi * k / n
        u = Vector((math.cos(yaw), math.sin(yaw), 0)); nrm = Vector((-math.sin(yaw), math.cos(yaw), 0))  # k=0: u = +X, seen from -Y (front)
        us = [(p - Vector((cx, cy, 0))).dot(u) for p in pts]
        u0, u1 = min(us), max(us); w_, h_ = u1 - u0, top
        s = max(w_, h_) * 1.02; uc, zc = (u0 + u1) / 2, h_ / 2
        cam_d.ortho_scale = s
        centre = Vector((cx, cy, 0)) + u * uc + Vector((0, 0, zc))
        cam.location = centre - nrm * (s * 10); cam_d.clip_end = s * 30
        cam.rotation_euler = nrm.to_track_quat('-Z', 'Z').to_euler()
        path = bpy.path.abspath(f'//') or ''
        out = os.path.join(os.path.dirname(bpy.data.filepath) if bpy.data.filepath else os.path.expanduser('~/.cache'), f'.{name}_card{k}.png')
        sc.render.filepath = out
        bpy.ops.render.render(write_still=True)
        im = bpy.data.images.load(out); px = np.array(im.pixels[:], np.float32).reshape(tex, tex, 4); bpy.data.images.remove(im); os.remove(out)
        tiles.append(_dilate(px))
        # the quad: u in [u0, u1], z in [0, top]; its UVs are the part of tile k the model covers
        corners = [(u0, 0), (u1, 0), (u1, top), (u0, top)]
        vs = [bm.verts.new(Vector((cx, cy, 0)) + u * a + Vector((0, 0, z))) for a, z in corners]
        f = bm.faces.new(vs)
        for loop, (a, z) in zip(f.loops, corners):
            # tile k sits at column k % cols, row k // cols counted from the top (image rows run bottom-up)
            loop[uvl].uv = ((k % cols + 0.5 + (a - uc) / s) / cols, (rows - 1 - k // cols + 0.5 + (z - zc) / s) / rows)
    blank = np.zeros((tex, tex, 4), np.float32)
    grid = [tiles[r * cols:(r + 1) * cols] + [blank] * (cols - len(tiles[r * cols:(r + 1) * cols])) for r in range(rows)]
    sheet = np.concatenate([np.concatenate(row, axis=1) for row in reversed(grid)], axis=0)
    img = bpy.data.images.new(name + '_cards', tex * cols, tex * rows, alpha=True); img.pixels = sheet.ravel()
    img.alpha_mode = 'STRAIGHT'
    # restore
    for slot, m in swaps:
        slot.material = m
    sc.view_settings.view_transform = old['view']; sc.view_settings.look = old['look']; sc.render.film_transparent = old['film']
    sc.render.resolution_x, sc.render.resolution_y, sc.cycles.samples = old['rx'], old['ry'], old['samples']
    sc.world, sc.camera = old['world'], old['cam']
    bpy.data.objects.remove(cam); bpy.data.cameras.remove(cam_d); bpy.data.worlds.remove(w)
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    ob = bpy.data.objects.new(name, me); bpy.context.collection.objects.link(ob)
    return ob, img


def _card_material(name, img):
    """Cutout: the exporter writes alphaMode MASK (cutoff 0.5) for alpha fed through a Round node; double-sided."""
    mat, nt, new, link = _nodes(name)
    t = new('ShaderNodeTexImage'); t.image = img; t.interpolation = 'Linear'
    bsdf = new('ShaderNodeBsdfPrincipled'); bsdf.inputs['Roughness'].default_value = 0.9
    link(t.outputs['Color'], bsdf.inputs['Base Color'])
    rnd = new('ShaderNodeMath'); rnd.operation = 'ROUND'; link(t.outputs['Alpha'], rnd.inputs[0]); link(rnd.outputs[0], bsdf.inputs['Alpha'])
    o = new('ShaderNodeOutputMaterial'); link(bsdf.outputs['BSDF'], o.inputs['Surface'])
    mat.use_backface_culling = False
    return mat


def lods(master, out_glb, name, tris=(6000, 2500, 800), cards=3, card_tex=512, normal_tex=None, material=None,
         sockets=(), keep=(), samples=32):
    """Levels of detail from a baked master (call bake_export on it first). Writes ONE GLB with empties lod0..lodN
    under a root named `name` (Lion-Hawk [A-12], and easy to split for other engines):
      lod0..lod{len(tris)-1}: the master decimated to each triangle count, all sharing the master's baked texture and
        one normal map baked from the master onto lod0 (the master's detail, kept as shading);
      lod{len(tris)} (cards > 0): `cards` vertical crossed cards with an unlit cutout render of the master (alphaMode
        MASK, double-sided). cards=0 leaves them out.
    `material` names the levels' material (a Lion-Hawk registry id; the cards get `<material>_card`). `sockets` (empties
    from the master) move under lod0. `keep` (unbaked glass) goes into every mesh level unchanged and into the cards' render."""
    sc = bpy.context.scene
    mname = material or name
    if master.name == name:
        master.name = f'{name}_master'   # the root takes the model's name
    base_img = next(nd.image for nd in master.data.materials[0].node_tree.nodes if nd.type == 'TEX_IMAGE')
    levels = [_decimated(master, f'{name}_lod{k}', t) for k, t in enumerate(tris)]
    # normal map: master (high) -> lod0 (low), through the shared UVs
    size = max(master.dimensions)
    ntex = normal_tex or max(256, base_img.size[0] // 2)
    nimg = bpy.data.images.new(name + '_nrm', ntex, ntex, alpha=False); nimg.colorspace_settings.name = 'Non-Color'
    jpg = bpy.data.images.load(bpy.path.abspath(base_img.filepath_raw)); jpg.name = name + '_col'; jpg.pixels[0]  # load the data before re-pathing
    jpg.filepath_raw = os.path.splitext(out_glb)[0] + '_col.jpg'; jpg.file_format = 'JPEG'; jpg.save()
    mat, nnode = _lod_material(mname, jpg, nimg)
    # double-sided: decimating a joined prop can open small holes in the lower levels
    for ob in levels:
        ob.data.materials.clear(); ob.data.materials.append(mat)
    nt = mat.node_tree; nt.nodes.active = nnode
    _select([master, levels[0]], active=levels[0])
    b = sc.render.bake
    b.use_selected_to_active = True; b.cage_extrusion = size * 0.01; b.max_ray_distance = size * 0.05; b.margin = 8
    sc.cycles.samples = 1
    bpy.ops.object.bake(type='NORMAL', use_clear=True)
    b.use_selected_to_active = False
    nimg.filepath_raw = os.path.splitext(out_glb)[0] + '_nrm.png'; nimg.file_format = 'PNG'; nimg.save()
    for ob in levels:
        for a in ('grain', 'tone'):
            if ob.data.attributes.get(a):
                ob.data.attributes.remove(ob.data.attributes[a])
    meshes = list(levels)
    if cards:
        card, cimg = _cards(master, f'{name}_lod{len(levels)}', cards, card_tex, samples, keep)
        cimg.filepath_raw = os.path.splitext(out_glb)[0] + '_cards.png'; cimg.file_format = 'PNG'; cimg.save()
        card.data.materials.append(_card_material(mname + '_card', cimg))
        meshes.append(card)
    # hierarchy: root > lodK > mesh (+ glass copies, sockets under lod0)
    root = bpy.data.objects.new(name, None); sc.collection.objects.link(root)
    empties, extra = [], []
    for k, ob in enumerate(meshes):
        e = bpy.data.objects.new(f'lod{k}', None); sc.collection.objects.link(e); e.parent = root; empties.append(e)
        ob.parent = e
        if k < len(levels):
            for g in keep:
                cp = bpy.data.objects.new(f'{g.name}_lod{k}', g.data); sc.collection.objects.link(cp)
                cp.matrix_world = g.matrix_world.copy(); cp.parent = e; cp.matrix_parent_inverse = e.matrix_world.inverted(); extra.append(cp)
    for s in sockets:
        mw = s.matrix_world.copy(); s.parent = empties[0]; s.matrix_world = mw
    bpy.context.view_layer.update()
    _select([root] + empties + meshes + extra + list(sockets))
    bpy.ops.export_scene.gltf(filepath=out_glb, export_format='GLB', use_selection=True, export_yup=True, export_apply=True,
                              export_image_format='AUTO', export_image_quality=90, export_tangents=True, export_extras=False, export_animations=False)
    counts = [_tris(m) for m in meshes]
    print(f'[lib] wrote {out_glb}: {counts[0]} tris; levels ' + ', '.join(f'lod{k} {t}' for k, t in enumerate(counts)) +
          f' (master {_tris(master)})')
    return meshes


# ---------------------------------------------------------------- details: windows, panes, grooves, slots
# Cut into a finished skin with booleans. A cutter is a prism of a 2D outline laid in a frame on the surface
# (frame_at): u, v across the surface, w out of it. See references/details.md for the recipes.

def frame_at(origin, normal, along):
    """4x4 frame on a surface: u = `along` projected onto it, v = w x u, w = the outward normal."""
    w = Vector(normal).normalized()
    along = Vector(along)
    u = (along - w * along.dot(w)).normalized()
    m = Matrix((u, w.cross(u), w)).transposed().to_4x4()
    m.translation = Vector(origin)
    return m


def rrect(w, h, r, seg=8):
    """Rounded-rectangle outline (CCW, centred), w x h, corner radius r: a window or a hatch."""
    r = min(r, w / 2 - 1e-4, h / 2 - 1e-4)
    pts = []
    for cx, cy, a0 in ((w / 2 - r, h / 2 - r, 0), (-w / 2 + r, h / 2 - r, 90), (-w / 2 + r, -h / 2 + r, 180),
                       (w / 2 - r, -h / 2 + r, 270)):
        for k in range(seg + 1):
            a = (a0 + 90 * k / seg) * D2R
            pts.append(Vector((cx + r * math.cos(a), cy + r * math.sin(a))))
    return pts


def rounded_poly(pts, k=0.12, seg=4):
    """A 2D polygon (Vectors) with each corner rounded: a quadratic curve between points k along its two edges."""
    pts = [Vector(p) for p in pts]
    out, n = [], len(pts)
    for i in range(n):
        a, b, c = pts[i - 1], pts[i], pts[(i + 1) % n]
        p0, p2 = b.lerp(a, k), b.lerp(c, k)
        out += [p0 * (1 - t) ** 2 + b * 2 * t * (1 - t) + p2 * t * t for t in (j / seg for j in range(seg + 1))]
    return out


def ccw(outline):
    """The outline turned counter-clockwise (positive area), as grow and prism expect."""
    area = sum(a.x * b.y - b.x * a.y for a, b in zip(outline, outline[1:] + outline[:1]))
    return outline if area >= 0 else outline[::-1]


def grow(outline, d):
    """A CCW outline offset outward by d (negative: inward), corners kept sharp-ish."""
    out, n = [], len(outline)
    for i in range(n):
        a, b, c = outline[i - 1], outline[i], outline[(i + 1) % n]
        e1, e2 = (b - a).normalized(), (c - b).normalized()
        m = (Vector((e1.y, -e1.x)) + Vector((e2.y, -e2.x))).normalized()
        out.append(b + m * d / max(0.5, m.dot(Vector((e1.y, -e1.x)))))
    return out


def prism(name, outline, w0, w1, M, mats):
    """Closed prism of a 2D outline from w0 to w1 along frame M's w. The w0 cap gets mats[0], the walls and
    the w1 cap mats[1]: as a boolean cutter with material TRANSFER, the w0 cap becomes the window's glass and
    the walls its reveal."""
    bm = bmesh.new()
    lo = [bm.verts.new((p[0], p[1], w0)) for p in outline]
    hi = [bm.verts.new((p[0], p[1], w1)) for p in outline]
    n = len(outline)
    for i in range(n):
        bm.faces.new((lo[i], lo[(i + 1) % n], hi[(i + 1) % n], hi[i])).material_index = 1
    bm.faces.new(list(reversed(lo))).material_index = 0
    bm.faces.new(hi).material_index = 1
    bm.transform(M)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    ob = mesh_obj(name, bm)
    for m in mats:
        ob.data.materials.append(m)
    return tag(ob)


def ring_prism(name, outer, inner, w0, w1, M, mat):
    """Closed annulus between two outlines with the same point count, from w0 to w1: a frame round a window
    (w1 > 0, proud of the skin) or, subtracted, a groove (a panel line, a door outline)."""
    bm = bmesh.new()
    rings = [[bm.verts.new((p[0], p[1], w)) for p in pts] for pts, w in ((outer, w0), (outer, w1), (inner, w1), (inner, w0))]
    n = len(outer)
    for j in range(4):
        a, b = rings[j], rings[(j + 1) % 4]
        for i in range(n):
            bm.faces.new((a[i], a[(i + 1) % n], b[(i + 1) % n], b[i]))
    bm.transform(M)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return tag(mesh_obj(name, bm, mat))


def boolean(ob, cutters, name, op='DIFFERENCE'):
    """Apply every cutter to ob in one exact boolean (cutters' materials transferred), clean the cut line
    (merge doubles, dissolve degenerate faces), delete the cutters. Do all UNIONs before the DIFFERENCEs:
    a union after a cut can leave edges shared by 3 faces."""
    coll = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(coll)
    for c in cutters:
        for uc in list(c.users_collection):
            uc.objects.unlink(c)
        coll.objects.link(c)
    mod = ob.modifiers.new(name, 'BOOLEAN')
    mod.operation, mod.operand_type, mod.collection, mod.solver = op, 'COLLECTION', coll, 'EXACT'
    mod.material_mode = 'TRANSFER'
    apply_mods(ob)
    bm = bmesh.new(); bm.from_mesh(ob.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bmesh.ops.dissolve_degenerate(bm, dist=1e-5, edges=bm.edges[:])
    bm.to_mesh(ob.data); bm.free()
    for c in cutters:
        bpy.data.objects.remove(c)
    bpy.data.collections.remove(coll)
    return ob


def plane_fit(points, outward, along=(0, 1, 0), round_k=0.12):
    """The flat plane through 3D corner points (Newell's best fit), its normal turned to agree with `outward`
    (any vector pointing out of the skin there). Returns (M, outline, flat): the frame (origin = the corners'
    mean, w = normal), the corners rounded in M's (u, v) as a CCW outline, and how far the corners are off flat
    (m). Flat panes of glass on a curved skin start here."""
    P = [Vector(p) for p in points]
    n = Vector()
    for a, b in zip(P, P[1:] + P[:1]):
        n += Vector(((a.y - b.y) * (a.z + b.z), (a.z - b.z) * (a.x + b.x), (a.x - b.x) * (a.y + b.y)))
    if n.dot(Vector(outward)) < 0:
        n = -n
    M = frame_at(sum(P, Vector()) / len(P), n, along)
    loc = [M.inverted() @ p for p in P]
    outline = ccw(rounded_poly([Vector((q.x, q.y)) for q in loc], k=round_k))
    return M, outline, max(q.z for q in loc) - min(q.z for q in loc)


def flat_pane(name, M, outline, glass, seal, skin, frame=None, recess=0.01, border=0.025, proud=0.006):
    """A flat pane of glass set into a curved skin, as boolean pieces on plane_fit's frame:
      fill  -- UNION: a block under the plane, filling where the skin falls below it
      cap   -- DIFFERENCE: everything above the plane round the pane (the skin is flat there: a facet)
      glass -- DIFFERENCE: the opening, `recess` deep; its bottom face takes `glass`, its walls `seal`
      frame -- a separate ring `border` wide, `proud` above the facet, in `frame` (None: no frame)
    Union all fills first, then subtract caps and glass together:
        skin = boolean(skin, [p['fill'] for p in panes], 'fills', op='UNION')
        skin = boolean(skin, [p['cap'] for p in panes] + [p['glass'] for p in panes], 'cuts')
    Keep neighbouring facets apart (a skin strip between them) and off a mirror line, or the cut leaves edges
    shared by 3 faces."""
    facet = grow(outline, border)
    out = {'fill': prism(f'{name}_fill', facet, -0.3, 0, M, [skin, skin]),
           'cap': prism(f'{name}_cap', facet, 0, 0.5, M, [skin, skin]),
           'glass': prism(f'{name}_glass', outline, -recess, 0.4, M, [glass, seal])}
    if frame:
        out['frame'] = ring_prism(f'{name}_frame', grow(outline, border * 0.8), grow(outline, 0.003),
                                  -recess - 0.01, proud, M, frame)
    return out
