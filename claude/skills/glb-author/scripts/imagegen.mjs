// Generate one reference image through OpenRouter's Image API, from a style doc (STYLE.md) and an object doc (OBJECT.md).
// The docs are the source of every prompt block and reference-image list: this script only assembles and sends them.
// See references/art-pipeline.md for the docs' format and the workflow.
//
// Usage:
//   node imagegen.mjs --object ref/OBJECT.md --preset blueprint --prompt-file three-view.txt --out ref/three-view.png
//   node imagegen.mjs --style STYLE.md --refs "Vehicle style" --block "Vehicle Prompt Block" --prompt "..." --out c1.png --draft
// Options:
//   --style <STYLE.md>      style doc (or from OBJECT.md's "Style:" line)
//   --object <OBJECT.md>    object doc: adds its Object Prompt Block, its Design images, and its Generation defaults
//   --preset art|blueprint|texture   art (default): style blocks + style refs + design
//                           blueprint: STYLE "Blueprints" override + design only (no style images)
//                           texture: STYLE "Texture References" override + the "Palette" ref set + design
//   --refs <label>          a row of STYLE's Reference Images table (repeatable; replaces OBJECT.md's list)
//   --block <heading>       a STYLE prompt block by heading (repeatable; replaces OBJECT.md's list)
//   --design <image>        a design image (repeatable; added to OBJECT.md's)
//   --prompt <text> | --prompt-file <file>   the task: what to draw
//   --out <file>            output image (extension follows the returned type); a <out>.json sidecar records the request
//   --model <id>            default google/gemini-nano-banana-3; --draft = google/gemini-3.1-flash-image at 1K
//   --aspect 16:9  --res 2K  --transparent  --dry-run (print the request, send nothing)
// Env: OPENROUTER_API_KEY (required unless --dry-run), OPENROUTER_BASE_URL (default https://openrouter.ai/api/v1)
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const MODEL = 'google/gemini-nano-banana-3', DRAFT = 'google/gemini-3.1-flash-image';
const MAX_REFS = 14, REF_EDGE = 1536;
const PRESETS = ['art', 'blueprint', 'texture'];

const die = (msg, code = 2) => { console.error(`[imagegen] ${msg}`); process.exit(code); };

// ---------- args ----------
const argv = process.argv.slice(2);
const flags = new Set(['--transparent', '--dry-run', '--draft']);
const opt = {}, multi = { '--refs': [], '--block': [], '--design': [] };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (flags.has(a)) { opt[a] = true; continue; }
  if (!a.startsWith('--')) die(`unexpected argument "${a}"`);
  const v = argv[++i];
  if (v === undefined) die(`${a} needs a value`);
  if (a in multi) multi[a].push(v); else opt[a] = v;
}
const known = new Set(['--style', '--object', '--preset', '--prompt', '--prompt-file', '--out', '--model', '--aspect', '--res', ...flags]);
for (const k of Object.keys(opt)) if (!known.has(k)) die(`unknown option ${k}`);
const preset = opt['--preset'] ?? 'art';
if (!PRESETS.includes(preset)) die(`--preset must be one of ${PRESETS.join(', ')}`);
if (!opt['--out'] && !opt['--dry-run']) die('--out <file> is required');
const task = opt['--prompt'] ?? (opt['--prompt-file'] && fs.readFileSync(opt['--prompt-file'], 'utf8').trim());
if (!task) die('give the task with --prompt "<text>" or --prompt-file <file>');

