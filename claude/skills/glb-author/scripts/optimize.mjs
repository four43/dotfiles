// Post-process a GLB for the game: fewer draw calls, a lower-detail LOD, smaller files. Run after m.write + validate.
// Usage: node optimize.mjs in.glb out.glb [--join] [--keep name,name] [--simplify 0.5] [--error 0.01] [--meshopt]
//   --join      merge sibling meshes that share a material into one (one draw call per material per group). Groups,
//               pivots, sockets, animated nodes, nodes with children and --keep names are never merged, so part_*
//               / hinge_* contracts and clips survive; the merged meshes' own names do not (reference groups instead)
//   --simplify  meshoptimizer simplification to this fraction of vertices (an LOD), stopping at --error
//               (fraction of each mesh's radius, default 0.01). Weld first; seams and borders are respected
//   --meshopt   EXT_meshopt_compression (+ quantization; lossless on animation, so loops stay closed): ~2-3x smaller. The game's GLTFLoader needs
//               loader.setMeshoptDecoder(MeshoptDecoder) from 'three/addons/libs/meshopt_decoder.module.js'
// Prints draw calls, triangles and bytes before and after. Re-run validate.mjs on the output.
import fs from 'node:fs';
import path from 'node:path';
import { join, weld, simplify, meshopt, prune, dedup } from '@gltf-transform/functions';
import { MeshoptSimplifier, MeshoptEncoder } from 'meshoptimizer';
import { Logger } from '@gltf-transform/core';
import { io, drawnTris } from './lib.mjs';

const argv = process.argv.slice(2);
const flag = k => argv.includes(`--${k}`), opt = k => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const [src, dst] = argv.filter((a, i) => !a.startsWith('--') && !['--keep', '--simplify', '--error'].includes(argv[i - 1]));
if (!src || !dst || !fs.existsSync(src)) { console.error('usage: node optimize.mjs in.glb out.glb [--join] [--keep a,b] [--simplify 0.5] [--error 0.01] [--meshopt]'); process.exit(2); }
if (!flag('join') && !opt('simplify') && !flag('meshopt')) { console.error('nothing to do: pass --join, --simplify <ratio> and/or --meshopt'); process.exit(2); }

const doc = await io.read(src);
doc.setLogger(new Logger(Logger.Verbosity.ERROR)); // quantize notes on meter UVs (outside 0..1, left unquantized) are expected
const root = doc.getRoot();
const calls = () => root.listNodes().reduce((n, nd) => n + (nd.getMesh()?.listPrimitives().length ?? 0), 0);
const before = { calls: calls(), tris: drawnTris(doc), bytes: fs.statSync(src).size };
const steps = [];

if (flag('join')) {
  const keep = new Set((opt('keep') ?? '').split(',').filter(Boolean));
  const animated = new Set(root.listAnimations().flatMap(a => a.listChannels().map(c => c.getTargetNode())));
  steps.push(join({ keepNamed: false, cleanup: false, filter: n => !animated.has(n) && n.listChildren().length === 0 && !keep.has(n.getName()) && !n.getSkin() }));
}
if (opt('simplify')) {
  const ratio = +opt('simplify'), error = opt('error') ? +opt('error') : 0.01;
  if (!(ratio > 0 && ratio < 1)) { console.error('--simplify takes a ratio between 0 and 1, e.g. 0.5'); process.exit(2); }
  await MeshoptSimplifier.ready;
  steps.push(weld(), simplify({ simplifier: MeshoptSimplifier, ratio, error }));
}
steps.push(dedup(), prune({ keepLeaves: true, keepAttributes: true }));
// level 'medium' = quantize + lossless encode; 'high' adds lossy filters, so rotation keys drift and loop clips pop
if (flag('meshopt')) { await MeshoptEncoder.ready; steps.push(meshopt({ encoder: MeshoptEncoder, level: 'medium' })); }
await doc.transform(...steps);
fs.mkdirSync(path.dirname(path.resolve(dst)), { recursive: true });
await io.write(dst, doc);
const after = { calls: calls(), tris: drawnTris(doc), bytes: fs.statSync(dst).size };
const pct = (a, b) => `${Math.round((100 * b) / a)}%`;
console.log(`wrote ${dst}`);
console.log(`  draw calls ${before.calls} -> ${after.calls} (${pct(before.calls, after.calls)}), tris ${before.tris} -> ${after.tris} (${pct(before.tris, after.tris)}), ${(before.bytes / 1024).toFixed(0)} KB -> ${(after.bytes / 1024).toFixed(0)} KB (${pct(before.bytes, after.bytes)})`);
