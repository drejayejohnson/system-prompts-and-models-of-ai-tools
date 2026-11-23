import { init, frame, reset, translate, scale, text, screenRect, push, pop } from './toon.js';
import { loretta, neecy } from './chars.js';
import * as Wd from './worlds.js';
init(document.getElementById('c'));
window.DUR = 1;
window.render = t => {
  frame(t); screenRect('#f4efe6'); reset();
  const L = (x, y, s, o) => { reset(); translate(x, y); scale(s); loretta({ x: 0, y: 0, t, ...o }); };
  const N = (x, y, s, o) => { reset(); translate(x, y); scale(s); neecy({ x: 0, y: 0, t, ...o }); };
  L(220, 1000, .95, { fanA: -.4, armR: { h: [70, 40], bend: 40 } });
  N(560, 1000, .95, { tea: 1, armR: { h: [40, 80], bend: 50 } });
  // expressions: Loretta worried / panic / relief / mad ; Neecy deadpan / sip / smile
  const ex = [[{ brow: .8, mouth: { o: .3 } }], [{ brow: 1, eyeS: 1.25, pupil: 3, mouth: { o: .9, w: 1.1 }, glow: 1 }], [{ lid: .5, brow: .2, mouth: { sm: .8 } }], [{ brow: -1, mouth: { o: .5, sm: -.6 } }]];
  ex.forEach(([o], i) => { reset(); translate(940 + i * 250, 560); scale(.62); loretta({ x: 0, y: 0, t, ...o }); });
  [{}, { lid: .75, mouth: { sm: -.3 } }, { lid: .35, mouth: { sm: .7 }, brow: .3 }, { closed: true, mouth: { sm: .6 } }].forEach((o, i) => { reset(); translate(960 + i * 250, 1050); scale(.62); neecy({ x: 0, y: 0, t, face: -1, ...o }); });
  reset(); text('LORETTA "RETTA" · NEECY', 960, 40, { font: '800 40px "Baloo 2"' });
};
window.render(0); await document.fonts.ready; window.READY = true;