// ---------- markdown readers ----------
const heads = md => md.split('\n').map((l, i) => [i, /^#{1,6}\s+(.*)$/.exec(l)?.[1].replace(/\*\*/g, '').trim()]).filter(([, h]) => h);
function section(md, name, file) {
  const lines = md.split('\n'), hs = heads(md);
  const at = hs.findIndex(([, h]) => h.toLowerCase().startsWith(name.toLowerCase()));
  if (at < 0) die(`${file} has no heading "${name}". Headings: ${hs.map(([, h]) => `"${h}"`).join(', ')}`);
  return lines.slice(hs[at][0] + 1, hs[at + 1]?.[0] ?? lines.length);
}
function blockquote(md, name, file) {
  const body = section(md, name, file);
  const start = body.findIndex(l => l.startsWith('>'));
  if (start < 0) die(`${file}: "${name}" has no > blockquote under it; the prompt block must be a blockquote`);
  const out = [];
  for (const l of body.slice(start)) { if (!l.startsWith('>')) break; out.push(l.replace(/^>\s?/, '')); }
  return out.join(' ').replace(/\s+/g, ' ').trim();
}
const ticks = s => [...s.matchAll(/`([^`]+)`/g)].map(m => m[1]);
function refTable(md, file) {
  const rows = new Map();
  for (const l of section(md, 'Reference Images', file)) {
    const cells = l.split('|').slice(1, -1).map(c => c.trim());
    if (cells.length < 2 || /^-+$/.test(cells[0].replace(/[:\s]/g, '')) || /^use$/i.test(cells[0])) continue;
    rows.set(cells[0].replace(/\*\*/g, '').trim(), ticks(cells[1]));
  }
  if (!rows.size) die(`${file}: the Reference Images table has no rows`);
  return rows;
}
function pickRow(rows, label, file) {
  const hit = [...rows.keys()].find(k => k.toLowerCase() === label.toLowerCase()) ?? [...rows.keys()].find(k => k.toLowerCase().startsWith(label.toLowerCase()));
  if (!hit) die(`${file}: no Reference Images row "${label}". Rows: ${[...rows.keys()].map(k => `"${k}"`).join(', ')}`);
  return rows.get(hit);
}
// OBJECT.md "Generation" section: "- Key: value" lines.
function generation(md, file) {
  const g = {};
  for (const l of section(md, 'Generation', file)) {
    const m = /^\s*[-*]\s*([^:]+):\s*(.*)$/.exec(l);
    if (m) g[m[1].trim().toLowerCase()] = m[2].trim();
  }
  return g;
}
const list = s => (s ?? '').split(',').map(x => x.trim()).filter(Boolean);

// ---------- resolve docs ----------
let obj = null, objDir = null;
if (opt['--object']) {
  const md = fs.readFileSync(opt['--object'], 'utf8');
  objDir = path.dirname(path.resolve(opt['--object']));
  const g = generation(md, opt['--object']);
  obj = { md, g, block: blockquote(md, 'Object Prompt Block', opt['--object']), design: ticks(g.design ?? '').map(f => path.resolve(objDir, f)) };
}
const stylePath = opt['--style'] ?? (obj?.g.style && path.resolve(objDir, ticks(obj.g.style)[0] ?? obj.g.style));
if (!stylePath) die('no style doc: pass --style <STYLE.md>, or put "- Style: `path`" in OBJECT.md\'s Generation section');
if (!fs.existsSync(stylePath)) die(`style doc not found: ${stylePath}`);
const styleMd = fs.readFileSync(stylePath, 'utf8'), styleDir = path.dirname(stylePath);

const blocks = [], styleRefs = [];
const blockNames = multi['--block'].length ? multi['--block'] : list(obj?.g['style blocks']).length ? list(obj.g['style blocks']) : ['Prompt Block'];
const refLabels = multi['--refs'].length ? multi['--refs'] : list(obj?.g['style refs']);
if (preset === 'art') {
  for (const b of blockNames) blocks.push(blockquote(styleMd, b, stylePath));
  for (const r of refLabels) styleRefs.push(...pickRow(refTable(styleMd, stylePath), r, stylePath).map(f => path.resolve(styleDir, f)));
} else if (preset === 'blueprint') {
  blocks.push(blockquote(styleMd, 'Blueprints', stylePath));
} else {
  blocks.push(blockquote(styleMd, 'Texture References', stylePath));
  styleRefs.push(...pickRow(refTable(styleMd, stylePath), 'Palette', stylePath).map(f => path.resolve(styleDir, f)));
}
const design = [...(obj?.design ?? []), ...multi['--design'].map(f => path.resolve(f))];
if (preset !== 'art' && !design.length) die(`--preset ${preset} draws an existing design: give a design image (--design, or "- Design: \`hero.png\`" in OBJECT.md)`);
const uniq = [...new Set(styleRefs)].filter(f => !design.includes(f));
const images = [...uniq, ...design];
for (const f of images) if (!fs.existsSync(f)) die(`image not found: ${f}`);
if (images.length > MAX_REFS) die(`${images.length} reference images; the model takes at most ${MAX_REFS}. Use fewer --refs rows`);

// ---------- prompt ----------
const span = (a, b) => a === b ? `Image ${a}` : `Images ${a}-${b}`;
const legend = [];
const names = fs => fs.map(f => path.basename(f)).join(', ');
if (uniq.length) legend.push(preset === 'texture'
  ? `${span(1, uniq.length)}: PALETTE and MATERIAL references only (${names(uniq)}). Take colours and surface materials from them; ignore their lighting, subjects, text and layout.`
  : `${span(1, uniq.length)}: STYLE references only (${names(uniq)}). Match their rendering, materials, palette and light. Do not copy their subjects, text or layout.`);
if (design.length) legend.push(`${span(uniq.length + 1, images.length)}: THE DESIGN (${names(design)}). Draw this exact object: same shape, proportions, counts and paint.`);
const prompt = [
  legend.length && `Reference images, in order:\n${legend.join('\n')}`,
  blocks.length && `${preset === 'art' ? 'Style' : 'Required format (overrides any style in the reference images)'}:\n${blocks.join('\n\n')}`,
  obj && `The object:\n${obj.block}`,
  `Task:\n${task}`,
].filter(Boolean).join('\n\n');

const model = opt['--model'] ?? (opt['--draft'] ? DRAFT : MODEL);
const body = { model, prompt, aspect_ratio: opt['--aspect'] ?? '16:9', resolution: opt['--res'] ?? (opt['--draft'] ? '1K' : '2K'), response_format: 'b64_json' };
if (opt['--transparent']) body.background = 'transparent';

async function dataUrl(f) {
  const img = sharp(f).rotate().resize(REF_EDGE, REF_EDGE, { fit: 'inside', withoutEnlargement: true });
  const { hasAlpha } = await sharp(f).metadata();
  const [buf, type] = hasAlpha ? [await img.png().toBuffer(), 'png'] : [await img.jpeg({ quality: 90 }).toBuffer(), 'jpeg'];
  return `data:image/${type};base64,${buf.toString('base64')}`;
}
if (images.length) body.input_references = await Promise.all(images.map(async f => ({ type: 'image_url', image_url: { url: await dataUrl(f) } })));

const kb = Math.round(JSON.stringify(body).length / 1024);
console.log(`[imagegen] ${model} ${body.aspect_ratio} ${body.resolution}${body.background ? ' transparent' : ''}, preset ${preset}, ${images.length} reference image(s), request ${kb} KB`);
const show = f => { const r = path.relative(process.cwd(), f); return r.startsWith('../..') ? f : r; };
images.forEach((f, i) => console.log(`  ${i + 1}. ${show(f)}${design.includes(f) ? '  (design)' : ''}`));
if (opt['--dry-run']) { console.log(`---- prompt ----\n${prompt}\n---- end ----`); process.exit(0); }

// ---------- send ----------
const key = process.env.OPENROUTER_API_KEY;
if (!key) die('OPENROUTER_API_KEY is not set. Export it (https://openrouter.ai/settings/keys), or check the request with --dry-run');
const base = (process.env.OPENROUTER_BASE_URL ?? 'https://openrouter.ai/api/v1').replace(/\/$/, '');
const t0 = Date.now();
const res = await fetch(`${base}/images`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const text = await res.text();
let json; try { json = JSON.parse(text); } catch { die(`HTTP ${res.status}: not JSON: ${text.slice(0, 300)}`, 1); }
if (!res.ok || json.error) die(`HTTP ${res.status}: ${json.error?.message ?? text.slice(0, 300)}${res.status === 400 ? ' (check --aspect/--res against the model: GET /images/models)' : ''}`, 1);
const item = json.data?.[0];
if (!item) die(`no image in the response: ${text.slice(0, 300)}`, 1);
let bytes;
if (item.b64_json) bytes = Buffer.from(item.b64_json, 'base64');
else if (item.url) { const r = await fetch(item.url); if (!r.ok) die(`download failed: HTTP ${r.status}`, 1); bytes = Buffer.from(await r.arrayBuffer()); }
else die(`the image has neither b64_json nor url: ${JSON.stringify(item).slice(0, 300)}`, 1);

const ext = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp' }[item.media_type] ?? path.extname(opt['--out']);
let out = opt['--out'];
if (ext && path.extname(out).toLowerCase() !== ext && !(ext === '.jpg' && /\.jpe?g$/i.test(out))) {
  out = out.slice(0, out.length - path.extname(out).length) + ext;
  console.log(`[imagegen] the model returned ${item.media_type}: writing ${out}`);
}
fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
fs.writeFileSync(out, bytes);
const { width, height } = await sharp(bytes).metadata();
fs.writeFileSync(`${out}.json`, JSON.stringify({
  created: new Date().toISOString(), model, preset, aspect_ratio: body.aspect_ratio, resolution: body.resolution, background: body.background,
  style: path.relative(path.dirname(path.resolve(out)), stylePath), object: opt['--object'] && path.relative(path.dirname(path.resolve(out)), path.resolve(opt['--object'])),
  images: images.map(f => path.relative(path.dirname(path.resolve(out)), f)), prompt, size: [width, height], cost: json.usage?.cost, seconds: Math.round((Date.now() - t0) / 1000),
}, null, 2));
console.log(`[imagegen] wrote ${out} (${width}x${height}${json.usage?.cost != null ? `, $${json.usage.cost}` : ''}, ${Math.round((Date.now() - t0) / 1000)} s); request in ${out}.json`);
