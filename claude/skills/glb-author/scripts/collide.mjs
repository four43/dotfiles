// Convex decomposition for physics: split each part of a GLB into a few convex hulls with CoACD, so a concave part
// (a boat hull, a fuselage with a tail boom, a U-shaped bracket) collides as its shape instead of as one blob.
// Usage: node collide.mjs model.glb [--parts a,b | --prefix part_] [--exclude regex] [--threshold 0.05]
//                        [--max-hulls 8] [--max-hull-verts 64] [--out hulls.json] [--preview hulls.glb]
//   parts      default: every node whose name starts with --prefix (default "part_"); else the root's children.
//              Each part's meshes (its whole subtree, rest pose) are decomposed together in the MODEL frame
//   --exclude  regex on node names to leave out of every part (default: discs and blades, /disc|blade|prop/i)
//   --threshold  CoACD concavity tolerance as a fraction of the part's size: lower = more, tighter hulls (0.02-0.1)
//   --max-hulls  cap per part (CoACD merges down to it); -1 = no cap
//   --out      JSON { part: [[x,y,z, x,y,z, ...] per hull] } in the model frame (default <model>.hulls.json)
//   --preview  a GLB with each hull as a coloured mesh under hulls_<part>: render it with look.mjs to judge the fit
//   --col-nodes out.glb  a copy of the model with every hull added as a `col-hull-<part>-<i>` mesh node, the lion-hawk
//              bake convention (collider nodes, hidden at runtime). The bake's parts are MESH nodes, so a group's hulls
//              go under its largest mesh. With any col-* node present the bake uses ONLY col-* nodes, so every part
//              gets its hulls here
// Needs the skill's Python venv: cd $SKILL && uv venv --python 3.12 .venv && uv pip install --python .venv/bin/python coacd trimesh
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readDoc, wm, THREE } from './lib.mjs';
import { model } from './kit.mjs';
import { ConvexGeometry } from 'three/examples/jsm/geometries/ConvexGeometry.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PY = path.join(HERE, '..', '.venv', 'bin', 'python');
const argv = process.argv.slice(2);
const opt = k => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const valued = ['--parts', '--prefix', '--exclude', '--threshold', '--max-hulls', '--max-hull-verts', '--out', '--preview', '--col-nodes'];
const file = argv.find((a, i) => !a.startsWith('--') && !valued.includes(argv[i - 1]));
if (!file || !fs.existsSync(file)) { console.error('usage: node collide.mjs model.glb [--parts a,b | --prefix part_] [--exclude re] [--threshold 0.05] [--max-hulls 8] [--out hulls.json] [--preview hulls.glb]'); process.exit(2); }
if (!fs.existsSync(PY)) { console.error(`collide: no Python venv at ${PY}. Run once in the skill folder:\n  uv venv --python 3.12 .venv && uv pip install --python .venv/bin/python coacd trimesh`); process.exit(2); }

const doc = await readDoc(file);
const nodes = doc.getRoot().listNodes();
const exclude = new RegExp(opt('exclude') ?? 'disc|blade|prop', 'i');
let parts;
if (opt('parts')) parts = opt('parts').split(',').map(n => nodes.find(x => x.getName() === n) ?? (console.error(`collide: no node "${n}"`), process.exit(2)));
else {
  const prefix = opt('prefix') ?? 'part_';
  parts = nodes.filter(n => n.getName().startsWith(prefix));
  if (!parts.length) parts = doc.getRoot().listScenes()[0].listChildren().flatMap(r => (r.getMesh() ? [r] : r.listChildren()));
}

// every mesh under a part, in the model frame, welded by position (CoACD wants one indexed mesh per part)
function gather(part) {
  const V = [], F = [], weld = new Map();
  const walk = n => {
    if (n !== part && exclude.test(n.getName())) return;
    const mesh = n.getMesh();
    if (mesh && !n.getSkin()) {
      const M = wm(n);
      for (const p of mesh.listPrimitives()) {
        if (p.getMode() !== 4) continue;
        const pos = p.getAttribute('POSITION'), idx = p.getIndices(), count = idx ? idx.getCount() : pos.getCount(), map = [];
        for (let i = 0; i < pos.getCount(); i++) {
          const v = new THREE.Vector3().fromArray(pos.getElement(i, [])).applyMatrix4(M), k = v.toArray().map(x => Math.round(x * 1e4)).join();
          if (!weld.has(k)) { weld.set(k, V.length / 3); V.push(v.x, v.y, v.z); }
          map.push(weld.get(k));
        }
        for (let t = 0; t + 2 < count; t += 3) {
          const a = map[idx ? idx.getScalar(t) : t], b = map[idx ? idx.getScalar(t + 1) : t + 1], c = map[idx ? idx.getScalar(t + 2) : t + 2];
          if (a !== b && b !== c && a !== c) F.push(a, b, c);
        }
      }
    }
    n.listChildren().forEach(walk);
  };
  walk(part);
  return { vertices: V, faces: F };
}

