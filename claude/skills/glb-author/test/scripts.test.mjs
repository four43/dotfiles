// Self-test for the skill's scripts: templates build and pass, the broken file fails with every expected code,
// and look.mjs renders. Run: npm test (from the skill folder).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'glb-author-'));
const run = (script, ...args) => spawnSync('node', [path.join(SKILL, 'scripts', script), ...args], { encoding: 'utf8' });

function build(template, out) {
  const src = fs.readFileSync(path.join(SKILL, 'templates', template), 'utf8').replace("'../scripts/kit.mjs'", JSON.stringify(path.join(SKILL, 'scripts', 'kit.mjs')));
  const f = path.join(tmp, template); fs.writeFileSync(f, src);
  execFileSync('node', [f], { encoding: 'utf8' });
  return path.join(tmp, out);
}

for (const [t, glb] of [['prop.model.mjs', 'wagon.glb'], ['critter.model.mjs', 'pig.glb'], ['skinned.model.mjs', 'scarecrow.glb'], ['forma.model.mjs', 'bushplane.glb']]) {
  test(`${t} builds and validates`, () => {
    const r = run('validate.mjs', build(t, glb));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /^FAIL/m);
  });
}

test('broken.glb fails with every planted defect', () => {
  execFileSync('node', [path.join(SKILL, 'evals/files/make-broken.mjs')]);
  const r = run('validate.mjs', path.join(SKILL, 'evals/files/broken.glb'));
  assert.equal(r.status, 1);
  for (const code of ['BAD_NAME', 'WEIGHT_SUM', 'NO_NORMALS', 'NO_UV', 'INSIDE_OUT', 'SKIN_NOT_ROOT', 'MISSING_SOCKET', 'gltf:ACCESSOR_JOINTS_USED_ZERO_WEIGHT', 'STATIC_TRACK'])
    assert.match(r.stdout, new RegExp(`\\[${code}\\]`), `expected ${code}`);
});

test('fix.mjs repairs the mechanical defects in broken.glb', () => {
  const out = path.join(tmp, 'fixed.glb');
  const f = run('fix.mjs', path.join(SKILL, 'evals/files/broken.glb'), out);
  assert.equal(f.status, 0, f.stdout + f.stderr);
  assert.match(f.stdout, /fixed \[uvs\]/);
  const r = run('validate.mjs', out);
  for (const code of ['BAD_NAME', 'WEIGHT_SUM', 'NO_NORMALS', 'NO_UV', 'INSIDE_OUT', 'SKIN_NOT_ROOT'])
    assert.doesNotMatch(r.stdout, new RegExp(`\\[${code}\\]`), `${code} still reported:\n${r.stdout}`);
});

test('look.mjs renders geo, diag, uv and anim sheets', () => {
  const glb = path.join(tmp, 'pig.glb');
  for (const args of [[], ['--sheet', 'diag'], ['--sheet', 'uv'], ['--sheet', 'anim', '--clip', 'Walk']]) {
    const r = run('look.mjs', glb, ...args);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const png = r.stdout.match(/wrote (\S+\.png)/)[1];
    assert.ok(fs.statSync(png).size > 10000, `${png} too small`);
  }
});

test('kit keeps held keys, honours wave cycles, rejects bad names', async () => {
  const { model } = await import(path.join(SKILL, 'scripts', 'kit.mjs'));
  const m = model('t');
  m.group('arm', { at: [0, 1, 0] });
  const a = m.clip('Hold', { duration: 1 }, { arm: { rot: [[0, [0, 0, 0]], [0.4, [0, 0, 18]], [0.9, [0, 0, 18]], [1, [0, 0, 0]]] } });
  assert.equal(a.listChannels()[0].getSampler().getInput().getCount(), 4, 'held key dropped');
  const w = m.clip('Wag', { duration: 2, loop: true }, { arm: { rot: m.wave([0, 30, 0], { cycles: 3 }) } });
  assert.equal(w.listChannels()[0].getSampler().getInput().getCount(), 25);
  assert.throws(() => m.group('Arm.L'), /must match/);
});

