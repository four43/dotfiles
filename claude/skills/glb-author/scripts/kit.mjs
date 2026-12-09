// glb-author kit: build a GLB from code. Shapes come from three.js geometry or from a Forma script (m.forma); nodes,
// materials, skins and clips are written with glTF-Transform. Conventions: meters, +Y up, the model's front faces +Z,
// origin at bottom-center (a spec "frame" can declare another front/ground, see SKILL.md).
// Usage (from a <name>.model.mjs anywhere on disk):
//   import { model } from '/abs/path/to/glb-author/scripts/kit.mjs';
//   const m = model('cart');
//   m.part('bed', m.box(1.2, 0.2, 0.8), { at: [0, 0.5, 0], color: '#a0522d' });
//   await m.write('cart.glb');
import fs from 'node:fs';
import * as THREE from 'three';
import { mergeGeometries, mergeVertices, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Document, NodeIO, Logger } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRMaterialsUnlit } from '@gltf-transform/extensions';
import { dedup, prune } from '@gltf-transform/functions';
import { PNG } from 'pngjs';

export { THREE };
export const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const NAME = /^[A-Za-z0-9_-]+$/;
const D2R = Math.PI / 180;

const fail = msg => { throw new Error(`[kit] ${msg}`); };
const vec3 = (v, what) => {
  if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) fail(`${what} must be [x, y, z] numbers, got ${JSON.stringify(v)}`);
  return v;
};
const eulerQuat = deg => new THREE.Quaternion().setFromEuler(new THREE.Euler(deg[0] * D2R, deg[1] * D2R, deg[2] * D2R, 'XYZ'));

/** Make a PNG (Uint8Array) from a pixel function (u, v in 0..1, v=0 at top) => [r, g, b] or [r, g, b, a] (0-255). */
export function png(width, height, pixel) {
  const img = new PNG({ width, height });
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const c = pixel((x + 0.5) / width, (y + 0.5) / height, x, y), i = (y * width + x) * 4;
    img.data[i] = c[0]; img.data[i + 1] = c[1]; img.data[i + 2] = c[2]; img.data[i + 3] = c[3] ?? 255;
  }
  return new Uint8Array(PNG.sync.write(img));
}

// ---- Forma (forma-3d, pure-Rust WASM): lofts, booleans, bevels, subsurf for smooth solids ----
// Forma is Z-up. Its GLB export maps forma (x, y, z) -> kit (x, z, -y), so m.forma() returns kit-frame geometry
// and fp() writes a kit-frame point the way a Forma script wants it: kit (x, y, z) -> forma (x, -z, y).
let formaEngine;
const formaNum = n => { const t = (+n).toFixed(5); return t.includes('.') ? t.replace(/0+$/, '').replace(/\.$/, '') : t; };
export const fp = (x, y, z) => `(${formaNum(x)}, ${formaNum(-z)}, ${formaNum(y)})`;
// Box-projected UVs in meters, per face (so a face never smears across two projection planes). Keeps the
// geometry's own normals (Forma's smooth()/flat() choice).
function boxUV(g) {
  const out = g.index ? g.toNonIndexed() : g.clone(), P = out.attributes.position, uv = new Float32Array(P.count * 2);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
  for (let t = 0; t < P.count; t += 3) {
    a.fromBufferAttribute(P, t); b.fromBufferAttribute(P, t + 1); c.fromBufferAttribute(P, t + 2);
    n.subVectors(c, b).cross(b.clone().sub(a)).set(Math.abs(n.x), Math.abs(n.y), Math.abs(n.z));
    for (let k = 0; k < 3; k++) {
      const x = P.getX(t + k), y = P.getY(t + k), z = P.getZ(t + k);
      const [u, v] = n.x >= n.y && n.x >= n.z ? [z, y] : n.y >= n.z ? [x, z] : [x, y];
      uv[(t + k) * 2] = u; uv[(t + k) * 2 + 1] = v;
    }
  }
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  // the per-face split above triples the vertices; share again every corner whose position, normal and uv all match
  return mergeVertices(out, 1e-6);
}

