// chars.js — the cast: Loretta "Retta" (new to menopause, nervous) and Bernice "Neecy" (veteran, deadpan)
// Local coordinates: origin at the feet, y down. face = 1 faces right (3/4 view), -1 mirrors.
import { clamp, lerp, hash, TAU } from '/core/lib.js';
import { INK, push, pop, translate, rotate, scale, shape, fillOnly, stroke, ell, arc, spline, rr, rect, noodle, quad, dot } from './toon.js';

export const GLOW = '#ff3fa4', GLOW2 = '#ffd1ea';   // the hot flash: the only glowing colour in the film
export const PAL = {
  white: '#ffffff', mouthIn: '#4a1a2a', tongue: '#e8637a', lens: '#e6f4ff',
  // Loretta
  skinL: '#a8693f', skinLs: '#875030', lipL: '#7a3a34', hairL: '#2e1c16', hairLs: '#4a2e22', scrun: '#ffd23f',
  cardi: '#ef7a52', cardiS: '#c95a36', tank: '#fff4e2', pants: '#34406b', pantsS: '#26304f', shoe: '#f4f1ea', shoeS: '#ffd23f',
  fan: '#fff1c4', fanS: '#e9d08a', fanRib: '#c4703a', towel: '#f7f7f2', towelS: '#5fc2c0',
  // Neecy
  skinN: '#6b4029', skinNs: '#52301e', skinNh: '#82533a', lipN: '#3a1c16', wrap: '#7b3fa0', wrapS: '#5c2c7b', gold: '#f2c14e', loc: '#cfcbd8', locS: '#9e98ad',
  robe: '#9ccf5a', robeS: '#74a83c', slip: '#f2c14e', slipS: '#c99a2e', frame: '#c0392b', tea: '#c8742a', teaS: '#a65a1c', glass: '#e9f7ff', lemon: '#ffe14d',
};