const req = { parts: {}, threshold: opt('threshold') ? +opt('threshold') : 0.05, max_hulls: opt('max-hulls') ? +opt('max-hulls') : 8, max_hull_verts: opt('max-hull-verts') ? +opt('max-hull-verts') : 64 };
for (const p of parts) { const g = gather(p); if (g.faces.length) req.parts[p.getName()] = g; }
if (!Object.keys(req.parts).length) { console.error('collide: no meshes found under the chosen parts'); process.exit(1); }

const t0 = Date.now();
const r = spawnSync(PY, [path.join(HERE, 'collide.py')], { input: JSON.stringify(req), encoding: 'utf8', maxBuffer: 1 << 28 });
if (r.status !== 0) { console.error(`collide: CoACD failed\n${r.stderr}`); process.exit(1); }
const hulls = JSON.parse(r.stdout);

const out = opt('out') ?? file.replace(/\.glb$/, '.hulls.json');
fs.writeFileSync(out, JSON.stringify(hulls));
console.log(`wrote ${out} (${Date.now() - t0} ms)`);
for (const [name, hs] of Object.entries(hulls)) console.log(`  ${name.padEnd(18)} ${String(req.parts[name].faces.length / 3).padStart(6)} tris -> ${hs.length} hull${hs.length === 1 ? '' : 's'} (${hs.map(h => h.length / 3).join(', ')} verts)`);

if (opt('preview')) { // each hull as its own coloured mesh, so look.mjs shows how well they wrap the part
  const m = model(path.basename(opt('preview'), '.glb').replace(/[^A-Za-z0-9_-]/g, '_'));
  const PALETTE = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#42d4f4', '#f032e6', '#bfef45', '#469990', '#9a6324'];
  for (const [name, hs] of Object.entries(hulls)) {
    const g = m.group(`hulls_${name}`);
    hs.forEach((h, i) => {
      const pts = []; for (let k = 0; k < h.length; k += 3) pts.push(new THREE.Vector3(h[k], h[k + 1], h[k + 2]));
      m.part(`hull_${name}_${i}`, new ConvexGeometry(pts), { parent: g, anchor: 'none', color: PALETTE[i % PALETTE.length], roughness: 0.7 });
    });
  }
  await m.write(opt('preview'));
}

if (opt('col-nodes')) { // hulls as col-hull-* nodes under their parts, in each part's local frame
  const cdoc = await readDoc(file), buffer = cdoc.getRoot().listBuffers()[0] ?? cdoc.createBuffer();
  const byName = new Map(cdoc.getRoot().listNodes().map(n => [n.getName(), n]));
  let added = 0;
  // lion-hawk's bake counts a MESH node as a part and needs each col-* node under one, so a group's hulls go under its
  // largest mesh (by triangles); a part that is itself a mesh keeps them
  const tris = n => (n.getMesh()?.listPrimitives() ?? []).reduce((t, p) => t + (p.getIndices()?.getCount() ?? p.getAttribute('POSITION').getCount()) / 3, 0);
  const ownerOf = part => {
    if (part.getMesh()) return part;
    let best = null, bt = -1;
    const walk = n => { if (exclude.test(n.getName())) return; if (tris(n) > bt) { bt = tris(n); best = n; } n.listChildren().forEach(walk); };
    part.listChildren().forEach(walk);
    return best;
  };
  for (const [name, hs] of Object.entries(hulls)) {
    const part = ownerOf(byName.get(name)), inv = wm(part).invert();
    hs.forEach((h, i) => {
      const pts = []; for (let k = 0; k < h.length; k += 3) pts.push(new THREE.Vector3(h[k], h[k + 1], h[k + 2]).applyMatrix4(inv));
      const g = new ConvexGeometry(pts), pos = g.attributes.position.array; // non-indexed triangles
      const prim = cdoc.createPrimitive().setAttribute('POSITION', cdoc.createAccessor().setType('VEC3').setArray(new Float32Array(pos)).setBuffer(buffer));
      part.addChild(cdoc.createNode(`col-hull-${name}-${i}`).setMesh(cdoc.createMesh(`col-hull-${name}-${i}`).addPrimitive(prim)));
      added++;
    });
  }
  const { io } = await import('./lib.mjs');
  await io.write(opt('col-nodes'), cdoc);
  console.log(`wrote ${opt('col-nodes')}: ${added} col-hull-* nodes under ${Object.keys(hulls).length} parts`);
}
