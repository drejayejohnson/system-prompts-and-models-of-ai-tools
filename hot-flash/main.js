// Hot Flash — a Sci-Fi Sitcom Toon about menopause
import { clamp, lerp, seg, ss, eo, ei, back, spring, hash, TAU } from '/core/lib.js';
import { W, H, INK, init, frame, g, push, pop, translate, rotate, scale, shape, fillOnly, stroke, ell, arc, rr, rect, spline, dot, text, screenRect, reset } from './toon.js';
import { loretta, neecy, teaGlass, GLOW, GLOW2 } from './chars.js';
import * as Wd from './worlds.js';
import { DUR, q, VO, SHOTS, shotAt, WIPES, TAGS, T, CUES, CREDITS } from './story.js';

init(document.getElementById('c'));
const J = async f => { try { const r = await fetch(f); if (r.ok) return await r.json(); } catch (e) { } return null; };
const LINES = await J('lines.json'), DURS = (await J('voices/dur.json')) || {}, LIPS = (await J('voices/lips.json')) || {};
const LINE = Object.fromEntries(LINES.map(l => [l.id, l]));
const vdur = id => DURS[id] ?? LINE[id].text.length * .07;

// —— lip sync (12 fps) ——
function talk(who, t) {
  const tq = q(t);
  for (const [id, t0] of Object.entries(VO)) {
    if (LINE[id].who !== who) continue;
    if (tq >= t0 && tq < t0 + vdur(id)) {
      const k = Math.floor((tq - t0) * 24), lp = LIPS[id];
      const o = lp ? (lp.o[k] ?? 0) : .4, b = lp ? (lp.b[k] ?? .5) : .5;
      return { o, w: .8 + .45 * b - .2 * o, talking: true };
    }
  }
  return { o: 0, w: 1, talking: false };
}
const blinkCycle = (t, period, seed) => { const k = Math.floor(t * 12), c = Math.floor(k / period); return hash(c * 7.1 + seed) > .35 && (k % period) < 2; };
const popOpen = x => x <= 0 ? 0 : back(clamp(x / .3), 1.6);
function cam(cx, cy, z, shake = 0, t = 0) {
  reset(); translate(W / 2, H / 2);
  if (shake) { const f = Math.floor(t * 24); translate((hash(f) - .5) * shake * 2, (hash(f + 77) - .5) * shake * 2); }
  scale(z); translate(-cx, -cy);
}
const landSq = (t, tl) => { const u = t - tl; if (u < 0 || u > .5) return 1; return 1 - .22 * Math.exp(-u * 9) * Math.cos(u * 30); };
const arcPos = (t, t0, t1, a, b, h) => { const u = clamp((t - t0) / (t1 - t0)); return [lerp(a[0], b[0], u), lerp(a[1], b[1], u) - Math.sin(u * Math.PI) * h]; };
function sucked(P, t, t0, t1, px, py) {
  const u = ei(seg(t, t0, t1)); if (u <= 0) return P;
  return { ...P, x: lerp(P.x, px, u), y: lerp(P.y, py + 220, u), s: (P.s ?? 1) * (1 - u * .95), sq: 1 + u * .7, lean: (P.lean || 0) + u * .35 };
}
function spit(P, t, t0, tl, from, h = 140) {
  if (t < t0) return null;
  if (t < tl) { const [x, y] = arcPos(t, t0, tl, from, [P.x, P.y], h); const u = seg(t, t0, tl); return { ...P, x, y, sq: 1.25 - u * .25, s: (P.s ?? 1) * lerp(.4, 1, eo(u * 2)), armR: { h: [70, -160], bend: 30 }, armL: { h: [-70, -160], bend: -30 }, fanA: null, tea: P.tea }; }
  return { ...P, sq: (P.sq ?? 1) * landSq(t, tl) };
}
const wash = a => { if (a > 0) screenRect(GLOW, .12 * a); };

// —— poses ——
const FLOOR = 900, WF = 1000, LX = 740, NX = 1200;
const fanning = (tq, speed = 1) => ({ armR: { h: [66, -36], bend: 50 }, fanA: -.25 + .42 * Math.sin(tq * 14 * speed), fanS: .7 });
function L(t, o = {}) {
  const m = talk('LORETTA', t), tq = q(t);
  return { x: LX, y: FLOOR, face: 1, t, lid: .1, brow: .6, look: [.6, 0], blink: blinkCycle(t, 30, 1), mouth: { o: m.o * 1.1, w: m.w, sm: 0 },
    sq: 1 + .01 * Math.sin(tq * 2.6), headTilt: m.talking ? (m.o - .3) * .1 : Math.sin(tq * 1.4) * .03, nerv: .25, armR: { h: [20, 190], bend: 16 }, armL: { h: [-14, 190], bend: -16 }, ...o };
}
function N(t, o = {}) {
  const m = talk('NEECY', t), tq = q(t);
  return { x: NX, y: FLOOR, face: -1, t, lid: .45, look: [.4, 0], blink: blinkCycle(t, 40, 5), mouth: { o: m.o * .8, w: m.w, sm: -.1 },
    sq: 1 + .006 * Math.sin(tq * 1.8), headTilt: m.talking ? (m.o - .3) * .05 : 0, tea: 1, armR: { h: [36, 120], bend: 44 }, ...o };
}
// a slow deadpan sip: the glass comes up to the mouth on u 0→1→0
const sip = u => ({ armR: { h: [lerp(36, 52, u), lerp(120, -10, u)], bend: lerp(44, 70, u) }, teaA: lerp(0, -.5, u), lid: lerp(.45, .7, u) });
const sipAt = (tq, a, b) => { const u = Math.sin(clamp((tq - a) / (b - a)) * Math.PI); return tq > a && tq < b ? sip(ss(Math.min(1, u * 1.6))) : {}; };

