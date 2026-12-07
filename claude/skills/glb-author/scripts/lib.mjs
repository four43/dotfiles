// Shared helpers for inspect.mjs / validate.mjs / look.mjs.
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

export { THREE };
await MeshoptDecoder.ready; await MeshoptEncoder.ready;
// reads (and writes) EXT_meshopt_compression files made by optimize.mjs --meshopt
export const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
export const NAME = /^[A-Za-z0-9_-]+$/;
export const f2 = v => (Math.abs(v) < 5e-4 ? 0 : +v.toFixed(3));
export const v3 = a => `(${a.map(f2).join(', ')})`;

export async function readDoc(file) { return io.read(file); }

/**
 * The model's frame from a spec's "frame": { front: '+z'|'-z'|'+x'|'-x', ground: y, origin: 'bottom-center'|'any' }.
 * Defaults are the skill's (and glTF's) convention: front +Z, ground y=0, origin bottom-center. A game with another
 * convention (an aircraft facing -Z with its origin at the centre of gravity) declares it here instead of fighting it.
 */
export const FRONTS = { '+z': 0, '-z': 180, '+x': 90, '-x': -90 }; // degrees about +Y that turn the model's front to +Z
export function frameOf(spec) {
  const f = spec?.frame ?? {}, errs = [];
  const front = f.front ?? '+z', ground = f.ground ?? 0, origin = f.origin ?? 'bottom-center';
  if (!(front in FRONTS)) errs.push(`frame.front "${front}" must be one of ${Object.keys(FRONTS).join(', ')}`);
  if (!Number.isFinite(ground)) errs.push(`frame.ground must be a number (the y the model stands on), got ${JSON.stringify(f.ground)}`);
  if (!['bottom-center', 'any'].includes(origin)) errs.push(`frame.origin "${origin}" must be bottom-center or any`);
  return { front, ground: Number.isFinite(ground) ? ground : 0, origin, turn: FRONTS[front] ?? 0, errs };
}

/** Spec next to the GLB: foo.glb -> foo.spec.json (or an explicit path). */
export function findSpec(file, explicit) {
  const p = explicit ?? path.join(path.dirname(file), path.basename(file, path.extname(file)) + '.spec.json');
  return fs.existsSync(p) ? { path: p, spec: JSON.parse(fs.readFileSync(p, 'utf8')) } : null;
}

export const wm = node => new THREE.Matrix4().fromArray(node.getWorldMatrix());

/** World-space bbox of one mesh node (rest pose), from accessor min/max. */
export function nodeBox(node) {
  const box = new THREE.Box3();
  const mesh = node.getMesh(); if (!mesh) return box;
  const m = node.getSkin() ? new THREE.Matrix4() : wm(node); // skinned verts are already in bind/world space
  for (const p of mesh.listPrimitives()) {
    const a = p.getAttribute('POSITION'); if (!a) continue;
    const v = new THREE.Vector3(), el = []; // every vertex: a rotated part's corner-transformed box would be too big
    for (let i = 0; i < a.getCount(); i++) box.expandByPoint(v.fromArray(a.getElement(i, el)).applyMatrix4(m));
  }
  return box;
}

export function sceneBox(doc) {
  const box = new THREE.Box3();
  for (const n of doc.getRoot().listNodes()) if (n.getMesh()) box.union(nodeBox(n));
  return box;
}

export function tris(prim) {
  if (prim.getMode() !== 4) return 0;
  return (prim.getIndices()?.getCount() ?? prim.getAttribute('POSITION').getCount()) / 3;
}

/** Triangles drawn: every mesh node counts, so 4 wheels sharing one mesh count 4 times. */
export function drawnTris(doc) {
  let t = 0; for (const n of doc.getRoot().listNodes()) for (const p of n.getMesh()?.listPrimitives() ?? []) t += tris(p); return t;
}

export const hex = f => '#' + new THREE.Color().setRGB(f[0], f[1], f[2]).getHexString();

/** Load into three.js in Node. Textures are stripped first (Node has no image decoder). */
export async function loadThree(file) {
  const doc = await io.read(file);
  for (const t of doc.getRoot().listTextures()) t.dispose();
  for (const e of doc.getRoot().listExtensionsUsed()) if (e.extensionName === 'EXT_meshopt_compression') e.dispose(); // already decoded on read
  const glb = await io.writeBinary(doc);
  const gltf = await new GLTFLoader().parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength), '');
  gltf.scene.updateMatrixWorld(true);
  return gltf;
}

