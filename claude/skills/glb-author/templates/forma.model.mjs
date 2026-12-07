// Template: smooth vehicle body from Forma, assembled with the kit (pivots, hinges, wheels, sockets, clips).
// Forma makes the curved solids (lofted fuselage, rounded wing and tail); the kit owns nodes, pivots, materials,
// UVs and clips. Copy next to the game's models, rename, edit. Run: node bushplane.model.mjs
// Origin bottom-center, +Y up, front (the nose) faces +Z, +X is the plane's LEFT, meters.
//
// Forma is Z-up: write every point into a script with fp(x, y, z) (kit frame in, Forma text out). A Forma box is
// box(xSize, kitDepthZ, kitHeightY) because Forma's y axis is the kit's -z and its z axis is the kit's y.
import { model, fp } from '../scripts/kit.mjs'; // in a copy: absolute path to glb-author/scripts/kit.mjs

const m = model('bushplane');

// numbers first: every placement below derives from these
const WHEEL_R = 0.2, NOSE_WHEEL_R = 0.16, MAIN_X = 0.72, MAIN_Z = 0.25, NOSE_Z = 1.75;
const WING_Y = 1.57, WING_SPAN = 7, WING_CHORD = 1.2, WING_T = 0.15;
const TAIL_Y = 1.05, STAB_LE = -2.0, TAIL_HINGE = -2.55, TAIL_TE = -2.85, STAB_SPAN = 2.2;
const HUB = [0, 0.86, 2.08];

// Fuselage cross-sections, tail to nose: [z, halfWidth, bottomY, topY]. A loft blends between them.
const FUSE = [[-2.9, 0.07, 0.98, 1.12], [-1.6, 0.26, 0.72, 1.22], [-0.4, 0.48, 0.5, 1.48], [0.7, 0.5, 0.48, 1.5], [1.3, 0.47, 0.52, 1.28]];
const COWL = [[1.27, 0.475, 0.515, 1.285], [1.8, 0.4, 0.58, 1.14], [2.02, 0.27, 0.68, 1.03]];
// a rounded-box section (superellipse, n=2 is an ellipse, higher is squarer), [x, y] counter-clockwise
const section = (w, yb, yt, n = 2.7, N = 32) => Array.from({ length: N }, (_, i) => {
  const t = 2 * Math.PI * i / N, c = Math.cos(t), s = Math.sin(t), ym = (yb + yt) / 2;
  return [w * Math.sign(c) * Math.abs(c) ** (2 / n), ym + (yt - ym) * Math.sign(s) * Math.abs(s) ** (2 / n)];
});
// loft along the kit's z: Forma lofts along its own z, so rot(90,0,0) lays it along the body (station = kit z)
const loft = st => `loft([${st.map(([z, w, yb, yt]) => `(${z}, [${section(w, yb, yt).map(([x, y]) => `(${x.toFixed(4)}, ${y.toFixed(4)})`).join(', ')}])`).join(', ')}], segs=48) | rot(90,0,0)`;

// Every named Forma part comes back as kit-frame geometry, in place; names starting with _ stay inside Forma.
// Paint and glass PARTITION a solid: body = solid minus region, windows = solid ∩ region. They tile the surface
// flush, with nothing hidden or coplanar (an inflated overlay skin draws twice and z-fights where faces coincide).
const s = await m.forma(`
_fuse = ${loft(FUSE)}
_glassBand = box(2, 1.15, 0.38, at=${fp(0, 1.2, 0.1)})
body = _fuse | cut(_glassBand) | smooth(angle=40)
windows = _fuse | intersect(_glassBand) | smooth(angle=40)
cowl = ${loft(COWL)} | smooth(angle=40)
wing = box(${WING_SPAN}, ${WING_CHORD}, ${WING_T}, at=${fp(0, WING_Y, 0)}) | bevel(all, 0.05, segs=2) | smooth(angle=40)
stab = box(${STAB_SPAN}, ${STAB_LE - TAIL_HINGE}, 0.07, at=${fp(0, TAIL_Y, (STAB_LE + TAIL_HINGE) / 2)}) | bevel(all, 0.025, segs=2) | smooth(angle=40)
elevator = box(${STAB_SPAN}, ${TAIL_HINGE - TAIL_TE - 0.01}, 0.055, at=${fp(0, TAIL_Y, (TAIL_HINGE + TAIL_TE) / 2 - 0.005)}) | bevel(all, 0.02, segs=2) | smooth(angle=40)
fin = box(0.07, 0.6, 0.75, at=${fp(0, 1.45, (STAB_LE + TAIL_HINGE) / 2 - 0.05)}) | bevel(all, 0.025, segs=2) | smooth(angle=40)
rudder = box(0.055, ${TAIL_HINGE - TAIL_TE - 0.01}, 0.7, at=${fp(0, 1.47, (TAIL_HINGE + TAIL_TE) / 2 - 0.005)}) | bevel(all, 0.02, segs=2) | smooth(angle=40)
spat = sphere(1, segs=20) | scale(0.11, 0.32, 0.15) | move${fp(0, WHEEL_R + 0.1, 0.03)}
`);

