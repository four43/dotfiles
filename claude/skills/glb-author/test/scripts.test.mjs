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

test('kit combine drops a lathe pole\'s degenerate triangles; a part named like its model gets a clear error', async () => {
  const { model } = await import(path.join(SKILL, 'scripts', 'kit.mjs'));
  const m = model('lamp');
  const g = m.combine([{ geo: m.lathe([[0, 0], [0.3, 0], [0.2, 0.5], [0, 0.5]], 8), color: '#ff0000' }]);
  const N = g.attributes.normal;
  for (let i = 0; i < N.count; i++) assert.ok(Math.hypot(N.getX(i), N.getY(i), N.getZ(i)) > 0.5, `zero-length normal at vertex ${i}`);
  assert.throws(() => m.part('lamp', m.box(1, 1, 1)), /model's own name/);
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

test('Manifold: csg, split and paint give closed, vertex-coloured, single-material parts with clean seams', async () => {
  const { model, fp } = await import(path.join(SKILL, 'scripts', 'kit.mjs'));
  const m = model('mf');
  const s = await m.forma(`body = sphere(1, segs=32) | scale(0.6, 1.6, 0.5) | move${fp(0, 0.5, 0)} | smooth(angle=50)\nband = box(2, 0.5, 2, at=${fp(0, 0.5, 0.3)})`);
  const painted = await m.paint(s.body, [{ region: s.band, color: '#c8281e' }], { base: '#f4c20d' });
  assert.ok(painted.attributes.color && painted.index, 'paint returns indexed geometry with vertex colours');
  m.part('hull', painted, { anchor: 'world' });
  const holed = await m.csg(m.box(1, 1, 1), 'subtract', m.cyl(0.3, 0.3, 2, 16), { smooth: 0 });
  m.part('holed', holed, { world: [2, 0.5, 0], anchor: 'none' });
  const { inside, outside } = await m.split(m.box(1, 1, 1), m.box(2, 2, 2).translate(1, 0, 0));
  assert.ok(inside && outside);
  await assert.rejects(m.csg(m.box(1, 1, 1), 'xor', m.box(1, 1, 1)), /must be subtract \| intersect \| union/);
  const out = path.join(tmp, 'mf.glb'); await m.write(out);
  const r = run('validate.mjs', out);
  assert.equal(r.status, 0, r.stdout);
  assert.doesNotMatch(r.stdout, /SLIVER|T_JUNCTION|SHADING_SEAM|Z_FIGHT|OPEN_SHELL/);
  const { readDoc } = await import(path.join(SKILL, 'scripts', 'lib.mjs'));
  const doc = await readDoc(out);
  assert.equal(doc.getRoot().listMaterials().length, 1, 'vertex-coloured parts share one white material');
  assert.ok(doc.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute('COLOR_0'));
});

test('quality checks: shading seam from separately-shaded pieces, T-junction, and none on m.combine', async () => {
  const { model, THREE } = await import(path.join(SKILL, 'scripts', 'kit.mjs'));
  const { mergeGeometries } = await import(path.join(SKILL, 'node_modules/three/examples/jsm/utils/BufferGeometryUtils.js'));
  const m = model('q');
  const ball = m.sphere(1, 24, 16);
  const { inside, outside } = await m.split(ball, m.box(3, 3, 3).translate(1.5, 0, 0)); // each half gets its own normals
  const seamy = mergeGeometries([inside, outside]); seamy.userData.ownNormals = true;
  m.part('seamy', seamy, { world: [0, 1, 0], anchor: 'none' });
  m.part('combined', m.combine([{ geo: inside, color: '#ff0000' }, { geo: outside, color: '#0000ff' }]), { world: [3, 1, 0], anchor: 'none' });
  // a flat sheet with a T-junction: vertex (1,1) sits on the big triangle's long edge
  const tj = new THREE.BufferGeometry();
  tj.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 2, 0, 0, 0, 2, 0, 2, 0, 0, 2, 2, 0, 1, 1, 0, 1, 1, 0, 2, 2, 0, 0, 2, 0], 3));
  tj.computeVertexNormals();
  m.part('tj', tj, { world: [6, 0, 0], anchor: 'none', doubleSided: true });
  const out = path.join(tmp, 'q.glb'); await m.write(out);
  const r = run('validate.mjs', out).stdout;
  assert.match(r, /\[SHADING_SEAM\] seamy/);
  assert.doesNotMatch(r, /\[SHADING_SEAM\] combined/);
  assert.match(r, /\[T_JUNCTION\] tj: 1 /);
});

