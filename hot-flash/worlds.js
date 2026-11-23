// worlds.js — one function per world, the creatures, the freezer, and the hot-flash portal
import { clamp, lerp, hash, vnoise, TAU } from '/core/lib.js';
import { INK, push, pop, translate, rotate, scale, shape, fillOnly, stroke, ell, arc, spline, rr, rect, dot, text, bands, noodle } from './toon.js';
import { eye, mouth, GLOW, GLOW2 } from './chars.js';
const X0 = -2200, X1 = 4200;

// —— the hot-flash portal: the only glowing thing in the film ——
export function portal(cx, cy, r, t, { open = 1, sx = .74, spin = 1 } = {}) {
  if (open <= .001) return;
  const R = r * open;
  push(); translate(cx, cy); scale(sx, 1);
  fillOnly(ell(0, 0, R * 1.55, R * 1.45, 48), 'rgba(255,63,164,.14)', { boil: .6 });
  fillOnly(ell(0, 0, R * 1.28, R * 1.22, 48), 'rgba(255,63,164,.2)', { boil: .6 });
  const rim = [], N = 22;
  for (let i = 0; i < N; i++) { const a = i / N * TAU, k = 1 + .1 * (vnoise(i * 1.7 + t * 3) - .5) * 2 + .05 * Math.sin(a * 6 + t * 5); rim.push([Math.cos(a) * R * k, Math.sin(a) * R * k]); }
  shape(spline(rim), {
    fill: GLOW, lw: 8, shade: () => {
      fillOnly(ell(0, 0, R * .9, R * .9, 40), '#ff7cc0', { boil: .3 });
      for (let k = 0; k < 6; k++) {
        const pts = [], pts2 = [];
        for (let j = 0; j <= 22; j++) {
          const u = j / 22, rr_ = R * (1 - u) * .95, a = k / 6 * TAU + u * 3.8 - t * 2.4 * spin;
          pts.push([Math.cos(a) * rr_, Math.sin(a) * rr_]);
          const a2 = a + .5 * (1 - u * .7); pts2.push([Math.cos(a2) * rr_, Math.sin(a2) * rr_]);
        }
        fillOnly([...pts, ...pts2.reverse()], k % 2 ? GLOW2 : '#c4127a', { boil: .4 });
      }
      fillOnly(ell(0, 0, R * .3, R * .3, 24), GLOW2, { boil: .5 });
      fillOnly(ell(0, 0, R * .13, R * .13, 16), '#ffffff', { boil: .5 });
    }
  });
  for (let i = 0; i < 12; i++) {
    const a = hash(i) * TAU - t * (1.5 + hash(i + 4) * 2), d = R * (1.05 + .25 * ((t * .8 + hash(i + 9)) % 1));
    dot(Math.cos(a) * d, Math.sin(a) * d, 5 + hash(i + 2) * 4, i % 3 ? '#ffb3dc' : '#ffffff');
  }
  if (open > .6) for (let i = 0; i < 3; i++) {   // hot drips
    const u = (t * .9 + i / 3) % 1, x = (-.4 + i * .4) * R, y0 = R * .92;
    shape(spline([[x - 10, y0], [x + 10, y0], [x + 7, y0 + 20 + u * 40], [x, y0 + 32 + u * 50], [x - 7, y0 + 20 + u * 40]]), { fill: GLOW, lw: 6 });
  }
  pop();
}

