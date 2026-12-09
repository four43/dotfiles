// Check a model's levels of detail (nodes lod0 … lodN, lod0 = full detail) and how each looks against lod0 on screen.
// Usage: node lods.mjs model.glb [--distances 12,30,80,250] [--suggest] [--screen 1080] [--fov 60] [--max-error 0.1]
//                     [--max-px 2] [--tol 40] [--cull-px 4] [--spec model.spec.json] [--out sheet.png]
//   Structure: levels run lod0…lodN with no gaps (at most lod3: Lion-Hawk [A-12]), each has a mesh, each has fewer
//   triangles than the one before, its bounds are within 25% of lod0's on each axis (5 cm minimum), textured meshes have
//   UVs, and a last level of crossed cards (≤ 64 triangles) is a cutout (alphaMode MASK).
//   Look: distances[k] is where level k ends (the engine's switch distances: level k+1 takes over there; the last one
//   is where the model is culled). Level k+1 is rendered against lod0 from 8 directions at distances[k], at its real
//   size on a --screen px tall screen with a --fov° vertical field of view. Error = pixels that differ (coverage, or a
//   colour channel by more than --tol/255) over the pixels either covers. A level passes when the error is at most
//   --max-error, or when at most --max-px pixels differ on average (a tiny model: a few pixels are invisible).
//   --suggest (default when no distances are given): the nearest distance where each level passes, and a cull
//   distance where the model is --cull-px tall. Distances come from --distances, else the spec's "lods.distances".
// Writes <glb dir>/look/<name>-lods.png: per level, lod0 | lodk | difference at 0° and 45°, real pixels enlarged.
import fs from 'node:fs';
import path from 'node:path';
import { readDoc, findSpec, frameOf, nodeBox, tris } from './lib.mjs';
import { launch, openPage } from './browser.mjs';

const argv = process.argv.slice(2);
const opt = k => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const file = argv.find((a, i) => !a.startsWith('--') && !(argv[i - 1] || '').startsWith('--'));
if (!file || !fs.existsSync(file)) { console.error('usage: node lods.mjs model.glb [--distances d0,d1,…] [--suggest] [--screen 1080] [--fov 60] [--max-error 0.1] [--tol 40] [--cull-px 4] [--spec file] [--out png]'); process.exit(2); }
const spec = findSpec(file, opt('spec'))?.spec, frame = frameOf(spec);
const num = (k, d) => { const v = opt(k) ?? spec?.lods?.[k.replace(/-(\w)/g, (_, c) => c.toUpperCase())] ?? d; if (!Number.isFinite(+v) || +v <= 0) { console.error(`--${k} must be a number above 0 (got ${v})`); process.exit(2); } return +v; };
const screenH = num('screen', 1080), fov = num('fov', 60), maxErr = num('max-error', 0.1), maxPx = num('max-px', 2), tol = num('tol', 40), cullPx = num('cull-px', 4);
const passes = r => r.mean <= maxErr || r.bad <= maxPx;
let distances = opt('distances') ? opt('distances').split(',').map(Number) : spec?.lods?.distances ?? null;
if (distances && (!distances.length || distances.some((d, i) => !(d > 0) || (i && d <= distances[i - 1])))) { console.error(`distances must be rising numbers above 0 (got ${distances})`); process.exit(2); }
const suggest = argv.includes('--suggest') || !distances;

const fails = [], warns = [];
const FAIL = (code, msg) => fails.push(`FAIL [${code}] ${msg}`), WARN = (code, msg) => warns.push(`WARN [${code}] ${msg}`);

// ---- structure ----
const doc = await readDoc(file);
const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0];
const tops = scene.listChildren(), under = tops.length === 1 && !/^lod\d+$/.test(tops[0].getName()) ? tops[0].listChildren() : tops;
const lv = under.filter(n => /^lod\d+$/.test(n.getName())).sort((a, b) => +a.getName().slice(3) - +b.getName().slice(3));
lv.forEach((n, k) => { if (n.getName() !== `lod${k}`) FAIL('LOD_GAP', `levels must run lod0, lod1, … with no gaps: found ${lv.map(n => n.getName()).join(', ')}`); });
if (lv.length < 2) { console.log(`FAIL [NO_LODS] need lod0 and lod1 nodes under the root (found ${lv.map(n => n.getName()).join(', ') || 'none'})`); process.exit(1); }
if (lv.length > 4) WARN('LOD_COUNT', `${lv.length} levels: Lion-Hawk draws at most lod0…lod3`);
const subtree = n => [n, ...n.listChildren().flatMap(subtree)];
const info = lv.map(n => {
  const nodes = subtree(n).filter(x => x.getMesh()), prims = nodes.flatMap(x => x.getMesh().listPrimitives().map(p => ({ node: x, p })));
  const box = nodes.reduce((b, x) => b.union(nodeBox(x)), nodeBox(nodes[0] ?? n));
  return { name: n.getName(), nodes, prims, box, tris: prims.reduce((t, { p }) => t + tris(p), 0) };
});
info.forEach((l, k) => {
  if (!l.nodes.length) FAIL('LOD_EMPTY', `${l.name} has no mesh`);
  if (k && l.tris >= info[k - 1].tris) FAIL('LOD_TRIS', `${l.name} has ${l.tris} triangles, not fewer than ${info[k - 1].name}'s ${info[k - 1].tris}`);
  for (const { node, p } of l.prims) {
    const m = p.getMaterial(), textured = m && (m.getBaseColorTexture() || m.getNormalTexture());
    if (textured && !p.getAttribute('TEXCOORD_0')) FAIL('LOD_NO_UV', `${l.name}: ${node.getName()} is textured but has no UVs`);
  }
  if (k) for (let a = 0; a < 3; a++) {
    const b0 = info[0].box, slack = Math.max(0.25 * (b0.max.getComponent(a) - b0.min.getComponent(a)), 0.05) + 1e-6;
    if (Math.abs(l.box.min.getComponent(a) - b0.min.getComponent(a)) > slack || Math.abs(l.box.max.getComponent(a) - b0.max.getComponent(a)) > slack)
      FAIL('LOD_BOUNDS', `${l.name} bounds on ${'xyz'[a]} [${l.box.min.getComponent(a).toFixed(3)}, ${l.box.max.getComponent(a).toFixed(3)}] are more than ${slack.toFixed(3)} m from lod0's`);
  }
});
const last = info.at(-1);
if (last.tris <= 64 && !last.prims.every(({ p }) => p.getMaterial()?.getAlphaMode() === 'MASK'))
  WARN('CARDS_NOT_CUTOUT', `${last.name} looks like cards (${last.tris} triangles) but its material is not alphaMode MASK: the card edges will show`);