/** World bbox of everything renderable in a posed three.js scene (skinned meshes use their bones). */
export function posedBox(scene) {
  const box = new THREE.Box3();
  scene.updateMatrixWorld(true);
  scene.traverse(o => {
    if (!o.isMesh) return;
    if (o.isSkinnedMesh) { o.skeleton.update(); o.computeBoundingBox(); box.union(o.boundingBox.clone().applyMatrix4(o.matrixWorld)); }
    else box.expandByObject(o, true); // precise: a rotated wheel's AABB-of-AABB would poke below ground
  });
  return box;
}

/** Closest names for "did you mean". */
export function nearest(name, names) {
  const d = (a, b) => { a = a.toLowerCase(); b = b.toLowerCase(); const m = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]); for (let j = 1; j <= b.length; j++) m[0][j] = j; for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return m[a.length][b.length]; };
  return names.map(n => [n, d(name, n)]).sort((a, b) => a[1] - b[1]).slice(0, 2).filter(([, s]) => s <= Math.max(3, name.length / 2)).map(([n]) => n);
}

/**
 * UV stretch of a triangle primitive: for each triangle, the singular values of its 3D -> UV map; stretch = max/min
 * (1 = squares stay squares, Infinity = the triangle collapses to a line in UV). Returns the area fraction above
 * `limit` and the worst value. Scale doesn't count: a part textured at half density is not stretched.
 */
export function uvStretch(prim, limit = 3) {
  const P = prim.getAttribute('POSITION'), U = prim.getAttribute('TEXCOORD_0'), I = prim.getIndices();
  const n = I ? I.getCount() : P.getCount(), idx = k => (I ? I.getScalar(k) : k);
  let total = 0, over = 0, worst = 1;
  for (let k = 0; k + 2 < n; k += 3) {
    const [a, b, c] = [idx(k), idx(k + 1), idx(k + 2)], p0 = P.getElement(a, []);
    const e1 = P.getElement(b, []).map((x, i) => x - p0[i]), e2 = P.getElement(c, []).map((x, i) => x - p0[i]);
    const l1 = Math.hypot(...e1), area2 = Math.hypot(e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]);
    if (area2 < 1e-12 || l1 < 1e-9) continue;
    const bx = (e1[0] * e2[0] + e1[1] * e2[1] + e1[2] * e2[2]) / l1, by = area2 / l1; // triangle flattened: (0,0) (l1,0) (bx,by)
    const q0 = U.getElement(a, []), q1 = U.getElement(b, []), q2 = U.getElement(c, []);
    const d1 = [q1[0] - q0[0], q1[1] - q0[1]], d2 = [q2[0] - q0[0], q2[1] - q0[1]];
    const J = [d1[0] / l1, (d2[0] - d1[0] * bx / l1) / by, d1[1] / l1, (d2[1] - d1[1] * bx / l1) / by];
    const E = J[0] ** 2 + J[2] ** 2, F = J[0] * J[1] + J[2] * J[3], G = J[1] ** 2 + J[3] ** 2, r = Math.hypot(E - G, 2 * F);
    const smax = Math.sqrt((E + G + r) / 2), smin = Math.sqrt(Math.max(0, (E + G - r) / 2));
    const s = smin > 1e-9 * smax ? smax / smin : Infinity;
    total += area2; if (s > limit) over += area2; worst = Math.max(worst, s);
  }
  return { over: total ? over / total : 0, worst };
}

/**
 * Z-fighting: faces of DIFFERENT meshes with different materials that lie in the same plane (within `tol` m),
 * face the same way and overlap. The GPU can't order them, so they flicker. Back-to-back faces (two lofts meeting
 * at a split station) face opposite ways and are skipped: one of them is always culled. Rest pose; skinned meshes
 * are skipped. Returns [{ a, b, area, at: [x,y,z] }] largest first.
 */