function world(name, t, o = {}) {
  if (name === 'porch' || name === 'home') Wd.porch(t, o);
  else if (name === 'lava') Wd.lava(t);
  else if (name === 'ice') Wd.ice(t);
  else if (name === 'beige') Wd.beige(t);
}
function sandwich(x, y, a = 0) {
  push(); translate(x, y); rotate(a);
  shape(rr(-70, -10, 140, 30, 12), { fill: '#e8b56a', lw: 6 });
  shape(spline([[-76, -14], [-40, -26], [0, -14], [40, -28], [76, -14], [70, -4], [-70, -4]]), { fill: '#7cc94e', lw: 5 });
  shape(rr(-60, -26, 120, 14, 6), { fill: '#e8503a', lw: 5 });
  shape(rr(-72, -60, 144, 36, 16), { fill: '#e8b56a', lw: 6, shade: () => fillOnly(rect(-80, -44, 160, 30), '#c98e44', { boil: .3 }) });
  pop();
}

// ———————————————— shots ————————————————
const SH = {};
SH.porchTwo = (t, tq) => {
  cam(960, 440, lerp(1.12, 1.18, ss(seg(t, 0, 4))));
  world('porch', t);
  neecy(N(t, { look: [.5, -.05], ...sipAt(tq, 2.1, 3.5) }));
  loretta(L(t, { ...fanning(tq), steam: 1, sweat: t * 1.2, brow: .8, look: [.2, -.3] }));
};
SH.nCU1 = (t, tq) => {
  cam(NX - 30, FLOOR - 450, 2.35);
  world('porch', t);
  loretta(L(t, { ...fanning(tq), sweat: t * 1.2 }));
  neecy(N(t, { look: [.55, 0], lid: .5, ...(tq > 6.6 ? sipAt(tq, 6.6, 7.6) : {}) }));
};
SH.glow1 = (t, tq) => {
  const gl = ss(seg(t, T.glow1, T.glow1 + .9));
  cam(LX + 40, FLOOR - 520, lerp(2.0, 2.15, seg(t, 7.3, 8.4)));
  world('porch', t, { pink: gl * .6 });
  neecy(N(t, { look: [.6, 0] }));
  const dn = ss(seg(tq, 7.4, 7.8));
  loretta(L(t, { armR: { h: [lerp(66, 30, dn), lerp(-36, 150, dn)], bend: 40 }, fanA: lerp(-.25, .9, dn), fanS: .7, glow: gl, eyeS: 1 + gl * .25, pupil: 4.5 - gl * 1.6, look: [0, -.9 * gl], brow: .9, sweat: t * 2, steam: 1 }));
};
const PORCH_PORTAL = [380, 560];
SH.burst = (t, tq) => {
  const sh = 16 * (1 - seg(t, T.burst, T.burst + .45));
  cam(960, 520, 1.05, sh, t);
  world('porch', t, { pink: 1 });
  Wd.portal(...PORCH_PORTAL, 230, t, { open: popOpen(t - T.burst) });
  wash(1);
  neecy(N(t, { look: [.9, 0] }));
  const hop = seg(tq, T.burst + .02, T.burst + .4);
  loretta(L(t, { x: LX + eo(hop) * 50, y: FLOOR - Math.sin(hop * Math.PI) * 90, glow: 1, eyeS: 1.25, pupil: 3, look: [-.8, 0], brow: 1, armR: { h: [70, -150], bend: 30 }, armL: { h: [-70, -150], bend: -30 }, mouth: { o: .7, w: .9 }, sweat: t * 2 }));
};
SH.lCUpanic = (t, tq) => {
  const sh = t > 9.25 && t < 9.65 ? 10 : 0;
  cam(LX + 60, FLOOR - 560, 2.5, sh, t);
  world('porch', t, { pink: 1 });
  Wd.portal(...PORCH_PORTAL, 230, t);
  wash(1);
  const m = talk('LORETTA', t);
  loretta(L(t, { x: LX + 50, glow: 1, eyeS: 1.3, pupil: 2.8, look: [.1, 0], brow: 1, nerv: 1, mouth: { o: m.o * 1.7, w: m.w * 1.1, sm: -.5 }, armR: { h: [80, -120], bend: 30 }, armL: { h: [-60, -130], bend: -30 }, sweat: t * 2 }));
};
SH.nCU2 = (t, tq) => {
  const p = eo(seg(t, 10.1, 10.38));
  cam(lerp(LX + 60, NX - 30, p), lerp(FLOOR - 560, FLOOR - 450, p), lerp(2.5, 2.3, p));
  world('porch', t, { pink: 1 });
  Wd.portal(...PORCH_PORTAL, 230, t);
  wash(1);
  loretta(L(t, { x: LX + 50, glow: 1, eyeS: 1.2, pupil: 3, nerv: 1, brow: 1, sweat: t * 2, look: [.6, 0] }));
  const blouse = tq > 13.6 && tq < 14.5;
  neecy(N(t, { look: blouse ? [.1, .9] : [.6, 0], lid: .5, headTilt: blouse ? .12 : 0, ...(tq > 14.4 ? sipAt(tq, 14.4, 15.1) : {}) }));
};
SH.suck1 = (t, tq) => {
  cam(860, 540, 1.05);
  world('porch', t, { pink: 1 });
  Wd.portal(...PORCH_PORTAL, 230, t);
  wash(1);
  const lp = sucked(L(t, { glow: 1, eyeS: 1.3, pupil: 2.6, look: [-.8, 0], brow: 1, armR: { h: [80, -140], bend: 30 }, armL: { h: [-80, -140], bend: -30 }, mouth: { o: .8, w: .8 } }), t, T.suckL, T.suckL + .35, ...PORCH_PORTAL);
  if (t < T.suckL + .35) loretta(lp);
  let np = N(t, { look: [.8, 0] });
  if (tq > T.suckN - .25) { const w = seg(tq, T.suckN - .25, T.suckN + .1); np = { ...np, x: lerp(NX, 900, w), legL: [Math.sin(tq * 14) * 14, 0], legR: [-Math.sin(tq * 14) * 14, 0] }; }
  np = sucked(np, t, T.suckN + .1, T.suckN + .38, ...PORCH_PORTAL);
  if (t < T.suckN + .38) neecy(np);
};
SH.rush = (t) => {
  cam(PORCH_PORTAL[0], PORCH_PORTAL[1], lerp(1.05, 7, ei(seg(t, 15.75, 16.0))));
  world('porch', t, { pink: 1 });
  Wd.portal(...PORCH_PORTAL, 230, t);
};
// —— WORLD 2: lava ——
const LAVA_IN = [1500, 380];
SH.lavaWide = (t, tq) => {
  cam(960, 600, 1.0);
  world('lava', t);
  Wd.lavaSlug(1680, WF, t, { look: [-.8, 0] });
  const op = t < 16.6 ? popOpen(t - 16.0) : 1 - ei(seg(t, 16.6, 16.9));
  Wd.portal(...LAVA_IN, 150, t, { open: op });
  wash(op);
  const n = spit(N(t, { y: WF, x: 1180, look: [.6, 0] }), tq, T.lavaLandN - .3, T.lavaLandN, LAVA_IN, 100);
  const l = spit(L(t, { y: WF, x: 740, eyeS: 1.15, look: [.4, 0], brow: .9, sweat: t * 2, steam: 1, glow: .25 }), tq, T.lavaLandL - .3, T.lavaLandL, LAVA_IN, 160);
  if (n) neecy(n); if (l) loretta(l);
};
SH.lavaLCU = (t, tq) => {
  const sh = t > 17.85 && t < 18.3 ? 11 : 0;
  cam(740 + 50, WF - 560, 2.45, sh, t);
  world('lava', t);
  const m = talk('LORETTA', t);
  loretta(L(t, { y: WF, ...fanning(tq, 1.6), glow: .3, steam: 1, sweat: t * 2.5, eyeS: 1.25, pupil: 3, brow: 1, nerv: 1, mouth: { o: m.o * 1.6, w: m.w, sm: -.4 } }));
};
const LAVA_OUT = [400, 600];
SH.lavaTwo = (t, tq) => {
  cam(1000, 640, 1.32);
  world('lava', t);
  Wd.lavaRock(1330, WF);
  const go = t > T.glow2;
  const op = t < T.glow2 + .45 ? 0 : popOpen(t - T.glow2 - .45);
  Wd.portal(...LAVA_OUT, 200, t, { open: op });
  wash(op);
  Wd.lavaSlug(1540, WF, t, { look: [-.9, -.2], s: .8, sizzle: t > T.sizzle[0] && t < T.sizzle[1] + 1.2 ? 1 : 0 });
  let np = N(t, { x: 1220, y: WF, lean: -.12, lid: .65, look: [.6, 0], brow: .2, mouth: { o: talk('NEECY', t).o * .8, w: talk('NEECY', t).w, sm: .25 }, ...sipAt(tq, 20.0 + 1.5, 21.3) });
  np = sucked(np, t, T.suck2 + .18, T.suck2 + .45, ...LAVA_OUT);
  if (t < T.suck2 + .45) neecy(np);
  const gl = go ? ss(seg(t, T.glow2, T.glow2 + .4)) : .25;
  let lp = L(t, { x: 760, y: WF, ...(go ? { armR: { h: [80, -140], bend: 30 }, armL: { h: [-80, -140], bend: -30 } } : fanning(tq, 1.4)), glow: gl, steam: 1, sweat: t * 2.2, eyeS: go ? 1.3 : 1.1, pupil: go ? 2.6 : 4, brow: .9, look: go ? [-.8, 0] : [.6, 0] });
  lp = sucked(lp, t, T.suck2, T.suck2 + .32, ...LAVA_OUT);
  if (t < T.suck2 + .32) loretta(lp);
};
// —— WORLD 3: ice ——
const ICE_IN = [1480, 360];
SH.iceTwo = (t, tq) => {
  cam(lerp(990, 980, seg(t, 22.6, 28.9)), 630, lerp(1.34, 1.2, ss(seg(t, 23.2, 28.9))));
  world('ice', t);
  const sn = seg(t, T.sneeze, T.sneeze + .25);
  Wd.snowBlob(1650, WF, t, { look: [-.8, -.1], sneeze: sn > 0 && sn < 1 ? Math.sin(sn * Math.PI) : 0 });
  const op = t < 23.3 ? popOpen(t - 22.6) : 1 - ei(seg(t, 23.3, 23.6));
  Wd.portal(...ICE_IN, 150, t, { open: op });
  wash(op);
  const n = spit(N(t, { y: WF, x: 1200, look: [.6, 0], ...sipAt(tq, 27.6, 28.7) }), tq, T.iceLandN - .3, T.iceLandN, ICE_IN, 100);
  const shv = ss(seg(t, T.shiver, T.shiver + 1.0));
  const relief = t > 23.5 && t < T.shiver;
  const m = talk('LORETTA', t);
  const l = spit(L(t, { y: WF, x: 740, lid: relief ? .55 : .1, brow: relief ? .1 : .6 + .4 * shv, mouth: { o: m.o * 1.1, w: m.w, sm: relief ? .8 : -.3 * shv },
    armR: relief ? { h: [90, -60], bend: 40 } : shv > 0 ? { h: [-50, 90], bend: 60, fist: true } : undefined, armL: relief ? { h: [-90, -60], bend: -40 } : shv > 0 ? { h: [50, 90], bend: -60, fist: true } : undefined,
    shiver: shv, sweat: shv > 0 ? t * 1.6 : null, eyeS: 1 + .2 * shv, pupil: 4.5 - shv, look: shv > .5 ? [.6, 0] : [.2, -.2] }), tq, T.iceLandL - .3, T.iceLandL, ICE_IN, 150);
  if (n) neecy(n); if (l) loretta(l);
};
SH.iceNCU = (t, tq) => {
  cam(1200 - 30, WF - 450, 2.35);
  world('ice', t);
  loretta(L(t, { y: WF, x: 740, shiver: 1, sweat: t * 1.6, brow: 1, armR: { h: [-50, 90], bend: 60, fist: true }, armL: { h: [50, 90], bend: -60, fist: true } }));
  neecy(N(t, { x: 1200, y: WF, look: [.6, 0], lid: .5, ...(tq > 31.4 ? { mouth: { o: talk('NEECY', t).o * .8, w: talk('NEECY', t).w, sm: .3 } } : {}) }));
};
const ICE_OUT = [420, 600];
SH.iceGo = (t, tq) => {
  cam(960, 600, 1.12);
  world('ice', t);
  Wd.snowBlob(1650, WF, t, { look: [-.9, -.2] });
  const op = t < T.glow3 + .35 ? 0 : popOpen(t - T.glow3 - .35);
  Wd.portal(...ICE_OUT, 200, t, { open: op });
  wash(op);
  const gl = ss(seg(t, T.glow3, T.glow3 + .35));
  let lp = L(t, { y: WF, glow: gl, shiver: .6, eyeS: 1.3, pupil: 2.6, brow: 1, look: [-.8, 0], armR: { h: [80, -140], bend: 30 }, armL: { h: [-80, -140], bend: -30 } });
  lp = sucked(lp, t, T.suck3, T.suck3 + .3, ...ICE_OUT);
  let np = sucked(N(t, { y: WF, look: [.9, 0] }), t, T.suck3 + .15, T.suck3 + .45, ...ICE_OUT);
  if (t < T.suck3 + .45) neecy(np); if (t < T.suck3 + .3) loretta(lp);
};
// —— WORLD 4: beige (brain fog) ——
const BEIGE_IN = [1480, 360];
SH.beigeTwo = (t, tq) => {
  cam(lerp(980, 975, seg(t, 33.5, 40.7)), lerp(620, 570, ss(seg(t, 34.0, 40.7))), lerp(1.2, 1.5, ss(seg(t, 34.0, 40.7))));
  world('beige', t);
  const bl = seg(t, T.bunnyBlink[0], T.bunnyBlink[0] + .2), bl2 = seg(t, T.bunnyBlink[1], T.bunnyBlink[1] + .2);
  Wd.dustBunny(1560, WF, t, { blink: (bl > 0 && bl < 1) || (bl2 > 0 && bl2 < 1) ? 1 : .15, look: t > 38 ? [-.9, 0] : [0, 0] });
  const op = t < 34.1 ? popOpen(t - 33.5) : 1 - ei(seg(t, 34.1, 34.4));
  Wd.portal(...BEIGE_IN, 140, t, { open: op });
  wash(op);
  const lookN = tq > 38.0 ? [.6, 0] : [-.1, .05];
  const lookL = tq > 35.3 ? (tq > 36.9 ? [.6, 0] : [-.7, -.3]) : [-.1, .05];
  const n = spit(N(t, { y: WF, x: 1200, look: lookN, lid: .55, mouth: { o: talk('NEECY', t).o * .8, w: talk('NEECY', t).w, sm: -.2 } }), tq, T.beigeLandN - .3, T.beigeLandN, BEIGE_IN, 90);
  const l = spit(L(t, { y: WF, x: 740, look: lookL, lid: .3, brow: .3, nerv: 0, pupil: 3.5 }), tq, T.beigeLandL - .3, T.beigeLandL, BEIGE_IN, 120);
  if (n) neecy(n); if (l) loretta(l);
};
const moodCU = (t, tq, z, o, extra) => {
  cam(740 + 50, WF - 560, z, o.shake || 0, t);
  world('beige', t);
  extra && extra();
  const m = talk('LORETTA', t);
  loretta(L(t, { y: WF, blink: false, ...o, mouth: { o: m.o * (o.mo || 1.1), w: m.w, sm: o.sm } }));
};
SH.mood1 = (t, tq) => moodCU(t, tq, 2.55, { lid: .4, brow: .35, sm: .9, look: [.6, 0], armR: { h: [30, 100], bend: 60 }, armL: { h: [-10, 100], bend: -60 } });
SH.mood2 = (t, tq) => moodCU(t, tq, 3.05, { lid: .3, brow: -1.6, sm: -.7, mo: 1.6, eyeS: 1.15, pupil: 3, look: [.7, 0], steam: 1, shake: t > 42.2 && t < 42.6 ? 10 : 0, armR: { h: [40, 120], bend: 40, fist: true }, armL: { h: [-40, 120], bend: -40, fist: true } });
SH.mood3 = (t, tq) => moodCU(t, tq, 2.55, { lid: .2, brow: .5, sm: .7, look: [.6, -.1], armR: { h: [lerp(20, 110, eo(seg(tq, 43.1, 43.35))), lerp(190, -40, eo(seg(tq, 43.1, 43.35)))], bend: 40 }, prop: () => sandwich(0, 0, -.1) });
SH.beigeNCU = (t, tq) => {
  cam(1200 - 30, WF - 450, 2.35);
  world('beige', t);
  loretta(L(t, { y: WF, x: 740, lid: .2, brow: .5, look: [.6, 0], armR: { h: [110, -40], bend: 40 }, prop: () => sandwich(0, 0, -.1) }));
  const warm = tq > 46.6;
  neecy(N(t, { y: WF, look: [.6, 0], lid: warm ? .35 : .5, brow: warm ? .3 : 0, mouth: { o: talk('NEECY', t).o * .8, w: talk('NEECY', t).w, sm: warm ? .55 : -.05 } }));
};
const BEIGE_OUT = [420, 600];
SH.beigeGo = (t, tq) => {
  cam(960, 600, 1.12);
  world('beige', t);
  const op = t < T.glow4 + .15 ? 0 : popOpen(t - T.glow4 - .15);
  Wd.portal(...BEIGE_OUT, 200, t, { open: op });
  wash(op);
  const gl = ss(seg(t, T.glow4, T.glow4 + .15));
  let lp = sucked(L(t, { y: WF, glow: gl, eyeS: 1.2, pupil: 3, look: [-.8, 0], armR: { h: [80, -140], bend: 30 }, armL: { h: [-80, -140], bend: -30 } }), t, T.glow4 + .25, T.glow4 + .5, ...BEIGE_OUT);
  let np = sucked(N(t, { y: WF, look: [.9, 0] }), t, T.glow4 + .3, T.glow4 + .58, ...BEIGE_OUT);
  if (t < T.glow4 + .58) neecy(np); if (t < T.glow4 + .5) loretta(lp);
};
// —— HOME again: the chest freezer ——
const HOME_IN = [300, 420];
const leanIn = (t, a) => ss(seg(t, a, a + .5));
SH.freezer = (t, tq) => {
  cam(960, 560, lerp(1.08, 1.16, seg(t, 48.6, 51.2)));
  const lid = ss(seg(t, T.lid, T.lid + .35));
  world('home', t, { freezer: 1, lidOpen: lid, fog: lid });
  const op = t < 49.3 ? popOpen(t - 48.6) : 1 - ei(seg(t, 49.3, 49.6));
  Wd.portal(...HOME_IN, 150, t, { open: op });
  wash(op);
  const li = leanIn(t, 49.35), ni = leanIn(t, 49.5);
  const n = spit(N(t, { x: 1280, look: [.5, .6 * ni], lean: .32 * ni, armL: { h: [-60, 60], bend: -40 } }), tq, T.homeLandN - .3, T.homeLandN, HOME_IN, 120);
  const l = spit(L(t, { x: 640, lean: .34 * li, lid: .35 * li, look: [.5, .7 * li], brow: .5, sweat: t, armR: { h: [80, 90], bend: 30 }, armL: { h: [60, 120], bend: -30 } }), tq, T.homeLandL - .3, T.homeLandL, HOME_IN, 160);
  if (l) loretta(l); if (n) neecy(n);
  Wd.chestFreezer(960, 900, t, { lidOpen: lid, fog: lid });
};
SH.fzClose = (t, tq) => {
  cam(985, 470, lerp(1.75, 1.85, seg(t, 51.2, 54.5)));
  world('home', t, { freezer: 1, lidOpen: 1, fog: 0 });
  const peace = tq > 53.7;
  loretta(L(t, { x: 640, lean: .34, lid: peace ? 0 : .35, closed: peace, look: [.5, .5], brow: .4, mouth: { o: talk('LORETTA', t).o * 1.1, w: talk('LORETTA', t).w, sm: peace ? .6 : 0 }, armR: { h: [80, 90], bend: 30 }, armL: { h: [60, 120], bend: -30 } }));
  neecy(N(t, { x: 1280, lean: .32, look: [.6, .3], lid: .5, closed: peace, brow: .25, mouth: { o: talk('NEECY', t).o * .8, w: talk('NEECY', t).w, sm: tq > 52.6 ? .45 : 0 }, armL: { h: [-60, 60], bend: -40 } }));
  Wd.chestFreezer(960, 900, t, { lidOpen: 1, fog: 1 });
};
const BLOOM = [960, 470];
SH.button = (t, tq) => {
  cam(960, 540, lerp(1.08, 1.14, seg(t, 54.5, 58.6)));
  const gl = ss(seg(t, T.glow5, T.glow5 + .6));
  world('home', t, { freezer: 1, lidOpen: 1, fog: 1, pink: gl * .5 });
  const op = t < T.bloom ? 0 : popOpen(t - T.bloom);
  Wd.portal(...BLOOM, 330, t, { open: op });
  wash(op);
  const up = ss(seg(tq, 54.75, 55.2));
  loretta(L(t, { x: 640, lean: .34 * (1 - up), glow: gl, eyeS: 1 + .25 * gl, pupil: 4.5 - 1.5 * gl, brow: .9, look: tq > 56.2 ? [.6, 0] : [0, -.8 * up], sweat: t * 2, armR: up > .5 ? { h: [70, -20], bend: 40 } : { h: [80, 90], bend: 30 }, armL: { h: [60, 120], bend: -30 } }));
  neecy(N(t, { x: 1280, lean: .32, look: [.6, .3], lid: .55, mouth: { o: talk('NEECY', t).o * .8, w: talk('NEECY', t).w, sm: .1 }, armL: { h: [-60, 60], bend: -40 } }));
  Wd.chestFreezer(960, 900, t, { lidOpen: 1, fog: 1 });
};