if (distances && distances.length !== lv.length) FAIL('LOD_DISTANCES', `${lv.length} levels need ${lv.length} distances (where each level ends), got ${distances.length}`);

// ---- look ----
const browser = await launch();
const rows = [], found = [];
let sheetPng = null;
try {
  const { page, errors } = await openPage(browser, 'lodpage.html', file, 'LODS', { turn: frame.turn });
  await page.goto('http://look.local/lodpage.html');
  await page.waitForFunction(() => window.__ready || null, null, { timeout: 60000 }).catch(() => { throw new Error(`lod page failed: ${errors.join('\n')}`); });
  const ev = (k, d) => page.evaluate(([k, d, h, f, t]) => window.evalLevel(k, d, h, f, t), [k, d, screenH, fov, tol]);
  const { radius } = await page.evaluate(() => window.info());
  const round = d => d < 10 ? +d.toFixed(1) : Math.round(d);
  if (suggest) { // nearest passing distance per level: out by ×1.4 from 2 radii, then 5 halvings; no nearer than the level before
    let d = radius * 2;
    for (let k = 1; k < lv.length; k++) {
      let lo = d, r = await ev(k, d);
      if (!passes(r)) {
        while (!passes(r) && r.pxTall > cullPx) { lo = d; d *= 1.4; r = await ev(k, d); }
        for (let i = 0; i < 5 && passes(r); i++) { const mid = (lo + d) / 2, m = await ev(k, mid); if (passes(m)) { d = mid; r = m; } else lo = mid; }
      }
      if (!passes(r)) WARN('LOD_NEVER_MATCHES', `lod${k} still differs from lod0 when the model is ${cullPx} px tall: it is a poor stand-in (cards for a boxy prop?) and only works as the last level before the cull`);
      found.push(round(d)); rows.push({ k, d: round(d), mean: r.mean, max: r.max, bad: r.bad, px: r.pxTall });
    }
    let c = found.at(-1); while ((await ev(1, c)).pxTall > cullPx) c *= 1.2;   // the model's height in pixels
    found.push(round(Math.max(c, found.at(-1))));
  }
  if (distances) {
    rows.length = 0;
    for (let k = 1; k < lv.length; k++) {
      const r = await ev(k, distances[k - 1]);
      rows.push({ k, d: distances[k - 1], mean: r.mean, max: r.max, bad: r.bad, px: r.pxTall });
      if (!passes(r)) FAIL('LOD_LOOKS_DIFFERENT', `${info[k].name} at ${distances[k - 1]} m differs from lod0 in ${(r.mean * 100).toFixed(1)}% of its pixels (max ${(maxErr * 100).toFixed(0)}%; worst direction ${(r.max * 100).toFixed(1)}%): move the switch farther${found[k - 1] ? ` (passes at ${found[k - 1]} m)` : ''} or improve ${info[k].name}`);
    }
  }
  sheetPng = await page.evaluate(([rows, h, f, t]) => window.sheet(rows, h, f, t), [rows, screenH, fov, tol]);
  if (errors.length) console.log(`  page errors: ${errors.join(' | ')}`);
} finally { await browser.close(); }

const out = opt('out') || path.join(path.dirname(file), 'look', `${path.basename(file, path.extname(file))}-lods.png`);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, Buffer.from(sheetPng.split(',')[1], 'base64'));
console.log(`  levels: ${info.map(l => `${l.name} ${l.tris} tris`).join(', ')}`);
console.log(`  screen ${screenH} px, fov ${fov}°, colour tolerance ${tol}/255, max error ${(maxErr * 100).toFixed(0)}% or ${maxPx} px`);
for (const r of rows) console.log(`  lod${r.k} vs lod0 at ${r.d} m: ${(r.mean * 100).toFixed(1)}% of pixels differ (worst direction ${(r.max * 100).toFixed(1)}%, ${r.bad.toFixed(1)} px), model ${r.px.toFixed(0)} px tall`);
if (found.length) console.log(`  suggested distances (where each level ends; the last is the cull at ${cullPx} px): [${found.join(', ')}]`);
console.log(`wrote ${out}`);
for (const l of [...fails, ...warns]) console.log(l);
console.log(`${fails.length ? 'FAIL' : 'PASS'}${fails.length ? `: ${fails.length} failing` : ''}${warns.length ? `, ${warns.length} warnings` : ''} — ${file}`);
process.exit(fails.length ? 1 : 0);