// —— face parts ——
export function eye(cx, cy, rx, ry, { lid = 0, look = [0, 0], pupil = 4.5, skin, closed = false, lw = 6, jitter = 0, lower = 0 } = {}) {
  if (closed) { stroke(arc(cx, cy + ry * .15, rx * .8, ry * .45, Math.PI * .1, Math.PI * .9, 14), lw); return; }
  shape(ell(cx, cy, rx, ry, 36), {
    fill: PAL.white, lw, shade: () => {
      dot(cx + look[0] * rx * .55 + jitter, cy + look[1] * ry * .5, pupil);
      if (lid > 0) {
        const yl = cy - ry + lid * 2 * ry;
        fillOnly([[cx - rx * 1.3, cy - ry * 1.4], [cx + rx * 1.3, cy - ry * 1.4], [cx + rx * 1.3, yl], [cx - rx * 1.3, yl + ry * .08]], skin, { boil: .5 });
        stroke([[cx - rx * 1.2, yl + ry * .08], [cx + rx * 1.2, yl]], lw);
      }
      if (lower > 0) { const yb = cy + ry - lower * 2 * ry; fillOnly([[cx - rx * 1.3, yb], [cx + rx * 1.3, yb], [cx + rx * 1.3, cy + ry * 1.4], [cx - rx * 1.3, cy + ry * 1.4]], skin, { boil: .5 }); stroke([[cx - rx * 1.2, yb], [cx + rx * 1.2, yb]], lw * .8); }
    }
  });
}
// o open 0..1, w width, sm smile(+)/frown(−), skew; lip = lip colour for the closed mouth line
export function mouth(cx, cy, mw, { o = 0, w = 1, sm = 0, skew = 0, lw = 6, teeth = true, lip = null } = {}) {
  const hw = mw * w / 2, k = mw * .22, lc = [cx - hw, cy - sm * k + skew * k], rc = [cx + hw, cy - sm * k - skew * k];
  if (o < .07) {
    if (lip) shape([...quad(lc, [cx, cy - 7 + sm * k], rc, 10), ...quad(rc, [cx, cy + 12 + sm * k * 1.2], lc, 10)], { fill: lip, lw: lw * .7 });
    stroke(quad(lc, [cx, cy + sm * k * 1.2], rc, 12), lw);
    return;
  }
  const h = o * mw * .62;
  const up = quad(lc, [cx, cy - h * .25 + sm * k * .4], rc, 12), dn = quad(rc, [cx, cy + h + sm * k * .6], lc, 14);
  shape([...up, ...dn], {
    fill: PAL.mouthIn, lw: lip ? lw + 2 : lw, line: lip ? INK : undefined, shade: () => {
      if (teeth && o > .22) fillOnly(rect(cx - hw * 1.2, cy - h, hw * 2.4, h * .3 + 7), PAL.white, { boil: .3 });
      fillOnly(ell(cx + hw * .15, cy + h * .95, hw * .6, h * .45, 20), PAL.tongue, { boil: .3 });
    }
  });
}
export function hand(x, y, ang, r, col, { fist = false, lw = 6 } = {}) {
  push(); translate(x, y); rotate(ang);
  const pts = fist ? spline([[-r * .6, -r * .8], [r * .7, -r * .9], [r * 1.1, -r * .1], [r * .8, r * .8], [-r * .5, r * .9], [-r * .9, 0]])
    : spline([[-r * .5, -r * .85], [r * .5, -r * 1.05], [r * 1.35, -r * .75], [r * 1.05, -r * .3], [r * 1.5, -r * .1], [r * 1.1, r * .3], [r * 1.35, r * .7], [r * .6, r * .95], [-r * .6, r * .8], [-r * .95, 0]]);
  shape(pts, { fill: col, lw });
  stroke([[r * .2, -r * .15], [r * .75, -r * .45]], lw * .6);
  pop();
}
export const sweatDrop = (x, y, s = 1) => shape(spline([[x, y - 16 * s], [x + 9 * s, y + 4 * s], [x, y + 12 * s], [x - 9 * s, y + 4 * s]]), { fill: '#bfe9ff', lw: 5 });
// heat: glow rings + rising shimmer lines over a head at (x, y) radius r; g 0..1
export function heat(x, y, r, g, t) {
  if (g <= 0) return;
  fillOnly(ell(x, y, r * (1.25 + .2 * g), r * (1.3 + .2 * g), 40), `rgba(255,63,164,${.16 * g})`, { boil: .6 });
  fillOnly(ell(x, y, r * 1.08, r * 1.12, 40), `rgba(255,63,164,${.2 * g})`, { boil: .6 });
  for (let k = 0; k < 3; k++) {
    const ph = (t * 1.3 + k / 3) % 1, x0 = x - r * .5 + k * r * .5, y0 = y - r * 1.15 - ph * r * .9;
    stroke(spline([[x0, y0], [x0 + 12, y0 - 20], [x0 - 8, y0 - 40], [x0 + 8, y0 - 60]], false), 6, { line: `rgba(255,209,234,${g * (1 - ph)})` });
  }
}
// steam (not glow): white wisps; s 0..1
export function steam(x, y, r, s, t) {
  if (s <= 0) return;
  for (let k = 0; k < 3; k++) {
    const ph = (t * .9 + k / 3) % 1, x0 = x - r * .45 + k * r * .45, y0 = y - r * 1.1 - ph * r * 1.1;
    stroke(spline([[x0, y0], [x0 + 14, y0 - 22], [x0 - 10, y0 - 44], [x0 + 10, y0 - 66]], false), 7, { line: `rgba(255,255,255,${.85 * s * (1 - ph)})` });
  }
}