// —— HOME: the front porch at night ——
export function porch(t, { freezer = 0, lidOpen = 0, fog = 0, pink = 0 } = {}) {
  bands(['#1c1940', '#26214d', '#2f2a5c', '#3a3470'], -1300, 420);
  // the house wall (teal clapboard)
  fillOnly(rect(X0, 120, X1 - X0, 760), '#3f8f8a', { boil: 0 });
  for (let y = 160; y < 860; y += 54) stroke([[X0, y], [X1, y]], 4, { line: '#2f706c' });
  // window with the night sky + moon
  shape(rr(140, 230, 420, 330, 8), {
    fill: '#2b2650', lw: 8, shade: () => {
      shape(ell(250, 320, 46, 46, 30), { fill: '#fff2c4', lw: 5, shade: () => fillOnly(ell(272, 306, 40, 44, 24), '#2b2650', { boil: .2 }) });
      for (let i = 0; i < 9; i++) dot(160 + hash(i) * 380, 250 + hash(i + 3) * 280, 2.5 + hash(i + 7) * 2, '#fff2c4');
    }
  });
  stroke([[350, 230], [350, 560]], 7); stroke([[140, 395], [560, 395]], 7);
  // screen door with warm light inside
  shape(rr(1430, 150, 300, 720, 6), { fill: '#ffd76a', lw: 8, shade: () => { fillOnly(rect(1430, 150, 300, 720), 'rgba(40,30,60,.28)', { boil: 0 }); for (let x = 1450; x < 1730; x += 24) stroke([[x, 150], [x, 870]], 1.5, { line: 'rgba(30,20,40,.35)', boil: 0 }); } });
  stroke([[1430, 500], [1730, 500]], 9, { line: '#e8e2d0' }); dot(1705, 520, 9, '#f2c14e');
  // porch lamp + moths
  shape(rr(1290, 260, 60, 80, 10), { fill: '#ffe08a', lw: 7 }); shape(rr(1280, 240, 80, 24, 6), { fill: '#2a2540', lw: 6 });
  for (let i = 0; i < 3; i++) { const a = t * (3 + i) + i * 2; dot(1320 + Math.cos(a) * (50 + i * 12), 300 + Math.sin(a * 1.3) * 36, 4.5, '#e8e0d0'); }
  // floor boards
  shape(rect(X0, 860, X1 - X0, 700), { fill: '#c98b3c', lw: 6 });
  for (let k = 0; k < 5; k++) stroke([[X0, 900 + k * 48 + k * k * 10], [X1, 900 + k * 48 + k * k * 10]], 4, { line: '#a46c2a' });
  shape(rect(X0, 836, X1 - X0, 28), { fill: '#8a5a24', lw: 6 });
  // a potted plant + a little side table with a fan (that is not helping)
  shape(rr(40, 760, 110, 100, 10), { fill: '#d86a4a', lw: 7 });
  for (const [a, l] of [[-.6, 150], [-.2, 190], [.3, 170], [.7, 130]]) shape(noodle([95, 770], [95 + Math.sin(a) * l, 770 - Math.cos(a) * l], 10, 26, 8), { fill: '#3f8f4a', lw: 6 });
  if (freezer > 0) freezerLid(960, 900, lidOpen);
  if (pink > 0) fillOnly(rect(X0, -1300, X1 - X0, 3000), `rgba(255,63,164,${.16 * pink})`, { boil: 0 });
}
export function freezerLid(x, y, lidOpen) {   // drawn behind the actors: the lid stands up as it opens
  if (lidOpen <= .02) return;
  const h = 150 * lidOpen;
  shape(rr(x - 240, y - 232 - h, 480, h + 10, 12), { fill: '#eef3f6', lw: 7, shade: () => fillOnly(rect(x + 120, y - 240 - h, 120, h + 20), '#cfd9df', { boil: .3 }) });
}
export function chestFreezer(x, y, t, { lidOpen = 1, fog = 0 } = {}) {   // the box, drawn in front of the actors
  push(); translate(x, y);
  shape(rr(-250, -232, 500, 232, 14), { fill: '#f4f7f8', lw: 7, shade: () => { fillOnly(rect(120, -240, 140, 250), '#d6dfe4', { boil: .3 }); fillOnly(rect(-250, -60, 500, 70), '#d6dfe4', { boil: .3 }); } });
  if (lidOpen > .02) shape(rr(-210, -250, 420, 28, 8), { fill: '#9fd8f0', lw: 6 });   // the cold inside
  else shape(rr(-240, -252, 480, 30, 12), { fill: '#eef3f6', lw: 7 });
  shape(rr(-40, -200, 80, 22, 6), { fill: '#b8c4cc', lw: 5 });
  dot(170, -200, 8, '#5fd38a');
  if (fog > 0) for (let i = 0; i < 6; i++) {
    const ph = (t * .45 + i / 6) % 1, fx = -180 + i * 72 + Math.sin(t + i) * 14, fy = -250 - ph * 230;
    fillOnly(ell(fx, fy, 50 + ph * 40, 26 + ph * 14, 18), `rgba(225,245,255,${.55 * fog * (1 - ph)})`, { boil: .7 });
  }
  pop();
}