test('kit UVs are in meters with no stretch; uv fit squeezes each face into 0..1', async () => {
  const { model } = await import(path.join(SKILL, 'scripts', 'kit.mjs'));
  const m = model('uvs');
  const shapes = { box: m.box(2, 0.1, 0.3), cyl: m.cyl(0.3, 0.3, 0.1, 12), cone: m.cone(0.2, 0.6), sphere: m.sphere(0.4), torus: m.torus(0.5, 0.05), lathe: m.lathe([[0.1, 0], [0.3, 0.05], [0.25, 0.6]]) };
  let x = 0; for (const [k, g] of Object.entries(shapes)) m.part(k, g, { at: [x += 3, 0, 0] });
  m.part('fit', m.box(2, 0.1, 0.3), { at: [0, 0, 3], uv: 'fit' });
  const uv = m.node('box').getMesh().listPrimitives()[0].getAttribute('TEXCOORD_0');
  assert.ok(Math.abs(uv.getMax([])[0] - 2) < 1e-6, `2 m box face should span 2 UV units, got ${uv.getMax([])[0]}`);
  const out = path.join(tmp, 'uvs.glb'); await m.write(out);
  const r = run('validate.mjs', out);
  assert.match(r.stdout, /\[UV_STRETCH\] fit#0/);
  assert.equal(r.stdout.match(/\[UV_STRETCH\]/g).length, 1, r.stdout);
  assert.throws(() => m.part('bad', m.wedge(1, 1, 1), { uv: 'fit' }), /always meters/);
});

test('look --zoom on a node under a mesh renders the part, not a blank sheet', async () => {
  const { PNG } = await import('pngjs');
  const r = run('look.mjs', path.join(tmp, 'pig.glb'), '--zoom', 'head', '--view', 'front', '--out', path.join(tmp, 'zoom.png'));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const img = PNG.sync.read(fs.readFileSync(path.join(tmp, 'zoom.png')));
  let pink = 0; for (let i = 0; i < img.data.length; i += 4) if (img.data[i] > 150 && img.data[i + 1] < 140 && img.data[i + 2] > 100) pink++;
  assert.ok(pink > 5000, `only ${pink} pig-colored pixels`);
});

test('showcase.mjs bundles models into the viewer', () => {
  const out = path.join(tmp, 'show');
  const r = spawnSync('node', [path.join(SKILL, 'scripts', 'showcase.mjs'), '--out', out, '--title', 'Test Farm', '--group', 'Animals', path.join(tmp, 'pig.glb'), '--group', 'Props', path.join(tmp, 'wagon.glb')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const html = fs.readFileSync(path.join(out, 'test-farm.html'), 'utf8');
  assert.match(html, /<title>Test Farm<\/title>/);
  const js = fs.readFileSync(path.join(out, 'models.js'), 'utf8');
  const data = JSON.parse(js.replace(/^window\.GLB_MODELS = /, '').replace(/;\s*$/, ''));
  assert.deepEqual(data.groups.map(g => g.group), ['Animals', 'Props']);
  assert.ok(data.data['pig.glb'].length > 1000 && data.groups[0].items[0].verdict.startsWith('PASS'));
});

test('forma: fp() round-trips into the kit frame; anchor world keeps geometry in place under a pivot', async () => {
  const { model, fp } = await import(path.join(SKILL, 'scripts', 'kit.mjs'));
  const m = model('fm');
  // a box built at kit (1, 2, 3), 0.2 wide (x), 0.4 deep (kit z), 0.6 tall (kit y): Forma box(x, kitZ, kitY)
  const s = await m.forma(`b = box(0.2, 0.4, 0.6, at=${fp(1, 2, 3)})\n_helper = box(1, 1, 1)`);
  assert.deepEqual(Object.keys(s), ['b'], '_helper must stay inside Forma');
  s.b.computeBoundingBox();
  const { min, max } = s.b.boundingBox, near = (a, b) => Math.abs(a - b) < 1e-4;
  assert.ok(near(min.x, 0.9) && near(max.x, 1.1) && near(min.y, 1.7) && near(max.y, 2.3) && near(min.z, 2.8) && near(max.z, 3.2), `bbox ${JSON.stringify([min, max])}`);
  assert.ok(s.b.attributes.uv, 'Forma geometry gets meter UVs');
  assert.throws(() => s.nope, /no part "nope". Parts: b/);
  m.group('hinge', { at: [1, 2, 2.8] });
  m.part('flap', s.b, { parent: 'hinge', anchor: 'world' });
  const pos = m.node('flap').getMesh().listPrimitives()[0].getAttribute('POSITION');
  assert.ok(near(pos.getMin([])[2], 0) && near(pos.getMax([])[2], 0.4), 'geometry offset by the pivot so it stays put in the world');
  await assert.rejects(m.forma('x = box(1, 1, 1) | cut(nope)'), /forma: line 1: unknown identifier/);
});

test('spec frame: ground and front for a game that is not bottom-center +Z', async () => {
  const { model } = await import(path.join(SKILL, 'scripts', 'kit.mjs'));
  const m = model('framed');
  m.part('hull', m.box(1, 0.5, 3), { at: [0, -1, 0], anchor: 'bottom' });        // stands on y=-1
  m.part('nose', m.cone(0.2, 0.5, 8), { at: [0, -0.6, -1.75], geoRot: [-90, 0, 0] }); // nose toward -Z
  const glb = path.join(tmp, 'framed.glb'); await m.write(glb);
  let r = run('validate.mjs', glb);
  assert.match(r.stdout, /\[NOT_GROUNDED\]/);
  fs.writeFileSync(path.join(tmp, 'framed.spec.json'), JSON.stringify({ frame: { front: '-z', ground: -1, origin: 'any' }, size: [1, 0.6, 3.5] }));
  r = run('validate.mjs', glb);
  assert.equal(r.status, 0, r.stdout);
  assert.doesNotMatch(r.stdout, /NOT_GROUNDED|OFF_CENTER/);
  fs.writeFileSync(path.join(tmp, 'framed.spec.json'), JSON.stringify({ frame: { front: 'nose' } }));
  assert.match(run('validate.mjs', glb).stdout, /\[BAD_FRAME\] frame.front "nose"/);
  fs.writeFileSync(path.join(tmp, 'framed.spec.json'), JSON.stringify({ frame: { front: '-z', ground: -1 } }));
  const l = run('look.mjs', glb, '--view', 'front', '--out', path.join(tmp, 'framed.png'));
  assert.equal(l.status, 0, l.stdout + l.stderr);
});

test('Z_FIGHT: an overlay skin sharing an end cap fails; the same shape partitioned passes', async () => {
  const { model, fp } = await import(path.join(SKILL, 'scripts', 'kit.mjs'));
  // body 2 m long (z -1..1); overlay = the body grown 2 cm in x/y but with the SAME z ends -> coplanar end caps
  const overlay = model('zf_overlay');
  let s = await overlay.forma(`body = box(1, 2, 1, at=${fp(0, 0.5, 0)})\n_skin = box(1.04, 2, 1.04, at=${fp(0, 0.5, 0)})\npaint = _skin | intersect(box(2, 3, 0.4, at=${fp(0, 0.2, 0)}))`);
  overlay.part('body', s.body, { anchor: 'world', color: '#ffcc00' });
  overlay.part('paint', s.paint, { anchor: 'world', color: '#cc2200' });
  const a = path.join(tmp, 'zf_overlay.glb'); await overlay.write(a);
  assert.match(run('validate.mjs', a).stdout, /\[Z_FIGHT\] body and paint/);
  // partition: body minus the band, band = body ∩ band; they meet back-to-back and tile the surface
  const part = model('zf_partition');
  s = await part.forma(`_b = box(1, 2, 1, at=${fp(0, 0.5, 0)})\n_band = box(2, 3, 0.4, at=${fp(0, 0.2, 0)})\nbody = _b | cut(_band)\npaint = _b | intersect(_band)`);
  part.part('body', s.body, { anchor: 'world', color: '#ffcc00' });
  part.part('paint', s.paint, { anchor: 'world', color: '#cc2200' });
  const b = path.join(tmp, 'zf_partition.glb'); await part.write(b);
  assert.doesNotMatch(run('validate.mjs', b).stdout, /Z_FIGHT/);
});

test('Forma shapes come back indexed (shared corners), not one vertex per triangle corner', async () => {
  const { model } = await import(path.join(SKILL, 'scripts', 'kit.mjs'));
  const s = await model('ix').forma('ball = sphere(1, segs=24) | smooth(angle=60)');
  const g = s.ball, tris = g.index.count / 3;
  assert.ok(g.index && g.attributes.position.count < tris * 1.5, `${g.attributes.position.count} verts for ${tris} tris`);
});

test('look --tile renders bigger tiles', async () => {
  const { PNG } = await import('pngjs');
  const out = path.join(tmp, 'tile.png');
  const r = run('look.mjs', path.join(tmp, 'pig.glb'), '--view', 'front', '--tile', '700', '--out', out);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(PNG.sync.read(fs.readFileSync(out)).width >= 700);
});