// ———————————————— screen layer ————————————————
function wipe(t) {
  for (const [tc, hw] of WIPES) {
    const d = Math.abs(t - tc); if (d > hw) continue;
    const u = 1 - d / hw, R = 1400 * Math.pow(u, .6);
    reset(); Wd.portal(960, 540, R, t, { open: 1, sx: 1, spin: 2.4 });
    if (d < .03) screenRect(GLOW2, .7);
  }
}
function tag(t) {
  for (const [a, b, id, desc, bg, fg] of TAGS) {
    if (t < a || t >= b) continue;
    const u = t - a, n = Math.floor(u * 36), s1 = id.slice(0, n), s2 = desc.slice(0, Math.max(0, n - id.length));
    reset();
    const p = back(seg(t, a, a + .18), 2.2), out = 1 - seg(t, b - .15, b);
    push(); translate(70, 62); scale(p * out, p);
    g.font = '400 40px VT323'; const w1 = Math.max(330, g.measureText(desc).width + 60);
    shape(rr(0, 0, w1, 112, 12), { fill: bg, lw: 7 });
    text('▶ ' + s1 + (n < id.length && Math.floor(t * 6) % 2 ? '█' : ''), 24, 36, { font: '400 52px VT323', fill: fg, align: 'left' });
    text(s2, 26, 82, { font: '400 40px VT323', fill: fg, align: 'left' });
    pop();
  }
}
const WHO_COL = { LORETTA: '#ef7a52', NEECY: '#74a83c' };
const WORLD_CUTS = [16.0, 22.6, 33.5, 40.7, 41.8, 43.1, 48.6, 58.6];
const SUBS = Object.entries(VO).map(([id, t0]) => {
  const L_ = LINE[id], s = L_.sub || L_.text, d = vdur(id);
  let t1 = t0 + Math.max(d + .35, .9 + s.length / 17, 1.8);
  const cut = WORLD_CUTS.find(c => c > t0 + .1); if (cut && t1 > cut) t1 = Math.max(cut - .02, t0 + d + .2);
  return { id, t0, t1: +t1.toFixed(3), who: L_.who, text: s };
});
function wrapSub(str) {
  g.setTransform(1, 0, 0, 1, 0, 0); g.font = '800 50px "Baloo 2"';
  if (g.measureText(str).width < 1300) return [str];
  const mid = str.length / 2; let best = -1;
  for (let i = 0; i < str.length; i++) if (str[i] === ' ' && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
  return [str.slice(0, best), str.slice(best + 1)];
}
function subs(t) {
  const act = SUBS.filter(s => t >= s.t0 && t < s.t1).slice(-2);
  let y = H - 92;
  for (let i = act.length - 1; i >= 0; i--) {
    const s = act[i], a = i === act.length - 1 ? 1 : .7, lines = wrapSub(s.text);
    const p = back(seg(t, s.t0, s.t0 + .12), 2);
    g.setTransform(1, 0, 0, 1, 0, 0); g.font = '800 50px "Baloo 2"';
    const tw = Math.max(...lines.map(l => g.measureText(l).width)); g.font = '800 26px "Baloo 2"'; const nw = g.measureText(s.who).width + 34;
    const total = nw + 22 + tw, x0 = (W - total) / 2, y0 = y - (lines.length - 1) * 66;
    reset(); g.globalAlpha = a;
    push(); translate(x0 + nw / 2, y0 - 4); scale(p); translate(-nw / 2, 0);
    shape(rr(0, -22, nw, 44, 14), { fill: WHO_COL[s.who], lw: 5 });
    text(s.who, nw / 2, 2, { font: '800 26px "Baloo 2"', fill: '#fff' });
    pop();
    lines.forEach((l, k) => text(l, x0 + nw + 22, y0 + k * 66, { font: '800 50px "Baloo 2"', fill: '#fff', align: 'left', outlineW: 11 }));
    g.globalAlpha = 1;
    y = y0 - 84;
  }
}
// the title: chunky period lettering with a hard offset shadow and a thermometer that boils over
function titleArt(t, k = 1, t0 = 0) {
  const mer = clamp((t - t0) / 1.6);
  push(); rotate(-.04);
  text('HOT FLASH', 10 * k, 10 * k, { font: `400 ${150 * k}px "Lilita One"`, fill: GLOW, outlineW: 20 * k, outlineCol: INK });
  text('HOT FLASH', 0, 0, { font: `400 ${150 * k}px "Lilita One"`, fill: '#ffe08a', outlineW: 20 * k, outlineCol: INK });
  push(); translate(440 * k, 10 * k); rotate(.18);
  shape(rr(-18 * k, -120 * k, 36 * k, 150 * k, 18 * k), { fill: '#ffffff', lw: 6, shade: () => fillOnly(rect(-30 * k, lerp(20, -120, mer) * k, 60 * k, 200 * k), '#e8392b', { boil: .3 }) });
  shape(ell(0, 40 * k, 32 * k, 32 * k, 24), { fill: '#e8392b', lw: 6 });
  if (mer >= 1) for (let i = 0; i < 3; i++) { const ph = ((t - t0) * 1.5 + i / 3) % 1; stroke(spline([[(i - 1) * 16 * k, -130 * k - ph * 60 * k], [(i - 1) * 16 * k + 10 * k, -150 * k - ph * 60 * k], [(i - 1) * 16 * k - 6 * k, -170 * k - ph * 60 * k]], false), 5, { line: `rgba(255,255,255,${1 - ph})` }); }
  pop();
  pop();
}
function titleCard(t) {
  const [a, b] = T.title; if (t < a || t >= b) return;
  const u = seg(q(t), a, a + .25), s = u < 1 ? back(u, 2.4) : 1, out = 1 - seg(t, b - .2, b);
  reset(); translate(960, 96); scale(s * out * .62, s * .62);
  titleArt(t, 1, a);
}
function endCard(t) {
  reset(); screenRect('#1c1940');
  Wd.portal(960, 560, 420, t * .6, { open: spring(t - T.end, 7, .45), sx: 1 });
  screenRect('#1c1940', .55);
  const k = t - T.end;
  if (k > .9) { reset(); teaGlass(960 + Math.sin(k * 1.3) * 80, 700 + Math.cos(k * 1.1) * 16, Math.sin(k * 2) * .6, .9, t); }
  const s = back(seg(q(t), T.end, T.end + .3), 2.2);
  reset(); translate(960, 330); scale(s); titleArt(t, 1.05, T.end);
  reset();
  g.globalAlpha = ss(seg(t, T.end + .3, T.end + .5));
  text('a sci-fi sitcom about the change', 960, 470, { font: '400 54px VT323', fill: '#ffe08a', outlineW: 8 });
  CREDITS.forEach((c, i) => text(c, 960, 960 + i * 38, { font: '700 27px "Baloo 2"', fill: 'rgba(255,255,255,.85)' }));
  g.globalAlpha = 1;
}

function render(t) {
  frame(t);
  screenRect('#000');
  const [, , name] = shotAt(t), tq = q(t);
  if (name === 'end') endCard(t); else SH[name](t, tq);
  wipe(t);
  titleCard(t);
  tag(t);
  subs(t);
}
// on-screen text for readcheck (subtitles are checked through the .srt)
window.TEXTS = t => {
  const out = [];
  if (t >= T.title[0] + .3 && t < T.title[1] - .2) out.push({ id: 'title', text: 'HOT FLASH', x0: 560, y0: 20, x1: 1360, y1: 180 });
  for (const [a, b, id, desc] of TAGS) if (t >= a + (id.length + desc.length) / 36 && t < b - .15) out.push({ id: 'tag' + a, text: id + ' ' + desc, x0: 70, y0: 62, x1: 700, y1: 174 });
  if (t >= T.end + .5) { out.push({ id: 'endsub', text: 'a sci-fi sitcom about the change', x0: 500, y0: 440, x1: 1420, y1: 500 }); CREDITS.forEach((c, i) => out.push({ id: 'cr' + i, text: c, pass: true, x0: 300, y0: 940 + i * 38, x1: 1620, y1: 975 + i * 38 })); }
  return out;
};

// —— sound events for the mixer ——
function events() {
  const ev = [], add = (type, t, o = {}) => ev.push({ type, t: +t.toFixed(3), ...o });
  for (const [id, t0] of Object.entries(VO)) add('vo', t0, { id });
  for (const c of CUES) add('cue', c.t0, c);
  for (const s of SUBS) add('sub', s.t0, { t1: s.t1, who: s.who, text: s.text });
  let cur = null;
  for (const [a, b, , w] of SHOTS) { if (cur && cur.w === w && Math.abs(cur.b - a) < .01) cur.b = b; else { if (cur) add('amb', cur.a, { w: cur.w, d: +(cur.b - cur.a).toFixed(3) }); cur = { a, b, w }; } }
  add('amb', cur.a, { w: cur.w, d: +(cur.b - cur.a).toFixed(3) });
  // fan flaps (one per stroke, on the fan's own rhythm)
  const fanSpans = [[0, 7.4, 1], [17.1, 19.2, 1.6], [19.2, T.glow2, 1.4]];
  for (const [a, b, sp] of fanSpans) for (let k = Math.ceil(a * 14 * sp / Math.PI); k * Math.PI / (14 * sp) < b; k++) add('flap', k * Math.PI / (14 * sp), { v: .5 });
  add('clink', 2.2); add('slurp', 2.6, { d: .7 }); add('clink', 6.7); add('slurp', 6.9, { d: .5 }); add('clink', 14.5);
  add('title', T.title[0]);
  // the flash + portal (porch)
  add('zzzt', T.glow1, { d: 1.05 }); add('portalOpen', T.burst); add('portalHum', T.burst + .1, { d: 16.0 - T.burst - .1 });
  add('boing', T.burst + .05, { v: .5 });
  add('suck', T.suckL); add('suck', T.suckN + .1); add('whooshBig', 15.75);
  for (const [tc] of WIPES) add('portalWhoosh', tc - .16);
  // lava
  add('portalOpen', 16.02, { v: .6 }); add('pop', T.lavaLandL - .3); add('pop', T.lavaLandN - .3); add('thud', T.lavaLandL); add('thud', T.lavaLandN, { v: .8 }); add('portalClose', 16.85, { v: .6 });
  add('sizzle', T.sizzle[0], { d: 1.6 }); add('sizzle', 16.6, { d: .6, v: .5 });
  add('zzzt', T.glow2, { d: .5 }); add('portalOpen', T.glow2 + .45, { v: .7 }); add('suck', T.suck2); add('suck', T.suck2 + .18);
  // ice
  add('portalOpen', 22.62, { v: .6 }); add('pop', T.iceLandL - .3); add('pop', T.iceLandN - .3); add('crunch', T.iceLandL); add('crunch', T.iceLandN, { v: .8 }); add('portalClose', 23.55, { v: .6 });
  add('chatter', T.shiver, { d: 7.2 }); for (const x of [26.0, 27.1, 28.0, 30.2, 31.5]) add('plink', x);
  add('sneeze', T.sneeze); add('clink', 27.7);
  add('zzzt', T.glow3, { d: .5 }); add('portalOpen', T.glow3 + .35, { v: .7 }); add('suck', T.suck3); add('suck', T.suck3 + .15);
  // beige
  add('portalOpen', 33.52, { v: .35 }); add('pop', T.beigeLandL - .3, { v: .5 }); add('pop', T.beigeLandN - .3, { v: .5 }); add('thud', T.beigeLandL, { v: .5 }); add('thud', T.beigeLandN, { v: .4 }); add('portalClose', 34.4, { v: .4 });
  T.bunnyBlink.forEach(x => add('blip', x));
  add('zzzt', T.glow4, { d: .3 }); add('portalOpen', T.glow4 + .15, { v: .7 }); add('suck', T.glow4 + .25); add('suck', T.glow4 + .3);
  // home
  add('portalOpen', 48.62, { v: .6 }); add('pop', T.homeLandL - .3); add('pop', T.homeLandN - .3); add('thud', T.homeLandL); add('thud', T.homeLandN, { v: .8 }); add('portalClose', 49.55, { v: .6 });
  add('lid', T.lid); add('coldHiss', T.lid + .1, { d: 2.5 });
  add('zzzt', T.glow5, { d: 3.3, v: .7 }); add('portalOpen', T.bloom, { v: 1.1 }); add('slam', T.end, { v: .9 });
  return ev.sort((a, b) => a.t - b.t);
}

window.render = render; window.DUR = DUR; window.EV = events(); window.SUBS = SUBS;
for (const f of ['800 50px "Baloo 2"', '400 60px "Lilita One"', '400 40px VT323']) await document.fonts.load(f);
render(parseFloat(new URLSearchParams(location.search).get('t') ?? '1'));
window.READY = true;