export function zFight(doc, { tol = 0.001 } = {}) {
  const T = []; let prim = 0;
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh(); if (!mesh || node.getSkin()) continue;
    const M = wm(node);
    for (const p of mesh.listPrimitives()) {
      if (p.getMode() !== 4) continue;
      const pos = p.getAttribute('POSITION'), idx = p.getIndices(), count = idx ? idx.getCount() : pos.getCount(), owner = { name: node.getName(), mat: p.getMaterial(), id: prim++ };
      const v = i => new THREE.Vector3().fromArray(pos.getElement(idx ? idx.getScalar(i) : i, [])).applyMatrix4(M);
      for (let t = 0; t + 2 < count; t += 3) {
        const a = v(t), b = v(t + 1), c = v(t + 2), n = b.clone().sub(a).cross(c.clone().sub(a)), len = n.length();
        if (len < 1e-10) continue;
        n.divideScalar(len);
        T.push({ owner, pts: [a, b, c], n, d: n.dot(a), area: len / 2 });
      }
    }
  }
  const key = (n, dq) => `${Math.round(n.x * 100)},${Math.round(n.y * 100)},${Math.round(n.z * 100)},${dq}`;
  const buckets = new Map();
  for (const t of T) { t.dq = Math.round(t.d / tol); const k = key(t.n, t.dq); if (!buckets.has(k)) buckets.set(k, []); buckets.get(k).push(t); }
  const flat = (t, e1, e2) => t.pts.map(p => [p.dot(e1), p.dot(e2)]);
  // separating-axis test on the 6 edge normals. Faces that only share an edge (a partition's seam on a gently curved
  // wall) project a fraction of a millimetre apart, so they must overlap by more than eps to count
  const overlaps = (P, Q, eps = 0.003) => {
    for (const tri of [P, Q]) for (let i = 0; i < 3; i++) {
      const [x1, y1] = tri[i], [x2, y2] = tri[(i + 1) % 3], ax = y1 - y2, ay = x2 - x1, L = Math.hypot(ax, ay);
      if (L < 1e-12) continue;
      const pr = pts => pts.map(([x, y]) => (x * ax + y * ay) / L), p = pr(P), q = pr(Q);
      if (Math.min(Math.max(...p), Math.max(...q)) - Math.max(Math.min(...p), Math.min(...q)) <= eps) return false;
    }
    return true;
  };
  const pairs = new Map();
  for (const t of T) for (const dd of [0, 1]) for (const u of buckets.get(key(t.n, t.dq + dd)) ?? []) {
    if (u.owner.id === t.owner.id || (dd === 0 && u.owner.id < t.owner.id) || u.owner.mat === t.owner.mat) continue;
    if (Math.abs(u.d - t.d) > tol || u.n.dot(t.n) < 0.99995) continue;
    const e1 = Math.abs(t.n.x) < 0.9 ? new THREE.Vector3(1, 0, 0).cross(t.n).normalize() : new THREE.Vector3(0, 1, 0).cross(t.n).normalize(), e2 = t.n.clone().cross(e1);
    if (!overlaps(flat(t, e1, e2), flat(u, e1, e2))) continue;
    const [a, b] = [t.owner.name, u.owner.name].sort(), k = `${a}|${b}`;
    const rec = pairs.get(k) ?? pairs.set(k, { a, b, area: 0, at: t.pts[0].toArray().map(x => +x.toFixed(2)) }).get(k);
    rec.area += Math.min(t.area, u.area);
  }
  return [...pairs.values()].sort((x, y) => y.area - x.area);
}

/**
 * Mesh-quality metrics for one primitive in WORLD space:
 *  slivers  'cap' triangles with a corner over `capDeg` (three nearly collinear points) on a CURVED surface: what
 *           booleans leave on cut lines; their shading sparkles. Caps inside flat faces and long thin 'needles' along
 *           sparse loft panels shade fine and are not counted
 *  tj       T-junctions: a vertex lying inside another triangle's open edge (hairline cracks; found from open edges)
 *  seams    edges whose two ends both have normals differing by `seamMin`-`seamMax` degrees: a visible shading LINE on a
 *           surface meant to be smooth (a real crease differs by more; identical normals and isolated points don't count)
 *  area, tris  for density
 */