// Fixed parts: anchor 'world' keeps Forma geometry exactly where the script built it
m.part('body', s.body, { anchor: 'world', color: '#f2f0ea', roughness: 0.5 });
m.part('cowl', s.cowl, { anchor: 'world', color: '#c8361f', roughness: 0.45 });
m.part('windows', s.windows, { anchor: 'world', color: '#1c2633', roughness: 0.15 });
m.part('wing', s.wing, { anchor: 'world', color: '#f2f0ea', roughness: 0.5 });
m.part('stab', s.stab, { anchor: 'world', color: '#f2f0ea', roughness: 0.5 });
m.part('fin', s.fin, { anchor: 'world', color: '#c8361f', roughness: 0.45 });

// Control surfaces: a pivot node ON the hinge line; the surface stays where Forma built it (anchor 'world'),
// so rotating the pivot swings it about the hinge. Elevator hinges about x, rudder about y.
m.group('elevator_hinge', { at: [0, TAIL_Y, TAIL_HINGE] });
m.part('elevator', s.elevator, { parent: 'elevator_hinge', anchor: 'world', color: '#c8361f', roughness: 0.45 });
m.group('rudder_hinge', { at: [0, 1.47, TAIL_HINGE] });
m.part('rudder', s.rudder, { parent: 'rudder_hinge', anchor: 'world', color: '#f2f0ea', roughness: 0.5 });

// Lift struts and gear legs: plain kit beams from point A to point B
for (const x of [-1, 1]) m.beam(`strut_${x > 0 ? 'L' : 'R'}`, [x * 0.42, 0.62, 0.05], [x * 2.1, WING_Y - 0.06, 0.05], { size: 0.05, round: true, color: '#8a8f96' });

// Wheels: each on its own axle node so it can spin; sides a multiple of 4 so a corner touches the ground.
// One spat shape from Forma, reused on every main wheel (anchor 'center' re-centres it on the axle node).
for (const [id, x, z, r] of [['L', MAIN_X, MAIN_Z, WHEEL_R], ['R', -MAIN_X, MAIN_Z, WHEEL_R], ['N', 0, NOSE_Z, NOSE_WHEEL_R]]) {
  const axle = m.group(`wheel_${id}`, { at: [x, r, z] });
  m.part(`tire_${id}`, m.cyl(r, r, 0.12, 12), { parent: axle, geoRot: [0, 0, 90], color: '#2b2b2e' });
  m.part(`hub_${id}`, m.cyl(r * 0.45, r * 0.45, 0.14, 8), { parent: axle, geoRot: [0, 0, 90], color: '#b8bcc2' });
  const top = id === 'N' ? [0, 0.6, NOSE_Z] : [x * 0.45, 0.55, z];
  m.beam(`leg_${id}`, top, [x, r + 0.08, z], { size: 0.06, round: true, color: '#8a8f96' });
  if (id !== 'N') m.part(`spat_${id}`, s.spat, { world: [x, r + 0.1, z + 0.03], color: '#c8361f', roughness: 0.45 });
}

// Propeller on a hub node at the prop axis. ONE red tip makes the spin readable in the anim filmstrip.
const hub = m.group('prop', { at: HUB });
m.part('spinner', m.cone(0.13, 0.26, 12), { parent: hub, geoRot: [90, 0, 0], anchor: 'back', color: '#c8361f' });
m.part('blades', m.box(0.12, 1.6, 0.04), { parent: hub, at: [0, 0, 0.03], color: '#2f3237' });
m.part('blade_tip', m.box(0.125, 0.15, 0.045), { parent: hub, at: [0, 0.735, 0.03], color: '#e8c12a' }); // 1 cm past the blade end: flush ends z-fight

// Sockets: empties the game finds with getObjectByName
m.socket('Socket_Pilot', { at: [0, 1.05, 0.35] });
m.socket('Socket_Exhaust', { at: [0.25, 0.62, 1.55] });

// Clips: the prop spins about z (its axis); the controls rock about their hinges
m.clip('Spin', { duration: 0.5, loop: true }, { prop: { rot: [[0, [0, 0, 0]], [0.5, [0, 0, 360]]] } });
m.clip('Controls', { duration: 2, loop: true }, {
  elevator_hinge: { rot: m.wave([20, 0, 0]) },
  rudder_hinge: { rot: m.wave([0, 20, 0], { phase: 0.25 }) },
});

await m.write(new URL('./bushplane.glb', import.meta.url).pathname);