// —— props ——
// giant paper hand-fan: pivot at the hand, opening angle `open`, held at angle a
export function bigFan(x, y, a, s = 1, open = 1) {
  push(); translate(x, y); rotate(a); scale(s);
  const R = 190, spread = 1.25 * open, n = 9, a0 = -Math.PI / 2 - spread, a1 = -Math.PI / 2 + spread;
  const outer = arc(0, 0, R, R, a0, a1, 30);
  shape([[0, 0], ...outer], {
    fill: PAL.fan, lw: 7, shade: () => {
      for (let i = 0; i < n; i++) if (i % 2) { const b0 = lerp(a0, a1, i / n), b1 = lerp(a0, a1, (i + 1) / n); fillOnly([[0, 0], ...arc(0, 0, R + 10, R + 10, b0, b1, 6)], PAL.fanS, { boil: .3 }); }
      fillOnly([[0, 0], ...arc(0, 0, 62, 62, a0 - .1, a1 + .1, 12)], PAL.fanRib, { boil: .3 });
      for (const rr_ of [120, 150]) stroke(arc(0, 0, rr_, rr_, a0, a1, 24), 3, { line: '#e06a5a' });
    }
  });
  for (let i = 1; i < n; i++) { const b = lerp(a0, a1, i / n); stroke([[Math.cos(b) * 62, Math.sin(b) * 62], [Math.cos(b) * R, Math.sin(b) * R]], 3.5); }
  shape(ell(0, 0, 12, 12, 14), { fill: PAL.fanRib, lw: 5 });
  pop();
}
export function teaGlass(x, y, a = 0, s = 1, t = 0) {
  push(); translate(x, y); rotate(a); scale(s);
  stroke([[18, -120], [30, -168], [52, -176]], 7, { line: INK }); stroke([[18, -120], [30, -168], [52, -176]], 3, { line: '#ff6a5a', boil: .5 });   // straw
  const G = [[-40, -130], [40, -130], [32, 20], [-32, 20]];
  shape(G, {
    fill: PAL.glass, lw: 7, shade: () => {
      fillOnly([[-50, -95], [50, -95], [40, 30], [-40, 30]], PAL.tea, { boil: .3 });
      fillOnly([[14, -100], [50, -100], [40, 30], [10, 30]], PAL.teaS, { boil: .3 });
      for (const [ix, iy, rt] of [[-14, -84, .3], [12, -64, -.4], [-6, -36, .7]]) { push(); translate(ix, iy); rotate(rt); shape(rr(-13, -13, 26, 26, 5), { fill: 'rgba(240,252,255,.85)', lw: 4 }); pop(); }
      fillOnly(rect(-30, -128, 10, 140), 'rgba(255,255,255,.5)', { boil: .2 });
    }
  });
  push(); translate(36, -128); rotate(.5);
  shape(arc(0, 0, 26, 26, Math.PI, TAU, 14).concat([[26, 0]]), { fill: PAL.lemon, lw: 5 }); pop();
  pop();
}
// tiny battery neck-fan clipped to the robe; spins on twos
function neckFan(x, y, t) {
  push(); translate(x, y);
  shape(ell(0, 0, 26, 26, 22), { fill: '#f4f1ea', lw: 5 });
  const sp = Math.floor(t * 12) * .9;
  for (let k = 0; k < 3; k++) { const a = sp + k * TAU / 3; shape(spline([[0, 0], [Math.cos(a - .5) * 20, Math.sin(a - .5) * 20], [Math.cos(a) * 22, Math.sin(a) * 22], [Math.cos(a + .2) * 10, Math.sin(a + .2) * 10]]), { fill: '#5fc2c0', lw: 3.5 }); }
  dot(0, 0, 4.5);
  pop();
}

// —— shared arm drawing ——
function drawArm(sh, arm, sleeve, sleeveS, skin, r, w0, w1) {
  const hp = [sh[0] + arm.h[0], sh[1] + arm.h[1]];
  shape(noodle(sh, hp, arm.bend ?? 0, w0, w1), { fill: sleeve, lw: 7 });
  const ang = Math.atan2(hp[1] - sh[1], hp[0] - sh[0]);
  shape(ell(hp[0] - Math.cos(ang) * 4, hp[1] - Math.sin(ang) * 4, w1 * .55, w1 * .55, 18), { fill: sleeveS, lw: 6 });
  return { hp, ang };
}