test('optimize.mjs --join --meshopt keeps sockets, pivots and loop clips; --simplify makes an LOD', () => {
  const src = path.join(tmp, 'bushplane.glb'), out = path.join(tmp, 'bush-opt.glb'), lod = path.join(tmp, 'bush-lod.glb');
  let r = run('optimize.mjs', src, out, '--join', '--meshopt');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const [, before, after] = r.stdout.match(/draw calls (\d+) -> (\d+)/);
  assert.ok(+after < +before, r.stdout);
  r = run('validate.mjs', out);
  assert.equal(r.status, 0, r.stdout);
  const ins = run('inspect.mjs', out).stdout;
  for (const n of ['Socket_Pilot', 'Socket_Exhaust', 'elevator_hinge', 'rudder_hinge', 'prop']) assert.match(ins, new RegExp(n));
  r = run('optimize.mjs', src, lod, '--simplify', '0.5');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const [, t0, t1] = r.stdout.match(/tris (\d+) -> (\d+)/);
  assert.ok(+t1 < +t0, r.stdout);
  assert.equal(run('look.mjs', out, '--view', '34', '--out', path.join(tmp, 'opt.png')).status, 0, 'look reads meshopt files');
});

test('collide.mjs splits a concave part into several convex hulls (CoACD)', { skip: !fs.existsSync(path.join(SKILL, '.venv', 'bin', 'python')) && 'no .venv (see SKILL.md setup)' }, async () => {
  const { model } = await import(path.join(SKILL, 'scripts', 'kit.mjs'));
  const m = model('bracket');
  // a U: one solid with a slot cut out of it, so no single convex hull fits it
  const u = await m.csg(m.box(1.2, 0.8, 0.3), 'subtract', m.box(0.6, 0.8, 0.5).translate(0, 0.3, 0), { smooth: 0 });
  m.group('part_bracket');
  m.part('bracket_body', u, { parent: 'part_bracket', anchor: 'none' });
  const glb = path.join(tmp, 'bracket.glb'); await m.write(glb);
  const out = path.join(tmp, 'bracket.hulls.json'), prev = path.join(tmp, 'bracket-hulls.glb');
  const cols = path.join(tmp, 'bracket.col.glb');
  const r = run('collide.mjs', glb, '--threshold', '0.03', '--out', out, '--preview', prev, '--col-nodes', cols);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const hulls = JSON.parse(fs.readFileSync(out, 'utf8')).part_bracket;
  assert.ok(hulls.length >= 3, `a U needs at least 3 hulls, got ${hulls.length}`);
  assert.ok(hulls.every(h => h.length % 3 === 0 && h.length / 3 <= 64));
  assert.ok(fs.statSync(prev).size > 1000);
  // lion-hawk convention: col-hull-* leaves under the part's mesh (the bake's parts are mesh nodes)
  const ins = run('inspect.mjs', cols).stdout;
  assert.equal((ins.match(/- col-hull-part_bracket-\d+ \[mesh\]/g) ?? []).length, hulls.length, ins);
});

test('look --ref puts the reference image left of the sheet', async () => {
  const { PNG } = await import('pngjs');
  const ref = path.join(tmp, 'ref.png'), refImg = new PNG({ width: 200, height: 100 });
  for (let i = 0; i < refImg.data.length; i += 4) refImg.data.set([0, 0, 255, 255], i);
  fs.writeFileSync(ref, PNG.sync.write(refImg));
  const plain = path.join(tmp, 'plain.png'), withRef = path.join(tmp, 'withref.png');
  assert.equal(run('look.mjs', path.join(tmp, 'pig.glb'), '--out', plain).status, 0);
  const r = run('look.mjs', path.join(tmp, 'pig.glb'), '--ref', ref, '--out', withRef);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const a = PNG.sync.read(fs.readFileSync(plain)), b = PNG.sync.read(fs.readFileSync(withRef));
  assert.equal(b.height, a.height);
  assert.equal(b.width, a.width + a.height * 2, 'reference scaled to the sheet height, 2:1');
  const px = (b.height - 5) * b.width * 4; assert.deepEqual([...b.data.subarray(px, px + 3)], [0, 0, 255], 'reference pixels at the left');
  assert.equal(run('look.mjs', path.join(tmp, 'pig.glb'), '--ref', path.join(tmp, 'nope.png')).status, 2);
});