// —— WORLD 2: lava ——
export function lava(t) {
  bands(['#a8160f', '#c8241a', '#e0402a', '#ff6a3d'], -1300, 680);
  // volcanoes
  for (const [vx, vw, vh] of [[180, 520, 520], [1500, 700, 640], [2400, 600, 480]]) {
    shape([[vx - vw / 2, 640], [vx - 70, 640 - vh], [vx + 70, 640 - vh], [vx + vw / 2, 640]], { fill: '#2a1216', lw: 7, shade: () => fillOnly([[vx + 20, 640 - vh], [vx + 70, 640 - vh], [vx + vw / 2, 640], [vx + 120, 640]], '#1a0b0e', { boil: .3 }) });
    shape(spline([[vx - 70, 640 - vh], [vx - 30, 640 - vh + 90], [vx - 10, 640 - vh + 40], [vx + 20, 640 - vh + 130], [vx + 70, 640 - vh]]), { fill: '#ff7a1f', lw: 6 });
    for (let i = 0; i < 3; i++) { const ph = (t * .5 + i / 3 + hash(vx)) % 1; fillOnly(ell(vx + Math.sin(i * 3 + t) * 40, 640 - vh - 40 - ph * 280, 40 + ph * 60, 30 + ph * 40, 20), `rgba(40,20,24,${.6 * (1 - ph)})`, { boil: .6 }); }
  }
  // ground: black rock with rivers of lava
  shape(rect(X0, 640, X1 - X0, 900), { fill: '#24100f', lw: 7 });
  for (const [y, w] of [[700, 40], [800, 70], [960, 90]]) {
    const pts = []; for (let x = X0; x <= X1; x += 160) pts.push([x, y + Math.sin(x * .004 + y) * 18]);
    const top = pts, bot = pts.map(([x, yy]) => [x, yy + w]).reverse();
    shape([...spline(top, false, 4), ...spline(bot, false, 4)], { fill: '#ff7a1f', lw: 6, shade: () => { for (let i = 0; i < 12; i++) fillOnly(ell(-200 + i * 220 + Math.sin(t + i) * 20, y + w * .5, 30, w * .22, 12), '#ffd23f', { boil: .5 }); } });
    for (let i = 0; i < 4; i++) { const ph = (t * 1.2 + i * .27 + y * .01) % 1; if (ph < .5) shape(ell(100 + i * 520 + y % 300, y + w * .4 - ph * 30, 10 + ph * 30, 8 + ph * 24, 14), { fill: '#ffb03a', lw: 5 }); }
  }
}
export function lavaRock(x, y) {
  shape(spline([[x - 230, y], [x - 210, y - 120], [x - 90, y - 170], [x + 80, y - 160], [x + 200, y - 100], [x + 230, y]]), { fill: '#3a1c1c', lw: 7, shade: () => fillOnly(ell(x + 120, y - 60, 120, 90, 20), '#2a1214', { boil: .3 }) });
}
export function lavaSlug(x, y, t, { look = [-.5, .2], s = 1, sizzle = 0 } = {}) {
  push(); translate(x, y); scale(s);
  const b = Math.sin(t * 6) * 6;
  shape(spline([[-110, 0], [-100, -50], [-40, -90 - b], [30, -84 - b], [90, -50], [120, 0]]), {
    fill: '#ff8a2a', lw: 7, shade: () => { fillOnly(ell(40, -20, 70, 40, 20), '#e0601a', { boil: .3 }); for (const [sx, sy, sr] of [[-60, -40, 12], [-20, -60, 9], [20, -40, 14], [60, -30, 8]]) fillOnly(ell(sx, sy, sr, sr * .8, 12), '#5a1e10', { boil: .3 }); }
  });
  for (const ex of [-20, 34]) { stroke([[ex, -84], [ex + 4, -150]], 7); eye(ex + 4, -162, 18, 18, { look, pupil: 4, skin: '#ff8a2a', lid: .2 }); }
  mouth(60, -30, 40, { o: sizzle * .5, sm: .4, lw: 5, teeth: false });
  if (sizzle > 0) for (let i = 0; i < 3; i++) { const ph = (t * 2 + i / 3) % 1; stroke(spline([[i * 30 - 30, -100 - ph * 60], [i * 30 - 20, -120 - ph * 60], [i * 30 - 34, -140 - ph * 60]], false), 5, { line: `rgba(255,255,255,${(1 - ph) * sizzle})` }); }
  pop();
}