// ———————————————— LORETTA ————————————————
// P: {x,y,s,face,sq,lean,bob,headTilt,lid,look,brow,mouth,blink,armR,armL,fanA,fanOpen,glow,steam,sweat,shiver,t,eyeS,pupil,legL,legR}
export function loretta(P) {
  const f = P.face ?? 1, t = P.t || 0, shv = P.shiver || 0;
  const jx = shv ? (hash(Math.floor(t * 12) * 3.3) - .5) * 10 * shv : 0;
  push(); translate(P.x + jx, P.y + (P.bob || 0)); scale((P.s ?? 1) * f, (P.s ?? 1) * (P.sq ?? 1));
  const legL = P.legL || [0, 0], legR = P.legR || [0, 0];
  for (const [sx, lg] of [[-1, legL], [1, legR]]) {
    const hip = [sx * 24, -250], ank = [sx * 26 + lg[0], -22 + lg[1]];
    shape(noodle(hip, ank, sx * -4, 46, 34), { fill: PAL.pants, lw: 7, shade: () => fillOnly(rect(8 * sx, -260, 30 * sx, 260), PAL.pantsS, { boil: .3 }) });
    shape(spline([[ank[0] - 24, ank[1] + 22], [ank[0] - 22, ank[1] - 2], [ank[0] + 12, ank[1] - 4], [ank[0] + 44, ank[1] + 10], [ank[0] + 40, ank[1] + 24]]), { fill: PAL.shoe, lw: 7, shade: () => fillOnly(rect(ank[0] - 40, ank[1] + 14, 100, 20), PAL.shoeS, { boil: .3 }) });
  }
  push(); rotate(P.lean ?? 0);
  const shB = [-54, -452], shF = [50, -450];
  const armB = P.armL || { h: [-14, 190], bend: -16 }, armF = P.armR || { h: [20, 190], bend: 16 };
  const a1 = drawArm(shB, armB, PAL.cardi, PAL.cardiS, PAL.skinL, 18, 40, 32);
  hand(a1.hp[0], a1.hp[1], a1.ang, 18, PAL.skinL, { fist: !!armB.fist });
  // body: cardigan open over a tank top
  const body = spline([[-26, -486], [-74, -458], [-82, -360], [-76, -246], [0, -236], [76, -244], [80, -360], [72, -460], [26, -486]]);
  shape(body, {
    fill: PAL.cardi, lw: 7, shade: () => {
      fillOnly([[-18, -490], [30, -490], [26, -240], [-14, -240]], PAL.tank, { boil: .4 });
      fillOnly(spline([[-100, -480], [-50, -470], [-62, -330], [-50, -230], [-110, -230]]), PAL.cardiS, { boil: .4 });
      for (const by of [-420, -370, -320]) dot(36, by, 5, '#fff4e2');
    }
  });
  stroke([[-18, -488], [-14, -240]], 5); stroke([[30, -488], [26, -240]], 5);
  // towel round the neck
  shape(spline([[-40, -492], [0, -470], [44, -492], [40, -470], [30, -400], [14, -400], [18, -462], [0, -455], [-16, -462], [-12, -400], [-28, -400], [-36, -470]]), {
    fill: PAL.towel, lw: 6, shade: () => { fillOnly(rect(-40, -425, 90, 9), PAL.towelS, { boil: .3 }); }
  });
  shape(noodle([6, -486], [14, -520], 2, 28, 28), { fill: PAL.skinL, lw: 6 });
  push(); translate(26, -592); rotate(P.headTilt ?? 0);
  headL(P, t);
  pop();
  const a2 = drawArm(shF, armF, PAL.cardi, PAL.cardiS, PAL.skinL, 18, 40, 32);
  if (P.fanA != null) {
    bigFan(a2.hp[0], a2.hp[1], P.fanA, P.fanS ?? .8, P.fanOpen ?? 1);
    hand(a2.hp[0], a2.hp[1], a2.ang, 18, PAL.skinL, { fist: true });
  } else {
    if (P.prop) { push(); translate(a2.hp[0] + 10, a2.hp[1] - 22); P.prop(); pop(); }
    hand(a2.hp[0], a2.hp[1], a2.ang, 18, PAL.skinL, { fist: !!P.prop || !!armF.fist });
  }
  pop();
  if (P.sweat != null) { const u = P.sweat % 1; sweatDrop(-80, -640 + u * 50, 1.1); sweatDrop(110, -620 + ((u + .45) % 1) * 50, .9); if (shv > .3) sweatDrop(-40, -720 + ((u + .7) % 1) * 40, .8); }
  pop();
}
function headL(P, t) {
  const g = P.glow || 0;
  // afro puff behind the head + scrunchie
  const puff = []; for (let i = 0; i < 26; i++) { const a = i / 26 * TAU, k = 1 + .07 * Math.sin(a * 7) + .03 * Math.sin(a * 13); puff.push([-30 + Math.cos(a) * 112 * k, -118 + Math.sin(a) * 100 * k]); }
  shape(spline(puff), { fill: PAL.hairL, lw: 7, shade: () => { fillOnly(ell(-60, -90, 70, 60, 24), PAL.hairLs, { boil: .4 }); for (let i = 0; i < 18; i++) dot(-120 + hash(i) * 180, -190 + hash(i + 9) * 150, 3, '#55372a'); } });
  shape(spline([[-80, -40], [-40, -62], [10, -66], [40, -52], [36, -32], [0, -44], [-44, -40], [-76, -22]]), { fill: PAL.scrun, lw: 6 });
  heat(10, -10, 110, g, t);
  steam(10, -40, 110, P.steam || 0, t);
  // ear + gold hoop
  shape(ell(-62, 8, 15, 22, 16), { fill: PAL.skinL, lw: 6 });
  stroke(ell(-64, 44, 13, 15, 16), 9); stroke(ell(-64, 44, 13, 15, 16), 4.5, { line: PAL.gold });
  const HD = spline([[-20, -88], [40, -92], [78, -56], [86, 6], [76, 64], [44, 96], [0, 102], [-40, 84], [-66, 36], [-70, -26], [-52, -74]]);
  shape(HD, {
    fill: PAL.skinL, lw: 7, shade: () => {
      fillOnly(spline([[-90, -20], [-56, -90], [-100, -100]]), PAL.skinLs, { boil: .3 });
      fillOnly(spline([[-80, 40], [-20, 90], [40, 110], [-60, 130]]), PAL.skinLs, { boil: .3 });
      // hairline
      fillOnly(spline([[-70, -40], [-50, -96], [20, -110], [80, -72], [60, -66], [10, -78], [-30, -66], [-56, -30]]), PAL.hairL, { boil: .3 });
      if (g > 0) fillOnly(rect(-120, -140, 260, 260), `rgba(255,63,164,${.38 * g})`, { boil: 0 });
    }
  });
  const lid = P.blink ? 1 : clamp(P.lid ?? .12, 0, 1), look = P.look || [0, 0], es = P.eyeS ?? 1;
  const jit = (P.shiver || P.nerv) ? (hash(Math.floor(t * 24) * 1.7) - .5) * 3 * ((P.shiver || 0) + (P.nerv || 0)) : 0;
  eye(8, -12, 30 * es, 34 * es, { lid, look, pupil: P.pupil ?? 4.5, skin: PAL.skinL, jitter: jit });
  eye(56, -14, 24 * es, 29 * es, { lid, look, pupil: (P.pupil ?? 4.5) - .5, skin: PAL.skinL, jitter: jit });
  // brows: br > 0 worried (inner ends up), < 0 angry (inner ends down)
  const br = P.brow ?? .6;
  stroke([[-22, -50 - es * 6 + br * 3], [24, -58 - es * 6 - br * 9]], 7);
  stroke([[40, -62 - es * 6 - br * 9], [78, -56 - es * 6 + br * 3]], 7);
  stroke(spline([[54, 6], [64, 30], [52, 40]], false), 5);   // nose
  const m = P.mouth || {};
  mouth(38, 62, 54, { o: m.o || 0, w: m.w ?? 1, sm: m.sm ?? 0, skew: m.skew || 0, lw: 6, lip: PAL.lipL });
}

