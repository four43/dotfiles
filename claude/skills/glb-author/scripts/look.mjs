// Render a GLB to a labeled PNG sheet in headless Chromium (software WebGL, no GPU needed), then Read the PNG.
// Usage: node look.mjs model.glb [--sheet geo|diag|uv|anim] [--clip Walk] [--frames 8] [--t 0.5] [--zoom nodeName]
//                     [--focus node|x,y,z[,r]  (frame one feature in context: nothing hidden; a point is glTF metres, r = half-size)]
//                     [--eye Socket_X [--fov 75] [--pitch 5]  (one tile seen from that socket toward the model's front: can a pilot/driver see out?)]
//                     [--view front|back|left|right|top|bottom|34|34back  (geo: comma list)]  (left = model's left = +X) [--out file.png]
//                     [--spec model.spec.json] [--front +z|-z|+x|-x] [--tile 400 (px per tile; 700+ for big models or detail)]
//                     [--ref reference.png|jpg|webp  (puts the reference image, scaled to the sheet's height, left of the sheet)]
//                     [--level k  (a model with lod0…lodN nodes: draw level k only; default lod0)]
//   geo  (default) 6 views, lit: FRONT RIGHT 3/4 / BACK LEFT TOP. Grid at y=0, orange bbox.
//   diag normals (magenta = hole or flipped face), clay, wireframe, node axes + labels for empties/sockets/bones.
//   uv   geo's 6 views with a labelled checker on the UVs: square cells = no stretch, readable letters = not mirrored,
//        cell size = texel density, magenta = no UVs. --view picks views as for geo.
//   anim filmstrip of --frames poses of --clip from --view (default right).
// The spec's "frame" (next to the GLB, or --spec) sets which way is front and where the ground is: the model is
// turned so its front faces the FRONT tile and the grid is drawn at frame.ground. --front -z overrides the spec.
// Writes <glb dir>/look/<name>-<sheet>[-clip][-zoom].png; the previous render is kept as ...-prev.png for before/after.
import fs from 'node:fs';
import path from 'node:path';
import { launch, openPage } from './browser.mjs';
import { findSpec, frameOf, FRONTS } from './lib.mjs';

const argv = process.argv.slice(2);
const opt = k => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const file = argv.find((a, i) => !a.startsWith('--') && !(argv[i - 1] || '').startsWith('--'));
if (!file || !fs.existsSync(file)) { console.error('usage: node look.mjs model.glb [--sheet geo|diag|uv|anim] [--clip name] [--frames 8] [--t sec] [--zoom node] [--focus node|x,y,z[,r]] [--eye socket] [--view v] [--tile px] [--spec file] [--front +z|-z|+x|-x] [--ref image] [--out png]'); process.exit(2); }
const ref = opt('ref');
if (ref && !fs.existsSync(ref)) { console.error(`--ref ${ref}: no such file`); process.exit(2); }
const name = path.basename(file, path.extname(file));
const frame = frameOf(findSpec(file, opt('spec'))?.spec);
if (frame.errs.length) { console.error(`look: bad spec frame: ${frame.errs.join('; ')}`); process.exit(2); }
const front = opt('front') ?? frame.front;
if (!(front in FRONTS)) { console.error(`--front ${front}: use ${Object.keys(FRONTS).join(', ')}`); process.exit(2); }
const L = { name, sheet: opt('sheet') || 'geo', clip: opt('clip'), t: opt('t') != null ? +opt('t') : undefined, frames: opt('frames') ? +opt('frames') : undefined, zoom: opt('zoom'), focus: opt('focus'), eye: opt('eye'), fov: opt('fov'), pitch: opt('pitch'), view: opt('view'), tile: opt('tile') ? +opt('tile') : undefined, level: opt('level') != null ? +opt('level') : undefined, front, turn: FRONTS[front], ground: frame.ground };
const out = opt('out') || path.join(path.dirname(file), 'look', [name, L.level != null ? `lod${L.level}` : null, L.sheet, L.clip, L.zoom, L.focus && 'focus-' + L.focus.replace(/[^\w.-]+/g, '_'), L.eye && 'eye-' + L.eye, opt('ref') ? 'ref' : null, L.t != null && L.sheet !== 'anim' ? `t${L.t}` : null].filter(Boolean).join('-') + '.png');

const t0 = Date.now();
const browser = await launch();
try {
  const { page, errors } = await openPage(browser, 'page.html', file, 'LOOK', L);
  const pageFailed = new Promise(r => page.on('pageerror', e => r({ fail: e.message })));
  await page.goto('http://look.local/page.html');
  const res = await Promise.race([page.waitForFunction(() => window.__done, null, { timeout: 60000 }).then(h => h.jsonValue()), pageFailed])
    .catch(e => ({ fail: errors.join('\n') || e.message }));
  if (!res?.png) { console.error(`look failed: ${res?.fail || errors.join('\n')}`); process.exit(1); }
  if (ref) res.png = await page.evaluate(async ([sheet, refUrl]) => { // reference | sheet, same height, labelled
    const load = src => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('--ref: not an image the browser can decode')); i.src = src; });
    const [a, b] = await Promise.all([load(refUrl), load(sheet)]);
    const w = Math.round(a.width * b.height / a.height), c = document.createElement('canvas'); c.width = w + b.width; c.height = b.height;
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, w, b.height); g.drawImage(a, 0, 0, w, b.height); g.drawImage(b, w, 0);
    g.font = 'bold 18px sans-serif'; g.fillStyle = '#000'; g.fillRect(0, 0, 130, 28); g.fillStyle = '#fff'; g.fillText('REFERENCE', 8, 20);
    return c.toDataURL('image/png');
  }, [res.png, `data:image/${path.extname(ref).slice(1).replace('jpg', 'jpeg').toLowerCase()};base64,${fs.readFileSync(ref).toString('base64')}`]);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  if (fs.existsSync(out)) fs.renameSync(out, out.replace(/\.png$/, '-prev.png'));
  fs.writeFileSync(out, Buffer.from(res.png.split(',')[1], 'base64'));
  const prev = out.replace(/\.png$/, '-prev.png');
  console.log(`wrote ${out}${fs.existsSync(prev) ? `  (previous: ${prev})` : ''}`);
  console.log(`  ${L.sheet} sheet, bbox min [${res.bbox.min.map(v => v.toFixed(2))}] max [${res.bbox.max.map(v => v.toFixed(2))}], grid cell ${res.cell} m, ${res.tris} tris${L.sheet === 'diag' ? `, labels ${res.labels}${res.droppedSockets.length ? ` (socket labels hidden by overlap: ${res.droppedSockets.join(', ')}; try --zoom <socket>)` : ''}` : ''}, ${Date.now() - t0} ms`);
  if (errors.length) console.log(`  page errors: ${errors.join(' | ')}`);
} finally { await browser.close(); }