// Blender: needs `blender` or the flatpak; the flatpak cannot see /tmp, so this one works under ~/.cache
const hasBlender = spawnSync('sh', ['-c', 'command -v blender || flatpak info org.blender.Blender']).status === 0;
test('blender: the crate template builds a master and its levels; both validate and lods.mjs passes the levels', { skip: !hasBlender && 'no Blender' }, () => {
  const dir = fs.mkdtempSync(path.join(os.homedir(), '.cache', 'glb-author-blender-'));
  try {
    fs.copyFileSync(path.join(SKILL, 'templates', 'crate.blend.py'), path.join(dir, 'crate.blend.py'));
    const b = spawnSync('bash', [path.join(SKILL, 'blender', 'run.sh'), path.join(dir, 'crate.blend.py')], { encoding: 'utf8' });
    assert.equal(b.status, 0, b.stdout + b.stderr);
    assert.match(b.stdout, /\[master\] crate: \d+ tris.*; ok/);
    assert.match(b.stdout, /levels lod0 \d+, lod1 \d+, lod2 \d+, lod3 6/);
    for (const g of ['crate_master.glb', 'crate.glb']) {
      const r = run('validate.mjs', path.join(dir, g));
      assert.equal(r.status, 0, r.stdout);
      assert.doesNotMatch(r.stdout, /BELOW_GROUND|NO_UV|OPEN_SHELL/);
    }
    const l = run('lods.mjs', path.join(dir, 'crate.glb'));
    assert.equal(l.status, 0, l.stdout + l.stderr);
    assert.match(l.stdout, /suggested distances .*: \[[\d., ]+\]/);
    const far = run('lods.mjs', path.join(dir, 'crate.glb'), '--distances', '1,2,3,4');
    assert.equal(far.status, 1, 'switching to the cards at 3 m must fail');
    assert.match(far.stdout, /\[LOD_LOOKS_DIFFERENT\] lod3 at 3 m/);
    assert.ok(fs.statSync(path.join(dir, 'look', 'crate-blender.png')).size > 50000);
    // a master that crosses itself (a spindle torus) stops the build
    fs.writeFileSync(path.join(dir, 'bad.blend.py'), `import bpy, os, lib
lib.reset()
bpy.ops.mesh.primitive_torus_add(major_radius=0.3, minor_radius=0.5)
lib.bake_export(bpy.context.active_object, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'bad.glb'))
`);
    const bad = spawnSync('bash', [path.join(SKILL, 'blender', 'run.sh'), path.join(dir, 'bad.blend.py')], { encoding: 'utf8', env: { ...process.env, PREVIEW: '0' } });
    assert.match(bad.stdout, /\[master\] Torus: .*ERRORS: \d+ face pairs crossing within one piece/);
    assert.ok(!fs.existsSync(path.join(dir, 'bad.glb')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('spec details: malformed entries fail DETAIL_SPEC, missing nodes fail, a close-up model without them warns', () => {
  const glb = path.join(tmp, 'wagon.glb'), spec = path.join(tmp, 'details.spec.json');
  const crops = { side: [10, 20, 30, 40] };
  fs.writeFileSync(spec, JSON.stringify({ detail: 'close-up' }));
  assert.match(run('validate.mjs', glb, '--spec', spec).stdout, /\[NO_DETAILS\]/);
  fs.writeFileSync(spec, JSON.stringify({ details: [{ name: 'lamp', check: 'FRONT: a lamp', crops: { side: [1, 2] } }, { name: 'hitch', crops, check: 'x', nodes: ['no_such_node'] }] }));
  let r = run('validate.mjs', glb, '--spec', spec);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /\[DETAIL_SPEC\] details\[0\] "lamp": needs "crops"/);
  assert.match(r.stdout, /\[MISSING_NODE\] details\[1\] "hitch": "no_such_node"/);
  fs.writeFileSync(spec, JSON.stringify({ detail: 'close-up', details: [{ name: 'hitch', crops, focus: [0, 0.3, 1.2, 0.4], check: '3/4: hitch ring' }] }));
  r = run('validate.mjs', glb, '--spec', spec);
  assert.doesNotMatch(r.stdout, /DETAIL_SPEC|NO_DETAILS/);
  assert.match(r.stdout, /details: 1 listed \(hitch\)/);
});

test('look --focus frames a point or a node with the whole model drawn; --eye renders from a socket', async () => {
  const glb = path.join(tmp, 'wagon.glb');
  let r = run('look.mjs', glb, '--focus', '0,0.5,0,0.3', '--view', 'front', '--out', path.join(tmp, 'focus.png'));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /bbox min \[-0\.30,0\.20,-0\.30\] max \[0\.30,0\.80,0\.30\]/);
  assert.equal(run('look.mjs', glb, '--focus', 'nope', '--out', path.join(tmp, 'f2.png')).status, 1);
  r = run('look.mjs', glb, '--eye', 'Socket_Hitch', '--out', path.join(tmp, 'eye.png'));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(fs.existsSync(path.join(tmp, 'eye.png')));
  assert.equal(run('look.mjs', glb, '--eye', 'nope', '--out', path.join(tmp, 'e2.png')).status, 1);
});

test('imagegen.mjs builds the request from STYLE.md + OBJECT.md, writes the image and its sidecar; blueprint sends no style images', async () => {
  const sharp = (await import('sharp')).default;
  const http = await import('node:http');
  const { execFile } = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(tmp, 'imagegen-'));
  const img = (f, rgb, w = 3000) => sharp({ create: { width: w, height: 1000, channels: 3, background: rgb } }).jpeg().toFile(path.join(dir, f));
  await img('a.jpeg', '#f9d279'); await img('b.jpeg', '#cb753f'); await img('pal.jpeg', '#7d543b'); await img('hero.jpeg', '#2b9a9a', 800);
  fs.writeFileSync(path.join(dir, 'STYLE.md'), [
    '#### Prompt Block (60 Words)', '', '> Cozy toy style,', '> golden light.', '',
    '#### Vehicle Prompt Block', '', '> Plump fuselage.', '',
    '#### Blueprints', '', '> Pure black line art on white.', '',
    '#### Texture References', '', '> Flat neutral light.', '',
    '### Reference Images', '', '| Use | Images | Notes |', '| --- | --- | --- |',
    '| **Vehicle style** | `a.jpeg`, `b.jpeg` | x |', '| **Palette & materials** | `pal.jpeg` | x |', ''].join('\n'));
  fs.writeFileSync(path.join(dir, 'OBJECT.md'), ['# Twin', '', '#### Object Prompt Block', '', '> Twin-prop, 3 blades.', '',
    '#### Generation', '', '- Style: `STYLE.md`', '- Style refs: Vehicle style', '- Style blocks: Prompt Block, Vehicle Prompt Block', '- Design: `hero.jpeg`', ''].join('\n'));
  const png = await sharp({ create: { width: 64, height: 36, channels: 3, background: '#ffffff' } }).png().toBuffer();
  const got = [];
  const server = http.createServer((req, res) => {
    let b = ''; req.on('data', c => b += c); req.on('end', () => {
      got.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(b) });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64'), media_type: 'image/png' }], usage: { cost: 0.04 } }));
    });
  });
  await new Promise(r => server.listen(0, r));
  const env = { ...process.env, OPENROUTER_API_KEY: 'k', OPENROUTER_BASE_URL: `http://127.0.0.1:${server.address().port}/api/v1` };
  const gen = (...a) => new Promise(r => execFile('node', [path.join(SKILL, 'scripts', 'imagegen.mjs'), '--object', path.join(dir, 'OBJECT.md'), ...a], { env, encoding: 'utf8' }, (e, stdout, stderr) => r({ code: e?.code ?? 0, out: stdout + stderr })));
  try {
    const art = await gen('--prompt', 'concept', '--out', path.join(dir, 'out', 'c1.jpg'));
    assert.equal(art.code, 0, art.out);
    const b = got[0].body;
    assert.equal(got[0].url, '/api/v1/images'); assert.equal(got[0].auth, 'Bearer k');
    assert.equal(b.model, 'google/gemini-nano-banana-3');
    assert.equal(b.input_references.length, 3, 'two style images + the design');
    assert.match(b.prompt, /Images 1-2: STYLE references only \(a\.jpeg, b\.jpeg\)[\s\S]*Image 3: THE DESIGN \(hero\.jpeg\)/);
    assert.match(b.prompt, /Cozy toy style, golden light\.[\s\S]*Plump fuselage\.[\s\S]*Twin-prop, 3 blades\.[\s\S]*Task:\nconcept/);
    const first = await sharp(Buffer.from(b.input_references[0].image_url.url.split(',')[1], 'base64')).metadata();
    assert.equal(Math.max(first.width, first.height), 1536, 'references are scaled down to 1536 px');
    assert.ok(fs.existsSync(path.join(dir, 'out', 'c1.png')), 'extension follows the returned media type');
    const side = JSON.parse(fs.readFileSync(path.join(dir, 'out', 'c1.png.json'), 'utf8'));
    assert.equal(side.cost, 0.04); assert.deepEqual(side.size, [64, 36]);

    const bp = await gen('--preset', 'blueprint', '--prompt', 'three-view', '--out', path.join(dir, 'tv.png'));
    assert.equal(bp.code, 0, bp.out);
    assert.equal(got[1].body.input_references.length, 1, 'blueprint sends the design only');
    assert.match(got[1].body.prompt, /Pure black line art on white\./); assert.doesNotMatch(got[1].body.prompt, /golden light/);

    const tx = await gen('--preset', 'texture', '--prompt', 'livery', '--out', path.join(dir, 'tx.png'));
    assert.equal(tx.code, 0, tx.out);
    assert.equal(got[2].body.input_references.length, 2, 'texture sends the palette + design');
    assert.match(got[2].body.prompt, /PALETTE and MATERIAL references only \(pal\.jpeg\)[\s\S]*Flat neutral light\./);

    const bad = await gen('--refs', 'Nope', '--prompt', 'x', '--out', path.join(dir, 'x.png'));
    assert.equal(bad.code, 2); assert.match(bad.out, /no Reference Images row "Nope". Rows: "Vehicle style", "Palette & materials"/);
    assert.equal(got.length, 3, 'a bad request is never sent');
  } finally { server.close(); }
});