// ———————————————— NEECY ————————————————
// P: {x,y,s,face,sq,lean,bob,headTilt,lid,look,brow,mouth,blink,armR,armL,tea,sip,glow,t,legL,legR,closed}
export function neecy(P) {
  const f = P.face ?? -1, t = P.t || 0;
  push(); translate(P.x, P.y + (P.bob || 0)); scale((P.s ?? 1) * f, (P.s ?? 1) * (P.sq ?? 1));
  const legL = P.legL || [0, 0], legR = P.legR || [0, 0];
  for (const [sx, lg] of [[-1, legL], [1, legR]]) {
    const hip = [sx * 30, -120], ank = [sx * 32 + lg[0], -20 + lg[1]];
    shape(noodle(hip, ank, 0, 34, 30), { fill: PAL.skinN, lw: 7 });
    shape(spline([[ank[0] - 34, ank[1] + 22], [ank[0] - 30, ank[1] - 6], [ank[0] + 10, ank[1] - 10], [ank[0] + 46, ank[1] + 6], [ank[0] + 42, ank[1] + 24]]), { fill: PAL.slip, lw: 7, shade: () => fillOnly(rect(ank[0] - 50, ank[1] + 12, 110, 20), PAL.slipS, { boil: .3 }) });
  }
  push(); rotate(P.lean ?? 0);
  const shB = [-64, -330], shF = [60, -328];
  const armB = P.armL || { h: [-20, 160], bend: -20 }, armF = P.armR || { h: [24, 150], bend: 20 };
  const a1 = drawArm(shB, armB, PAL.robe, PAL.robeS, PAL.skinN, 19, 48, 40);
  hand(a1.hp[0], a1.hp[1], a1.ang, 19, PAL.skinN, { fist: !!armB.fist });
  // round terry robe
  const robe = spline([[-30, -370], [-92, -340], [-118, -230], [-112, -96], [0, -84], [112, -94], [116, -230], [90, -342], [30, -370]]);
  shape(robe, {
    fill: PAL.robe, lw: 7, shade: () => {
      fillOnly(spline([[-140, -380], [-60, -360], [-80, -230], [-70, -80], [-150, -80]]), PAL.robeS, { boil: .4 });
      fillOnly([[-14, -372], [34, -372], [14, -290]], PAL.skinN, { boil: .4 });
      for (let i = 0; i < 40; i++) dot(-100 + hash(i * 2.1) * 200, -350 + hash(i * 5.3) * 250, 2.2, PAL.robeS);   // terry loops
    }
  });
  stroke([[-14, -370], [14, -290], [40, -96]], 6); stroke([[34, -370], [14, -290]], 6);
  shape(spline([[-114, -200], [0, -192], [114, -204], [112, -180], [0, -168], [-116, -176]]), { fill: PAL.robeS, lw: 6 });
  shape(noodle([44, -186], [36, -130], 8, 16, 12), { fill: PAL.robeS, lw: 5 });
  shape(ell(46, -186, 14, 11, 16), { fill: PAL.robeS, lw: 5 });
  neckFan(-40, -338, t);
  shape(noodle([14, -366], [20, -396], 2, 34, 34), { fill: PAL.skinN, lw: 6 });
  push(); translate(26, -470); rotate(P.headTilt ?? 0);
  headN(P, t);
  pop();
  const a2 = drawArm(shF, armF, PAL.robe, PAL.robeS, PAL.skinN, 19, 48, 40);
  if (P.tea) { teaGlass(a2.hp[0] + 6, a2.hp[1] - 10, -(P.lean || 0) + (P.teaA || 0), .8, t); hand(a2.hp[0], a2.hp[1], a2.ang, 19, PAL.skinN, { fist: true }); }
  else hand(a2.hp[0], a2.hp[1], a2.ang, 19, PAL.skinN, { fist: !!armF.fist });
  pop();
  if (P.sweat != null) { const u = P.sweat % 1; sweatDrop(110, -560 + u * 40, .9); }
  pop();
}
function headN(P, t) {
  // silver locs at the nape
  for (let i = 0; i < 5; i++) shape(noodle([-64 + i * 6, -20 + i * 6], [-86 + i * 4, 70 + i * 10 + Math.sin(t * 2 + i) * 3], -6, 16, 13), { fill: PAL.loc, lw: 5 });
  // headwrap: a tall bun
  const wrap = spline([[-80, -30], [-92, -96], [-66, -166], [-10, -196], [52, -180], [84, -126], [86, -56], [40, -62], [-20, -60]]);
  shape(wrap, {
    fill: PAL.wrap, lw: 7, shade: () => {
      fillOnly(spline([[-110, -100], [-80, -210], [-30, -240], [-60, -120], [-70, -30]]), PAL.wrapS, { boil: .4 });
      for (let i = 0; i < 3; i++) stroke(quad([-90, -70 - i * 40], [0, -50 - i * 48], [90, -86 - i * 38], 12), 6, { line: PAL.gold, boil: .5 });
    }
  });
  // knot on the front
  shape(spline([[34, -122], [64, -146], [86, -118], [66, -98], [42, -98]]), { fill: PAL.wrapS, lw: 6 });
  shape(ell(-62, 10, 15, 22, 16), { fill: PAL.skinN, lw: 6 });
  dot(-62, 38, 7, PAL.gold);
  heat(10, -10, 110, P.glow || 0, t);
  const HD = spline([[-30, -66], [40, -74], [82, -40], [90, 16], [80, 70], [44, 98], [0, 104], [-44, 88], [-72, 40], [-74, -20]]);
  shape(HD, {
    fill: PAL.skinN, lw: 7, shade: () => {
      fillOnly(spline([[-80, 30], [-20, 86], [40, 112], [-70, 130]]), PAL.skinNs, { boil: .3 });
      fillOnly(spline([[30, -40], [86, -20], [92, 40], [70, 60], [40, 20]]), PAL.skinNh, { boil: .3 });
      fillOnly(rect(-110, -110, 230, 44), PAL.wrap, { boil: .3 });
    }
  });
  stroke(quad([-74, -44], [0, -72], [86, -52], 14), 7);   // wrap edge on the forehead
  const lid = P.blink ? 1 : clamp(P.lid ?? .42, 0, 1), look = P.look || [0, 0];
  eye(6, -2, 31, 33, { lid: P.closed ? 0 : lid, look, closed: P.closed, pupil: 4.5, skin: PAL.skinN });
  eye(56, -4, 25, 29, { lid: P.closed ? 0 : lid, look, closed: P.closed, pupil: 4, skin: PAL.skinN });
  for (const [ex, rx] of [[6, 24], [54, 18]]) stroke(arc(ex, 36, rx, 8, Math.PI * .15, Math.PI * .85, 10), 4);
  // cat-eye glasses
  for (const [gx, gw, gh] of [[6, 44, 40], [58, 34, 36]]) {
    const fr = [[gx - gw, -2 - gh * .6], [gx + gw * .6, -2 - gh * .75], [gx + gw * 1.05, -2 - gh * 1.15], [gx + gw, 6], [gx + gw * .3, gh * .8], [gx - gw * .7, gh * .7], [gx - gw * 1.1, 4]];
    shape(spline(fr), { line: PAL.frame, lw: 6.5 });
  }
  stroke([[42, -8], [26, -10]], 6, { line: PAL.frame });
  const br = P.brow ?? 0;   // deadpan: flat brows
  stroke([[-22, -40 - br * 6], [28, -44 - br * 10]], 7); stroke([[42, -46 - br * 10], [76, -42 - br * 6]], 7);
  stroke(spline([[50, 10], [66, 36], [70, 48], [56, 54], [46, 50]], false), 5.5); dot(58, 48, 3.5);   // nose
  const m = P.mouth || {};
  mouth(40, 78, 66, { o: m.o || 0, w: m.w ?? 1, sm: m.sm ?? -.1, skew: m.skew || 0, lw: 6, lip: PAL.lipN });
}