// —— WORLD 3: ice ——
export function ice(t) {
  bands(['#cfeaf8', '#dcf1fb', '#e8f6ff', '#f3fbff'], -1300, 680);
  for (const [x, w, h] of [[120, 300, 560], [560, 220, 420], [1520, 380, 640], [2050, 260, 460], [-500, 300, 500]]) {
    shape([[x - w / 2, 640], [x - w * .2, 640 - h * .7], [x, 640 - h], [x + w * .25, 640 - h * .6], [x + w / 2, 640]], { fill: '#ffffff', lw: 7, shade: () => fillOnly([[x, 640 - h], [x + w * .25, 640 - h * .6], [x + w / 2, 640], [x + 10, 640]], '#9fd8f0', { boil: .3 }) });
  }
  shape(rect(X0, 640, X1 - X0, 900), { fill: '#f7fcff', lw: 7, shade: () => { for (const [y, a] of [[720, .4], [820, .6], [960, .5]]) stroke(spline([[X0, y], [0, y - 20], [900, y + 14], [1900, y - 10], [X1, y]], false, 6), 5, { line: `rgba(31,61,122,${a})` }); } });
  for (const [x, y] of [[300, 780], [1700, 820], [1150, 980]]) shape(spline([[x - 60, y], [x - 20, y - 8], [x + 30, y + 4], [x + 70, y], [x + 30, y + 14]]), { fill: '#1f3d7a', lw: 5 });   // crevasses
  for (let i = 0; i < 40; i++) {   // snow, on twos
    const tq = Math.floor(t * 12) / 12, x = (hash(i) * 2400 + Math.sin(tq * 1.5 + i) * 30) % 2400 - 240, y = ((hash(i + 5) * 1400 + tq * (60 + hash(i + 2) * 70)) % 1400) - 300;
    dot(x, y, 4 + hash(i + 8) * 4, '#ffffff');
  }
}
export function snowBlob(x, y, t, { look = [.4, 0], sneeze = 0, s = 1 } = {}) {
  push(); translate(x, y); scale(s, s * (1 - sneeze * .15));
  shape(spline([[-80, 0], [-84, -70], [-30, -120], [40, -116], [84, -64], [80, 0]]), { fill: '#ffffff', lw: 7, shade: () => fillOnly(ell(40, -40, 60, 60, 20), '#cdeaf7', { boil: .3 }) });
  shape(spline([[-60, -30], [0, -10], [60, -30], [40, 0], [-40, 0]]), { fill: '#1f3d7a', lw: 5 });   // belly scarf-ish patch
  eye(-24, -76, 16, 18, { look, pupil: 4, skin: '#ffffff', lid: sneeze > .5 ? 1 : .1 }); eye(20, -78, 14, 17, { look, pupil: 4, skin: '#ffffff', lid: sneeze > .5 ? 1 : .1 });
  shape([[-8, -54], [12, -54], [2, -36]], { fill: '#ff9a3c', lw: 5 });
  if (sneeze > 0) for (let i = 0; i < 8; i++) { const a = -.6 + i * .15, d = 40 + sneeze * 120; dot(10 + Math.cos(a) * d, -46 + Math.sin(a) * d * .6, 5, '#ffffff'); }
  pop();
}

// —— WORLD 4: beige (brain fog) ——
export function beige(t) {
  fillOnly(rect(X0, -1300, X1 - X0, 2200), '#e9dcc0', { boil: 0 });
  for (let x = -1800; x < 4000; x += 300) stroke([[x, -1300], [x, 860]], 3, { line: '#d8c8a8' });
  shape(rect(X0, 860, X1 - X0, 700), { fill: '#d2bf9b', lw: 6 });
  shape(rect(X0, 830, X1 - X0, 32), { fill: '#b8a283', lw: 6 });
  // a beige door, a beige picture of beige, a beige clock, a beige plant
  shape(rr(1480, 200, 260, 640, 6), { fill: '#d8c8a8', lw: 7, shade: () => { shape(rr(1510, 240, 200, 240, 4), { fill: '#cdbb98', lw: 4 }); shape(rr(1510, 520, 200, 280, 4), { fill: '#cdbb98', lw: 4 }); } });
  dot(1700, 540, 10, '#8c7a5e');
  shape(rr(300, 260, 300, 220, 6), { fill: '#b8a283', lw: 7, shade: () => fillOnly(rr(330, 290, 240, 160, 4), '#e9dcc0', { boil: .3 }) });
  push(); translate(1000, 260);
  shape(ell(0, 0, 70, 70, 36), { fill: '#f1e6cf', lw: 7 });
  const sec = Math.floor(t); for (const [a, l, w] of [[sec / 60 * TAU, 56, 4], [-.6, 40, 7], [1.2, 30, 7]]) stroke([[0, 0], [Math.sin(a) * l, -Math.cos(a) * l]], w);
  dot(0, 0, 6); pop();
  shape(rr(120, 740, 100, 120, 8), { fill: '#b8a283', lw: 7 });
  for (const [a, l] of [[-.4, 140], [0, 170], [.45, 130]]) shape(noodle([170, 750], [170 + Math.sin(a) * l, 750 - Math.cos(a) * l], 8, 24, 8), { fill: '#c9b58f', lw: 6 });
}
export function dustBunny(x, y, t, { blink = 0, look = [0, 0], s = 1 } = {}) {
  push(); translate(x, y); scale(s);
  const fur = []; for (let i = 0; i < 28; i++) { const a = i / 28 * TAU, k = i % 2 ? 1.12 : .94; fur.push([Math.cos(a) * 62 * k, -58 + Math.sin(a) * 56 * k]); }
  shape(fur, { fill: '#cbb894', lw: 6, shade: () => fillOnly(ell(20, -40, 40, 34, 16), '#b8a27e', { boil: .3 }) });
  eye(-18, -64, 15, 17, { look, pupil: 4, skin: '#cbb894', lid: blink }); eye(18, -64, 15, 17, { look, pupil: 4, skin: '#cbb894', lid: blink });
  pop();
}