// ---- Manifold (manifold-3d WASM): booleans that always return a closed, oriented solid ----
// Forma's own booleans fail strict on thin solids (8 mm trailing edges), mirrored lofts, thin shells and cutters whose
// vertices coincide with loft stations; Manifold handles all of those. Geometry goes in and comes out as three.js.
let manifoldWasm;
async function manifoldLib() {
  if (!manifoldWasm) {
    let Module; try { ({ default: Module } = await import('manifold-3d')); } catch { fail('manifold-3d is not installed: run `npm install` in the glb-author skill folder'); }
    manifoldWasm = await Module(); manifoldWasm.setup();
  }
  return manifoldWasm;
}
async function toManifold(geo, what) {
  const { Manifold, Mesh } = await manifoldLib();
  if (!geo?.isBufferGeometry) fail(`${what}: expected a shape (geometry), got ${geo}`);
  const g = new THREE.BufferGeometry(); g.setAttribute('position', geo.attributes.position.clone()); if (geo.index) g.setIndex(geo.index.clone());
  const w = mergeVertices(g, 1e-6); // weld by position only: UV/normal seams must not open the solid
  try { return new Manifold(new Mesh({ numProp: 3, vertProperties: new Float32Array(w.attributes.position.array), triVerts: new Uint32Array(w.index.array) })); }
  catch (e) { fail(`${what} is not a closed solid (${e.message ?? e}); booleans need watertight input: a Forma part, a kit box/cyl/sphere/lathe/extrude, or an earlier csg result`); }
}
// Manifold -> raw three geometry (positions + index only)
function rawFromManifold(mf) {
  const mesh = mf.getMesh(), g = new THREE.BufferGeometry();
  const P = mesh.vertProperties, n = mesh.numProp, pos = new Float32Array((P.length / n) * 3);
  for (let i = 0, j = 0; i < P.length; i += n, j += 3) { pos[j] = P[i]; pos[j + 1] = P[i + 1]; pos[j + 2] = P[i + 2]; }
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setIndex(Array.from(mesh.triVerts));
  return g;
}
// normals creased at `smooth` degrees over the WHOLE geometry (0 = faceted), then meter UVs, corners shared again.
// Done once over all pieces, so a paint line between two pieces gets no shading seam.
function finish(g, smooth = 40) {
  let h = smooth > 0 ? toCreasedNormals(g, smooth * D2R) : g.toNonIndexed();
  if (smooth <= 0) h.computeVertexNormals();
  const out = boxUV(h); out.userData.ownNormals = true;
  return out;
}
const fromManifold = (mf, { smooth = 40 } = {}) => finish(rawFromManifold(mf), smooth);
const linear = c => { const k = new THREE.Color(c); return [k.r, k.g, k.b]; }; // '#hex' (sRGB) -> linear, what COLOR_0 wants
function withColor(geo, color) {
  const g = geo.clone(), [r, gg, b] = linear(color), n = g.attributes.position.count, col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = r; col[i * 3 + 1] = gg; col[i * 3 + 2] = b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
function dropDegenerate(g) { // zero-area triangles (e.g. a lathe point at radius 0) break flat normals
  const P = g.attributes.position, a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const area = (i, j, k) => { a.fromBufferAttribute(P, i); b.fromBufferAttribute(P, j); c.fromBufferAttribute(P, k); return b.sub(a).cross(c.sub(a)).lengthSq(); };
  if (g.index) { const I = g.index.array, keep = []; for (let t = 0; t < I.length; t += 3) if (area(I[t], I[t + 1], I[t + 2]) > 1e-14) keep.push(I[t], I[t + 1], I[t + 2]); if (keep.length < I.length) g.setIndex(keep); return g; }
  const keepTri = []; for (let t = 0; t < P.count; t += 3) if (area(t, t + 1, t + 2) > 1e-14) keepTri.push(t);
  if (keepTri.length * 3 === P.count) return g;
  const out = new THREE.BufferGeometry();
  for (const [k, attr] of Object.entries(g.attributes)) { const n = attr.itemSize, arr = new attr.array.constructor(keepTri.length * 3 * n); keepTri.forEach((t, j) => arr.set(attr.array.subarray(t * n, (t + 3) * n), j * 3 * n)); out.setAttribute(k, new THREE.BufferAttribute(arr, n, attr.normalized)); }
  return out;
}
// pieces [{ geo, color }] -> one geometry with COLOR_0; normals are recomputed across all pieces (see finish)
function combinePieces(pieces, what, smooth = 40) {
  const gs = pieces.map(({ geo, color }, i) => {
    if (!geo?.isBufferGeometry) fail(`${what}: piece ${i} has no geometry`);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', geo.attributes.position.clone()); if (geo.index) g.setIndex(geo.index.clone());
    return withColor(dropDegenerate(g.index ? g.toNonIndexed() : g), color ?? '#ffffff');
  });
  const out = finish(mergeGeometries(gs) || fail(`${what}: pieces could not be merged`), smooth);
  out.userData.vertexColors = true;
  return out;
}

export function model(name, { flat = true } = {}) {
  if (!NAME.test(name)) fail(`model name "${name}" must match ${NAME}`);
  const doc = new Document().setLogger(new Logger(Logger.Verbosity.WARN));
  const buffer = doc.createBuffer();
  const root = doc.createNode(name);
  const scene = doc.createScene('Scene').addChild(root); // not `name`: three.js would rename the root to name_1
  const nodes = new Map([[name, root]]);
  const bones = new Set();
  const materials = new Map();
  const acc = (type, array) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);

  const nodeOf = ref => {
    if (ref == null) return root;
    if (typeof ref !== 'string') return ref;
    return nodes.get(ref) || fail(`no node named "${ref}". Known: ${[...nodes.keys()].join(', ')}`);
  };
  const worldMatrix = node => new THREE.Matrix4().fromArray(node.getWorldMatrix());

  function newNode(nm, { parent, at, world, rot, scale, extras } = {}) {
    if (!NAME.test(nm)) fail(`name "${nm}" must match ${NAME} (three.js renames anything else, so getObjectByName and clips break)`);
    if (nm === name) fail(`"${nm}" is the model's own name (its root node): give the part another name, e.g. "${nm}_body"`);
    if (nodes.has(nm)) fail(`duplicate name "${nm}"`);
    const p = nodeOf(parent), n = doc.createNode(nm);
    p.addChild(n);
    if (at && world) fail(`${nm}: give either at (parent-local) or world, not both`);
    if (at) n.setTranslation(vec3(at, `${nm}.at`));
    if (world) n.setTranslation(new THREE.Vector3(...vec3(world, `${nm}.world`)).applyMatrix4(worldMatrix(p).invert()).toArray());
    if (rot) n.setRotation(eulerQuat(vec3(rot, `${nm}.rot`)).toArray());
    if (scale) n.setScale(typeof scale === 'number' ? [scale, scale, scale] : vec3(scale, `${nm}.scale`));
    if (extras) n.setExtras(extras);
    nodes.set(nm, n);
    return n;
  }

  function material(nm, { color = '#ffffff', roughness = 0.85, metalness = 0, map, opacity = 1, unlit = false, doubleSided = false } = {}) {
    const key = nm ?? JSON.stringify({ color, roughness, metalness, opacity, unlit, doubleSided, map: map?.getName?.() });
    if (materials.has(key)) return materials.get(key);
    const c = new THREE.Color(color); // hex/CSS is sRGB; THREE.Color stores linear, which is what glTF factors want
    const mat = doc.createMaterial(nm ?? `mat_${c.getHexString()}${map ? '_' + (map.getName() || 'tex') : ''}`)
      .setBaseColorFactor([c.r, c.g, c.b, opacity]).setRoughnessFactor(roughness).setMetallicFactor(metalness)
      .setDoubleSided(doubleSided);
    if (opacity < 1) mat.setAlphaMode('BLEND');
    if (map) mat.setBaseColorTexture(map);
    if (unlit) mat.setExtension('KHR_materials_unlit', doc.createExtension(KHRMaterialsUnlit).createUnlit());
    materials.set(key, mat);
    return mat;
  }

  function texture(nm, { image, file, width = 64, height = 64, pixel } = {}) {
    const bytes = image ?? (file ? new Uint8Array(fs.readFileSync(file)) : png(width, height, pixel));
    return doc.createTexture(nm).setImage(bytes).setMimeType('image/png');
  }

  // three geometry (already placed) -> glTF primitive

  function primitive(geo, mat, skinData, isFlat = flat) {
    // Forma/Manifold solids keep their sliver triangles: they carry their own normals, and dropping one opens a T-junction
    const keepSlivers = geo.userData?.ownNormals && !isFlat;
    let g = geo.index && isFlat ? geo.toNonIndexed() : geo.clone();
    if (!keepSlivers) g = dropDegenerate(g);
    if (isFlat || !g.attributes.normal) { g.deleteAttribute('normal'); g.computeVertexNormals(); }
    const prim = doc.createPrimitive().setMaterial(mat)
      .setAttribute('POSITION', acc('VEC3', new Float32Array(g.attributes.position.array)))
      .setAttribute('NORMAL', acc('VEC3', new Float32Array(g.attributes.normal.array)));
    if (g.attributes.uv) prim.setAttribute('TEXCOORD_0', acc('VEC2', new Float32Array(g.attributes.uv.array)));
    if (g.attributes.color) prim.setAttribute('COLOR_0', acc('VEC3', new Float32Array(g.attributes.color.array)));
    if (g.index) prim.setIndices(acc('SCALAR', g.attributes.position.count > 65535 ? new Uint32Array(g.index.array) : new Uint16Array(g.index.array)));
    if (skinData) {
      const { joints, weights } = skinData(g.attributes.position);
      prim.setAttribute('JOINTS_0', acc('VEC4', joints)).setAttribute('WEIGHTS_0', acc('VEC4', weights));
    }
    return prim;
  }

  // anchor: which point of the shape's bounding box sits at the node origin (the pivot); 'none' = leave the shape where it is
  function placeGeometry(geo, { anchor = 'center', offset, geoRot } = {}) {
    const g = geo.clone();
    if (geoRot) g.applyQuaternion(eulerQuat(vec3(geoRot, 'geoRot')));
    if (anchor === 'none') { if (offset) g.translate(...vec3(offset, 'offset')); return g; }
    g.computeBoundingBox();
    const b = g.boundingBox, c = b.getCenter(new THREE.Vector3());
    const ax = { center: [c.x, c.y, c.z], bottom: [c.x, b.min.y, c.z], top: [c.x, b.max.y, c.z],
      back: [c.x, c.y, b.min.z], front: [c.x, c.y, b.max.z], left: [b.min.x, c.y, c.z], right: [b.max.x, c.y, c.z] }[anchor];
    if (!ax) fail(`anchor "${anchor}" must be center|bottom|top|front|back|left|right|none|world`);
    g.translate(-ax[0], -ax[1], -ax[2]);
    if (offset) g.translate(...vec3(offset, 'offset'));
    return g;
  }

  // World-scale UVs: 1 UV unit = 1 m on every surface, so texels are square and the same size on every part.
  // three.js's own layout (each face / wall squeezed into 0..1) is kept as `uvFit` for part(..., { uv: 'fit' }).
  function worldUV(g) {
    const uv = g.attributes.uv, p = g.parameters, idx = g.index.array;
    g.setAttribute('uvFit', uv.clone());
    const scaleGroup = (mat, su, sv) => { const seen = new Set();
      for (const gr of g.groups) if (gr.materialIndex === mat) for (let k = gr.start; k < gr.start + gr.count; k++) { const i = idx[k]; if (!seen.has(i)) { seen.add(i); uv.setXY(i, uv.getX(i) * su, uv.getY(i) * sv); } } };
    if (g.type === 'BoxGeometry') // material order +x -x +y -y +z -z; side faces run u along z (x faces) or x
      [[p.depth, p.height], [p.depth, p.height], [p.width, p.depth], [p.width, p.depth], [p.width, p.height], [p.width, p.height]].forEach(([su, sv], f) => scaleGroup(f, su, sv));
    else if (g.type === 'CylinderGeometry' || g.type === 'ConeGeometry') { // wall at its mean circumference; caps are disks of diameter 2r
      const rT = p.radiusTop ?? 0, rB = p.radiusBottom ?? p.radius; // ConeGeometry only has `radius`
      scaleGroup(0, (rT + rB) / 2 * p.thetaLength, Math.hypot(p.height, rB - rT));
      scaleGroup(1, 2 * rT, 2 * rT); scaleGroup(2, 2 * rB, 2 * rB);
    }
    else if (g.type === 'SphereGeometry') for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * p.radius * p.phiLength, uv.getY(i) * p.radius * p.thetaLength);
    else if (g.type === 'TorusGeometry') for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * p.radius * p.arc, uv.getY(i) * 2 * Math.PI * p.tube);
    else if (g.type === 'LatheGeometry') { // v = arc length along the profile (three spaces it evenly per point); u at the mean radius
      const pts = p.points, arc = [0]; for (let j = 1; j < pts.length; j++) arc.push(arc[j - 1] + pts[j].distanceTo(pts[j - 1]));
      const rMean = pts.reduce((s, q, j) => s + (j ? (q.x + pts[j - 1].x) / 2 * (arc[j] - arc[j - 1]) : 0), 0) / (arc.at(-1) || 1);
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * rMean * p.phiLength, arc[i % pts.length]);
    }
    uv.needsUpdate = true;
    return g;
  }

  // per-part UV choice: uv 'fit' = three.js 0..1 per face (decals); uvScale = UV units per meter (a texture repeats every 1/uvScale m)
  function chooseUV(nm, g, { uv = 'meters', uvScale = 1 } = {}) {
    if (!['meters', 'fit'].includes(uv)) fail(`${nm}: uv "${uv}" must be 'meters' or 'fit'`);
    if (uv === 'fit') { if (!g.attributes.uvFit) fail(`${nm}: uv 'fit' needs box/cyl/cone/sphere/torus/lathe (extrude, wedge and Forma UVs are always meters)`); g.setAttribute('uv', g.attributes.uvFit); }
    else if (uvScale !== 1) { const a = g.attributes.uv.clone(); for (let i = 0; i < a.count; i++) a.setXY(i, a.getX(i) * uvScale, a.getY(i) * uvScale); g.setAttribute('uv', a); }
    g.deleteAttribute('uvFit');
    return g;
  }

  const matFor = o => o.material ?? material(null, { color: o.color, map: o.map, roughness: o.roughness, metalness: o.metalness, opacity: o.opacity, unlit: o.unlit, doubleSided: o.doubleSided });

  const api = {
    doc, root, scene, THREE,
    // ---- shapes (three.js geometry, centered on the origin; part() moves them by anchor) ----
    // UVs are in meters (see worldUV); extrude and wedge come that way from three.js
    box: (w, h, d, seg = [1, 1, 1]) => worldUV(new THREE.BoxGeometry(w, h, d, ...seg)),
    cyl: (rTop, rBottom, h, sides = 8, hSeg = 1) => worldUV(new THREE.CylinderGeometry(rTop, rBottom, h, sides, hSeg)),
    cone: (r, h, sides = 8) => worldUV(new THREE.ConeGeometry(r, h, sides)),
    sphere: (r, w = 8, h = 6) => worldUV(new THREE.SphereGeometry(r, w, h)),
    torus: (r, tube, radial = 6, tubular = 12, arcDeg = 360) => worldUV(new THREE.TorusGeometry(r, tube, radial, tubular, arcDeg * D2R)),
    // profile: [[radius, y], ...] bottom to top, spun around +Y
    lathe: (profile, sides = 8) => worldUV(new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), sides)),
    // outline: [[x, y], ...] in the XY plane, extruded `depth` along +Z
    extrude: (outline, depth, bevel = 0) => new THREE.ExtrudeGeometry(new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y))), { depth, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 1 }),
    wedge: (w, h, d) => { // ramp: full height at +Z, zero height at -Z
      const g = new THREE.ExtrudeGeometry(new THREE.Shape([new THREE.Vector2(-d / 2, 0), new THREE.Vector2(d / 2, 0), new THREE.Vector2(-d / 2, h)]), { depth: w, bevelEnabled: false });
      return g.rotateY(Math.PI / 2).translate(-w / 2, -h / 2, 0);
    },

    /**
     * Run a Forma-Pipe script (see SKILL.md "Smooth shapes with Forma") and return { partName: geometry } for every
     * named part (names starting with _ are Forma-local helpers and are not returned). Geometry is in the KIT frame
     * at the coordinates the script built it, with meter UVs and Forma's normals; place it with
     * m.part(name, shapes.x, { anchor: 'world' }) so it stays where it was built, or with any other anchor.
     * Write kit-frame points into the script with fp(x, y, z). strict (default) rejects non-watertight results.
     */
    async forma(script, { strict = true } = {}) {
      if (typeof script !== 'string' || !script.trim()) fail('forma(script): script must be a non-empty Forma-Pipe string');
      if (!formaEngine) {
        let lib; try { lib = await import('forma-3d'); } catch { fail('forma-3d is not installed: run `npm install` in the glb-author skill folder'); }
        formaEngine = await lib.loadForma();
      }
      const session = formaEngine.createSession();
      let bytes;
      try { session.eval(script, { strict }); bytes = session.exportSceneBytes('glb'); }
      catch (e) {
        const hint = /non-manifold|watertight|invariant/i.test(e.message) ? ' (strict rejects non-watertight parts; booleans on thin or mirrored lofts are the usual cause: build the pieces as adjoining lofts instead)' : '';
        fail(`forma: ${e.message}${hint}`);
      }
      finally { session.free(); }
      const fdoc = await io.readBinary(bytes), out = {};
      for (const node of fdoc.getRoot().listNodes()) {
        const mesh = node.getMesh(); if (!mesh) continue;
        const M = new THREE.Matrix4().fromArray(node.getWorldMatrix()), geos = [];
        for (const prim of mesh.listPrimitives()) {
          const g = new THREE.BufferGeometry(), pos = prim.getAttribute('POSITION'), nrm = prim.getAttribute('NORMAL'), idx = prim.getIndices();
          g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos.getArray()), 3));
          if (nrm) g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nrm.getArray()), 3));
          if (idx) g.setIndex(Array.from(idx.getArray()));
          g.applyMatrix4(M);
          geos.push(g);
        }
        const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos);
        if (!merged.attributes.normal) merged.computeVertexNormals();
        const g = boxUV(merged);
        g.userData.ownNormals = true;
        out[node.getName()] = g;
      }
      return new Proxy(out, { get: (o, k) => (typeof k !== 'string' || k in o || k === 'then' ? o[k] : fail(`forma: no part "${k}". Parts: ${Object.keys(o).join(', ')} (names starting with _ are not exported)`)) });
    },

    /**
     * Boolean of two solids with Manifold (robust where Forma's booleans fail strict): op 'subtract' | 'intersect' |
     * 'union'. Inputs are kit or Forma geometry in the same (model) frame; the result keeps their coordinates.
     * opts.smooth: crease angle in degrees for the result's normals (default 40; 0 = faceted).
     */
    async csg(a, op, b, opts = {}) {
      if (!['subtract', 'intersect', 'union'].includes(op)) fail(`csg op "${op}" must be subtract | intersect | union`);
      const A = await toManifold(a, 'csg a'), B = await toManifold(b, 'csg b');
      const r = op === 'union' ? A.add(B) : A[op](B);
      if (r.isEmpty()) fail(`csg ${op}: the result is empty (the shapes don't overlap?)`);
      return fromManifold(r, opts);
    },

    /** Split a solid by a region solid: { inside: solid ∩ region, outside: solid − region }. Either may be null. */
    async split(geo, region, opts = {}) {
      const A = await toManifold(geo, 'split solid'), R = await toManifold(region, 'split region');
      const i = A.intersect(R), o = A.subtract(R);
      return { inside: i.isEmpty() ? null : fromManifold(i, opts), outside: o.isEmpty() ? null : fromManifold(o, opts) };
    },

    /**
     * Livery as vertex colours: split `geo` by each region in order (earlier regions win where they overlap) and return
     * ONE geometry with a COLOR_0 per piece. Paint lines are real mesh edges, the pieces tile the surface (flush, no
     * z-fighting) and the part needs one white material: one draw call. regions: [{ region: geometry, color: '#hex' }].
     * opts.base: colour of what no region covers (default '#ffffff'); opts.smooth as csg.
     */
    async paint(geo, regions, { base = '#ffffff', ...opts } = {}) {
      let rest = await toManifold(geo, 'paint solid');
      const pieces = [];
      for (const [i, r] of regions.entries()) {
        if (!r?.region) fail(`paint region ${i}: needs { region: geometry, color: '#hex' }`);
        const R = await toManifold(r.region, `paint region ${i}`), inside = rest.intersect(R);
        if (!inside.isEmpty()) { pieces.push({ geo: rawFromManifold(inside), color: r.color }); rest = rest.subtract(R); }
      }
      if (!rest.isEmpty()) pieces.push({ geo: rawFromManifold(rest), color: base });
      return combinePieces(pieces, 'paint', opts.smooth ?? 40);
    },

    /**
     * Join already-separate pieces (e.g. a Forma partition: body, belly, windows) into ONE vertex-coloured geometry:
     * [{ geo, color: '#hex' }]. Use for a part's livery when the pieces exist already; use paint() to cut them.
     * Normals are recomputed over the whole part with crease angle opts.smooth (default 40°), so paint lines don't shade.
     */
    combine: (pieces, { smooth = 40 } = {}) => combinePieces(pieces, 'combine', smooth),

    node: nodeOf,
    material, texture, png,

    /** Empty pivot node. Children and animation rotate around its origin. */
    group: (nm, o = {}) => newNode(nm, o),

    /** Empty attachment point. Found in three.js with getObjectByName(name); extras land in userData. */
    socket: (nm, o = {}) => newNode(nm, { ...o, extras: { socket: true, ...(o.extras || {}) } }),

    /**
     * Mesh part. The node origin is the pivot: place it with `at` (parent-local) or `world`, then `anchor` says which
     * side of the shape touches that pivot (e.g. a leg hanging from the hip: anchor 'top').
     * anchor 'world': the shape is already in model (world) coordinates, e.g. from m.forma(); it stays exactly there
     * and only the node moves to the pivot (an aileron built in place, hinged at its leading edge).
     * flat: true|false overrides the model's flat shading for this part (Forma shapes default to their own normals).
     * opts: parent, at | world, rot [deg], scale, anchor, offset, geoRot [deg, rotates the shape not the node],
     *       color '#hex' | material, map (texture), roughness, metalness, opacity, unlit, doubleSided, extras,
     *       uv 'meters' (default: 1 UV unit = 1 m, no stretch) | 'fit' (each face 0..1, for decals), uvScale (UV units per meter)
     */
    part(nm, geo, o = {}) {
      if (!geo?.isBufferGeometry) fail(`${nm}: second argument must be a shape (m.box(...), m.cyl(...), ...)`);
      const n = newNode(nm, o);
      const inWorld = o.anchor === 'world';
      const g = placeGeometry(geo, inWorld ? { ...o, anchor: 'none' } : o);
      if (inWorld) g.applyMatrix4(worldMatrix(n).invert());
      const isFlat = o.flat ?? (geo.userData?.ownNormals ? false : flat);
      return n.setMesh(doc.createMesh(nm).addPrimitive(primitive(chooseUV(nm, g, o), matFor(o), null, isFlat)));
    },

    /**
     * Bar from world point a to world point b (rails, struts, braces, axles). Node origin at a, so it pivots there.
     * opts: size (square side, default 0.04) or [w, d], round: true for a cylinder, sides, parent, color/material...
     */
    beam(nm, a, b, o = {}) {
      const A = new THREE.Vector3(...vec3(a, `${nm} a`)), B = new THREE.Vector3(...vec3(b, `${nm} b`)), dir = B.clone().sub(A), len = dir.length();
      if (len < 1e-6) fail(`beam ${nm}: a and b are the same point`);
      const [w, d] = Array.isArray(o.size) ? o.size : [o.size ?? 0.04, o.size ?? 0.04];
      const geo = o.round ? api.cyl(w / 2, w / 2, len, o.sides ?? 8) : api.box(w, len, d);
      const n = api.part(nm, geo, { ...o, world: a, anchor: 'bottom', rot: undefined, at: undefined });
      const qWorld = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
      const parentQ = new THREE.Quaternion(); worldMatrix(n.getParentNode()).decompose(new THREE.Vector3(), parentQ, new THREE.Vector3());
      n.setRotation(parentQ.invert().multiply(qWorld).toArray());
      return n;
    },

    /** Bone (joint) node. Same placement options as group(). */
    bone(nm, o = {}) { const n = newNode(nm, o); bones.add(nm); return n; },

    /**
     * One continuous skinned mesh bent by bones. `pieces` are [{ geo, world: [x,y,z], anchor, geoRot }] in the bind
     * (rest) pose, in WORLD space. Give shapes height segments where they should bend.
     * opts: bones: [names] (first = skeleton root), weights: 'smooth' | 'rigid' | (worldPos [x,y,z]) => { boneName: w },
     *       blend: meters of falloff for 'smooth' (default 0.15), color | material | map
     * The mesh node goes at the scene root with no transform, as glTF requires.
     */
    skinned(nm, pieces, o = {}) {
      if (!NAME.test(nm) || nodes.has(nm)) fail(`skinned name "${nm}" invalid or duplicate`);
      const bnames = o.bones || fail(`${nm}: opts.bones is required`);
      const joints = bnames.map(b => (bones.has(b) ? nodes.get(b) : fail(`${nm}: "${b}" is not a bone (make it with m.bone)`)));
      const geos = pieces.map((p, i) => chooseUV(`${nm} piece ${i}`, placeGeometry(p.geo, p), { uv: p.uv ?? o.uv, uvScale: p.uvScale ?? o.uvScale }).translate(...vec3(p.world ?? [0, 0, 0], `${nm} piece ${i}.world`)));
      const toFlat = g => (flat && g.index ? g.toNonIndexed() : g);
      const geo = mergeGeometries(geos.map(toFlat).map(g => { const c = g.clone(); for (const k of Object.keys(c.attributes)) if (!['position', 'normal', 'uv'].includes(k)) c.deleteAttribute(k); return c; }));
      if (!geo) fail(`${nm}: pieces could not be merged (mixed attributes?)`);
      const heads = joints.map(j => new THREE.Vector3().setFromMatrixPosition(worldMatrix(j)));
      // each bone is a segment from its head to the mean of its bone children's heads (leaf: extend 40% of parent link)
      const tails = joints.map((j, i) => {
        const kids = j.listChildren().filter(c => joints.includes(c));
        if (kids.length) return kids.reduce((s, c) => s.add(heads[joints.indexOf(c)]), new THREE.Vector3()).divideScalar(kids.length);
        const par = joints.find(p => p.listChildren().includes(j));
        const dir = par ? heads[i].clone().sub(heads[joints.indexOf(par)]).multiplyScalar(0.4) : new THREE.Vector3(0, 0.1, 0);
        return heads[i].clone().add(dir);
      });
      const segDist = (p, i) => new THREE.Line3(heads[i], tails[i]).closestPointToPoint(p, true, new THREE.Vector3()).distanceTo(p);
      const blend = o.blend ?? 0.15, mode = o.weights ?? 'smooth';
      const skinData = pos => {
        const J = new (joints.length > 255 ? Uint16Array : Uint8Array)(pos.count * 4), W = new Float32Array(pos.count * 4), p = new THREE.Vector3();
        for (let v = 0; v < pos.count; v++) {
          p.fromBufferAttribute(pos, v);
          let ws;
          if (typeof mode === 'function') ws = Object.entries(mode(p.toArray())).map(([b, w]) => [bnames.indexOf(b), w]);
          else {
            const d = joints.map((_, i) => [i, segDist(p, i)]).sort((a, b) => a[1] - b[1]);
            ws = mode === 'rigid' ? [[d[0][0], 1]] : d.slice(0, 4).map(([i, di]) => [i, Math.max(0, 1 - (di - d[0][1]) / blend)]);
          }
          ws = ws.filter(([i, w]) => i >= 0 && w > 1e-4).sort((a, b) => b[1] - a[1]).slice(0, 4);
          const sum = ws.reduce((s, [, w]) => s + w, 0);
          if (!(sum > 0)) fail(`${nm}: vertex ${v} at ${p.toArray().map(x => x.toFixed(2))} got no weight`);
          ws.forEach(([i, w], k) => { J[v * 4 + k] = i; W[v * 4 + k] = w / sum; }); // unused slots stay joint 0 / weight 0
        }
        return { joints: J, weights: W };
      };
      const ibm = new Float32Array(joints.length * 16);
      joints.forEach((j, i) => worldMatrix(j).invert().toArray(ibm, i * 16));
      const skin = doc.createSkin(`${nm}_skin`).setSkeleton(joints[0]).setInverseBindMatrices(acc('MAT4', ibm));
      joints.forEach(j => skin.addJoint(j));
      const n = doc.createNode(nm).setMesh(doc.createMesh(nm).addPrimitive(primitive(geo, matFor(o), skinData))).setSkin(skin);
      scene.addChild(n);
      nodes.set(nm, n);
      return n;
    },

    /**
     * Looping sine keys for clip(): amp [x,y,z] (deg for rot, meters for pos), phase 0..1 of a cycle, cycles = whole
     * waves per clip (2 = body bob twice per stride), abs = |sin| (a dip on every half-stride). Down a chain from
     * head to tail, phase -i*k makes the wave travel head -> tail.
     */
    wave: (amp, { phase = 0, keys, cycles = 1, abs = false, offset = [0, 0, 0] } = {}) => ({ wave: { amp: vec3(amp, 'wave amp'), phase, keys: keys ?? 8 * cycles, cycles, abs, offset } }),

    /**
     * Animation clip. tracks: { nodeName: { rot, pos, scale, interp } } where each channel is
     * [[time, [x, y, z]], ...] or m.wave(...). Values are OFFSETS from the node's rest pose:
     * rot = extra degrees (XYZ euler, in the node's own frame), pos = meters added, scale = multiplier.
     * opts: duration (s), loop (true => first and last key must match; the kit checks).
     */
    clip(nm, { duration, loop = false } = {}, tracks) {
      if (!NAME.test(nm)) fail(`clip name "${nm}" must match ${NAME}`);
      if (!(duration > 0)) fail(`clip ${nm}: duration (seconds) is required`);
      const anim = doc.createAnimation(nm).setExtras({ loop });
      for (const [target, chans] of Object.entries(tracks)) {
        const node = nodeOf(target);
        for (const [path, keysIn] of Object.entries(chans)) {
          if (path === 'interp') continue;
          if (!['rot', 'pos', 'scale'].includes(path)) fail(`clip ${nm} ${target}: channel "${path}" must be rot|pos|scale`);
          let keys = keysIn;
          if (keys?.wave) {
            const { amp, phase, keys: k, offset, cycles, abs } = keys.wave;
            if (!Number.isInteger(cycles) || cycles < 1) fail(`clip ${nm} ${target}: wave cycles must be a whole number so the loop closes`);
            keys = Array.from({ length: k + 1 }, (_, i) => {
              const raw = Math.sin(2 * Math.PI * (cycles * i / k + phase)), s = abs ? Math.abs(raw) : raw;
              return [duration * i / k, amp.map((a, j) => offset[j] + a * s)];
            });
          }
          if (!Array.isArray(keys) || keys.length < 2) fail(`clip ${nm} ${target}.${path}: need at least 2 keys [[t, [x,y,z]], ...]`);
          keys.forEach(([t, v], i) => { vec3(v, `clip ${nm} ${target}.${path}[${i}]`); if (!(t >= 0 && t <= duration + 1e-6)) fail(`clip ${nm} ${target}.${path}: key time ${t} outside 0..${duration}`); if (i && !(t > keys[i - 1][0])) fail(`clip ${nm} ${target}.${path}: key times must increase`); });
          if (loop) {
            const a = keys[0][1], b = keys[keys.length - 1][1];
            if (keys[0][0] !== 0 || Math.abs(keys[keys.length - 1][0] - duration) > 1e-6) fail(`clip ${nm} ${target}.${path}: a loop clip needs keys at t=0 and t=${duration}`);
            const same = path === 'rot' ? Math.abs(eulerQuat(a).dot(eulerQuat(b))) > 1 - 1e-9 : a.every((x, i) => Math.abs(x - b[i]) <= 1e-6); // 0 and 360 deg are the same pose
            if (!same) fail(`clip ${nm} ${target}.${path}: loop clip but first key ${JSON.stringify(a)} != last ${JSON.stringify(b)}`);
          }
          if (path === 'rot') { // split big turns: slerp takes the short way, so a 360 between two keys does nothing
            const out = [keys[0]];
            for (let i = 1; i < keys.length; i++) {
              const [t0, v0] = keys[i - 1], [t1, v1] = keys[i];
              const steps = Math.max(1, Math.ceil(Math.max(...v0.map((x, j) => Math.abs(v1[j] - x))) / 90)); // >=1 keeps held poses
              for (let s = 1; s <= steps; s++) out.push([t0 + (t1 - t0) * s / steps, v0.map((x, j) => x + (v1[j] - x) * s / steps)]);
            }
            keys = out;
          }
          const times = new Float32Array(keys.map(k => k[0]));
          let values;
          if (path === 'rot') {
            const rest = new THREE.Quaternion(...node.getRotation());
            const qs = keys.map(([, v]) => rest.clone().multiply(eulerQuat(v)));
            for (let i = 1; i < qs.length; i++) if (qs[i].dot(qs[i - 1]) < 0) qs[i].set(-qs[i].x, -qs[i].y, -qs[i].z, -qs[i].w);
            values = new Float32Array(qs.flatMap(q => q.toArray()));
          } else if (path === 'pos') {
            const r = node.getTranslation(); values = new Float32Array(keys.flatMap(([, v]) => v.map((x, j) => r[j] + x)));
          } else {
            const r = node.getScale(); values = new Float32Array(keys.flatMap(([, v]) => v.map((x, j) => r[j] * x)));
          }
          const sampler = doc.createAnimationSampler().setInput(acc('SCALAR', times))
            .setOutput(acc(path === 'rot' ? 'VEC4' : 'VEC3', values)).setInterpolation(chans.interp || 'LINEAR');
          anim.addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(node)
            .setTargetPath({ rot: 'rotation', pos: 'translation', scale: 'scale' }[path]).setSampler(sampler));
        }
      }
      return anim;
    },

    /** World position [x,y,z] of a node's origin in the rest pose. */
    worldOf: ref => new THREE.Vector3().setFromMatrixPosition(worldMatrix(nodeOf(ref))).toArray().map(v => +v.toFixed(4)),

    /** Clean up and write the GLB. prune keeps empty leaves so sockets survive. */
    async write(path) {
      if (!/\.glb$/.test(path)) fail(`write path must end in .glb: ${path}`);
      await doc.transform(dedup(), prune({ keepLeaves: true, keepAttributes: true }));
      await io.write(path, doc);
      let tris = 0;
      for (const n of doc.getRoot().listNodes()) for (const p of n.getMesh()?.listPrimitives() ?? []) tris += (p.getIndices()?.getCount() ?? p.getAttribute('POSITION').getCount()) / 3;
      console.log(`wrote ${path}: ${doc.getRoot().listNodes().length} nodes, ${doc.getRoot().listMeshes().length} meshes, ${tris} tris, ${doc.getRoot().listMaterials().length} materials, clips [${doc.getRoot().listAnimations().map(a => a.getName()).join(', ')}], ${fs.statSync(path).size} bytes`);
      return path;
    },
  };
  return api;
}