export function meshQuality(prim, M, { capDeg = 177, seamMin = 2, seamMax = 15 } = {}) {
  const out = { tris: 0, area: 0, slivers: 0, tj: 0, seams: 0 };
  if (prim.getMode() !== 4) return out;
  const pos = prim.getAttribute('POSITION'), nrm = prim.getAttribute('NORMAL'), idx = prim.getIndices();
  const count = idx ? idx.getCount() : pos.getCount(), at = i => (idx ? idx.getScalar(i) : i);
  const P = [], N3 = new THREE.Matrix3().getNormalMatrix(M);
  for (let i = 0; i < pos.getCount(); i++) P.push(new THREE.Vector3().fromArray(pos.getElement(i, [])).applyMatrix4(M));
  const q = v => `${Math.round(v.x * 1e4)},${Math.round(v.y * 1e4)},${Math.round(v.z * 1e4)}`; // 0.1 mm weld
  const weld = new Map(), wid = P.map(p => { const k = q(p); if (!weld.has(k)) weld.set(k, weld.size); return weld.get(k); });
  const edges = new Map(), cos = Math.cos(capDeg * Math.PI / 180);
  for (let t = 0; t + 2 < count; t += 3) {
    const ids = [at(t), at(t + 1), at(t + 2)], [a, b, c] = ids.map(i => P[i]);
    const area = b.clone().sub(a).cross(c.clone().sub(a)).length() / 2;
    out.tris++; out.area += area;
    // a cap inside a flat face (loft end caps fan across collinear points) shades fine: count it only where the
    // vertex normals differ, i.e. on a curved surface, where its unstable plane sparkles
    const curved = nrm && !(() => { const [n0, n1, n2] = ids.map(i => nrm.getElement(i, [])), d = (x, y) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2]; return d(n0, n1) > 0.9999 && d(n0, n2) > 0.9999; })();
    if (curved && area > 1e-12) for (const [o, u, v] of [[a, b, c], [b, c, a], [c, a, b]]) {
      const e1 = u.clone().sub(o).normalize(), e2 = v.clone().sub(o).normalize();
      if (e1.dot(e2) < cos) { out.slivers++; break; }
    }
    for (let k = 0; k < 3; k++) {
      const x = wid[ids[k]], y = wid[ids[(k + 1) % 3]]; if (x === y) continue;
      const key = x < y ? `${x}_${y}` : `${y}_${x}`;
      const e = edges.get(key); if (e) e.n++; else edges.set(key, { n: 1, a: ids[k], b: ids[(k + 1) % 3] });
    }
  }
  // T-junctions: an open edge with another open edge's endpoint strictly inside it
  const open = [...edges.values()].filter(e => e.n === 1);
  if (open.length && open.length < 20000) {
    const ends = [...new Set(open.flatMap(e => [e.a, e.b]).map(i => wid[i]))].map(w => P[wid.indexOf(w)]);
    for (const e of open) {
      const A = P[e.a], B = P[e.b], AB = B.clone().sub(A), L2 = AB.lengthSq(); if (L2 < 1e-12) continue;
      for (const v of ends) {
        const t = v.clone().sub(A).dot(AB) / L2; if (t <= 1e-4 || t >= 1 - 1e-4) continue;
        if (A.clone().addScaledVector(AB, t).distanceToSquared(v) < 1e-8) { out.tj++; break; }
      }
    }
  }
  // shading seams: an edge shared by two triangles whose vertex normals on either side differ by seamMin..seamMax
  // degrees AND by more than the two faces actually bend there. A bevel edge or a deliberate crease bends as much as
  // its normals split; a seam on a smooth surface splits while the surface stays flat. Faceted meshes are skipped.
  if (nrm) {
    const N = i => new THREE.Vector3().fromArray(nrm.getElement(i, [])).applyMatrix3(N3).normalize();
    let facet = 0, corners = 0;
    const faceN = [];
    for (let t = 0; t + 2 < count; t += 3) {
      const [a, b, c] = [at(t), at(t + 1), at(t + 2)], f = P[b].clone().sub(P[a]).cross(P[c].clone().sub(P[a])).normalize();
      faceN.push(f);
      for (const i of [a, b, c]) { corners++; if (N(i).dot(f) > 0.9995) facet++; }
    }
    if (facet < 0.95 * corners) {
      const sides = new Map(); // welded edge -> [{ tri, ends: { weldedId: vertexIndex } }]
      for (let t = 0, k = 0; t + 2 < count; t += 3, k++) {
        const ids = [at(t), at(t + 1), at(t + 2)];
        for (let e = 0; e < 3; e++) {
          const i = ids[e], j = ids[(e + 1) % 3], x = wid[i], y = wid[j]; if (x === y) continue;
          const key = x < y ? `${x}_${y}` : `${y}_${x}`;
          (sides.get(key) ?? sides.set(key, []).get(key)).push({ tri: k, ends: { [x]: i, [y]: j } });
        }
      }
      const deg = d => Math.acos(Math.min(1, Math.max(-1, d))) * 180 / Math.PI;
      for (const [key, ss] of sides) { // usually 2 triangles; pieces merged with their cut faces give 4: test every pair
        let seam = false;
        for (let p = 0; p < ss.length && !seam; p++) for (let q = p + 1; q < ss.length; q++) {
          const bend = deg(faceN[ss[p].tri].dot(faceN[ss[q].tri]));
          const split = Math.max(...key.split('_').map(w => deg(N(ss[p].ends[w]).dot(N(ss[q].ends[w])))));
          if (split >= seamMin && split <= seamMax && split > bend + 1) { seam = true; break; }
        }
        if (seam) out.seams++;
      }
    }
  }
  return out;
}
