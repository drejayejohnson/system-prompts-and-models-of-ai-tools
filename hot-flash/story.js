// story.js — the single source of truth: dialogue start times, shots, wipes, world tags, key beats, music cues.
// Characters step at 12 fps (q); camera, portal and wipes move on ones (24 fps).
export const DUR = 62.6;
export const q = t => Math.floor(t * 12 + 1e-6) / 12;

export const VO = {
  l1: 1.3, n1: 4.3, l2: 9.0, n2: 10.4,
  l3: 17.3, n3: 19.5,
  l4: 23.7, l5: 26.3, n4: 29.2,
  l6: 35.5, n5: 37.9, l7a: 40.8, l7b: 41.9, l7c: 43.2, n6: 44.7,
  l8: 49.7, n7: 51.4, l9: 55.0, n8: 56.3,
};

// [start, end, shot, world]
export const SHOTS = [
  [0, 4.0, 'porchTwo', 'porch'], [4.0, 7.3, 'nCU1', 'porch'], [7.3, 8.4, 'glow1', 'porch'], [8.4, 8.95, 'burst', 'porch'],
  [8.95, 10.1, 'lCUpanic', 'porch'], [10.1, 15.1, 'nCU2', 'porch'], [15.1, 15.75, 'suck1', 'porch'], [15.75, 16.0, 'rush', 'porch'],
  [16.0, 17.1, 'lavaWide', 'lava'], [17.1, 19.2, 'lavaLCU', 'lava'], [19.2, 22.6, 'lavaTwo', 'lava'],
  [22.6, 28.9, 'iceTwo', 'ice'], [28.9, 32.45, 'iceNCU', 'ice'], [32.45, 33.5, 'iceGo', 'ice'],
  [33.5, 40.7, 'beigeTwo', 'beige'], [40.7, 41.8, 'mood1', 'beige'], [41.8, 43.1, 'mood2', 'beige'], [43.1, 44.5, 'mood3', 'beige'],
  [44.5, 48.0, 'beigeNCU', 'beige'], [48.0, 48.6, 'beigeGo', 'beige'],
  [48.6, 51.2, 'freezer', 'home'], [51.2, 54.5, 'fzClose', 'home'], [54.5, 58.6, 'button', 'home'],
  [58.6, DUR, 'end', 'end'],
];
export const shotAt = t => SHOTS.find(s => t >= s[0] && t < s[1]) || SHOTS[SHOTS.length - 1];

// full-screen swirl wipes through the portal: [centre time, half-width]
export const WIPES = [[16.0, .22], [22.6, .2], [33.5, .2], [48.6, .2]];

// world readout (top left): [start, end, line 1, line 2, bg, fg]
export const TAGS = [
  [0.3, 7.2, 'HOME', 'FRONT PORCH · 9:47 PM', '#2f2a5c', '#ffe08a'],
  [16.2, 22.4, 'WORLD 2', 'HOTTER', '#1e0f12', '#ff8a2a'],
  [22.8, 28.8, 'WORLD 3', 'COLD (AND SWEATY)', '#1f3d7a', '#e8f6ff'],
  [33.7, 40.6, 'WORLD 4', 'WHY ARE WE HERE?', '#b8a283', '#fffaf0'],
  [48.8, 52.7, 'HOME', 'FRONT PORCH · 9:48 PM', '#2f2a5c', '#ffe08a'],
];

export const T = {
  title: [0.6, 4.75],
  glow1: 7.35, burst: 8.45, suckL: 15.15, suckN: 15.35,
  lavaLandL: 16.25, lavaLandN: 16.45, sizzle: [19.0, 19.6], glow2: 21.45, suck2: 22.05,
  iceLandL: 22.85, iceLandN: 23.0, shiver: 25.3, sneeze: 28.3, glow3: 32.5, suck3: 33.0,
  beigeLandL: 33.8, beigeLandN: 33.95, bunnyBlink: [37.0, 40.2], glow4: 48.0,
  homeLandL: 48.85, homeLandN: 49.0, lid: 49.1, glow5: 54.6, bloom: 57.95, end: 58.6,
};

// music cues (music.py): the first beat of each cue is its cut
export const CUES = [
  { name: 'theme', t0: 0.0, t1: 7.3, bpm: 100 },
  { name: 'panic', t0: 7.3, t1: 16.0 },
  { name: 'surf', t0: 16.0, t1: 22.6, bpm: 150 },
  { name: 'lullaby', t0: 22.6, t1: 33.5, bpm: 84 },
  { name: 'kazoo', t0: 40.7, hits: [40.7, 41.8, 43.1] },
  { name: 'rhodes', t0: 48.6, t1: 57.95, bpm: 76 },
  { name: 'finale', t0: 57.95, t1: DUR, hit: 58.6 },
];
export const CREDITS = [
  'Voices: Kokoro TTS (Apache-2.0) · Score & sound synthesized in code',
  'Fonts: Baloo 2, VT323, Lilita One (SIL OFL 1.1)',
];
