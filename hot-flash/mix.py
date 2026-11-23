"""Mix: procedural foley (from events.json) + dialogue (voices/) + score (music/score.wav, ducked under dialogue)
+ one ambience bed per world → out/mix.wav. Portal/whoosh/pop recipes adapted from the Lemo-Opuscar Sci-Fi Sitcom Toon demo (MIT).
Usage: python mix.py   (after events.mjs, voice.py, music/score.py; LIB must point at the library)"""
import sys, os, json, numpy as np, soundfile as sf
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.environ['LIB'], 'core/audio'))
from sfx import SR, t_, env_exp, bp, lp, hp, norm, click, whoosh, pop, thump, compress, limit, add
from scipy.ndimage import maximum_filter1d, uniform_filter1d
from scipy.signal import fftconvolve
E = json.load(open(os.path.join(HERE, 'events.json'))); DUR = E['dur']; N = int(DUR * SR)
LINES = {l['id']: l for l in json.load(open(os.path.join(HERE, 'lines.json')))}
rng = np.random.default_rng(5)
def nz(d): return rng.standard_normal(int(round(d * SR)))
def brown_(d): w = np.cumsum(nz(d)); w -= np.linspace(w[0], w[-1], len(w)); return norm(hp(w, 20))
sfxb, vob, amb = np.zeros((N, 2)), np.zeros((N, 2)), np.zeros((N, 2))
def sweep(f0, f1, d, curve=1.0): tt = t_(d); f = f0 * (f1 / f0) ** ((tt / d) ** curve); return np.sin(2 * np.pi * np.cumsum(f) / SR)
def fade(x, a=.005, r=.02):
    n = len(x); x = x.copy(); A, R = min(n, int(a * SR)), min(n, int(r * SR)); x[:A] *= np.linspace(0, 1, A); x[n - R:] *= np.linspace(1, 0, R); return x
def bpsweep(x, f0, f1, q=.35):
    out = np.zeros_like(x); n = len(x)
    for i in range(0, n, 480):
        f = f0 * (f1 / f0) ** (i / n); s = bp(x[max(0, i - 2400):i + 480], f * (1 - q), min(f * (1 + q), 20000)); out[i:i + 480] = s[-len(out[i:i + 480]):]
    return out

# —— foley ——
def flap(): d = .12; return norm(bp(nz(d), 300, 2200) * np.sin(np.pi * t_(d) / d) ** 2 + thump(.2, 120)[:int(d * SR)] * .3)
def clink():
    out = np.zeros(int(.5 * SR))
    for k, f in enumerate([2650, 3420, 4180]):
        s = int(k * .045 * SR); x = np.sin(2 * np.pi * f * t_(.4)) * env_exp(.4, .09) + .4 * np.sin(2 * np.pi * f * 2.7 * t_(.4)) * env_exp(.4, .03); out[s:s + len(x)] += x[:len(out) - s] * (1 - k * .25)
    return norm(out)
def slurp(d): tt = t_(d); x = bp(nz(d), 600, 3000) * (.5 + .5 * np.sin(2 * np.pi * 18 * tt)) ** 2 * np.sin(np.pi * tt / d); return norm(x)
def zzzt(d):
    tt = t_(d); buzz = np.sign(np.sin(2 * np.pi * 120 * tt)) * .3 + bp(nz(d), 2000, 6000) * (rng.random(len(tt)) > .7) * .6
    rise = np.sin(2 * np.pi * np.cumsum(300 + 900 * tt / d) / SR) * .3
    return fade(norm(lp(buzz + rise, 7000) * np.minimum(1, tt / .15)), .02, .08)
def portal_open():
    d = 1.5; tt = t_(d)
    boom = np.sin(2 * np.pi * np.cumsum(42 + 60 * np.exp(-tt / .12)) / SR) * env_exp(d, .45)
    down = bpsweep(nz(d), 6000, 300, .4) * env_exp(d, .5)
    swirl = np.sin(2 * np.pi * np.cumsum(300 + 500 * (tt / d) + 120 * np.sin(2 * np.pi * 7 * tt)) / SR) * np.sin(np.pi * np.minimum(tt / d, 1)) * .35
    return norm(boom + down * .7 + swirl)
def portal_hum(d):
    tt = t_(d); lfo = np.sin(2 * np.pi * .9 * tt)
    x = np.sin(2 * np.pi * 82 * tt + 2 * np.sin(2 * np.pi * 3 * tt)) * .5 + np.sin(2 * np.pi * 164.7 * tt) * .25 + bp(nz(d), 300, 900) * (.5 + .3 * lfo) * .5
    return fade(norm(x), .3, .4)
def portal_close(): d = .5; tt = t_(d); x = bpsweep(nz(d), 300, 3000, .4)[::-1] * np.linspace(0, 1, len(tt)) ** 2; return norm(np.concatenate([x, thump(1, 60) * .8]))
def portal_whoosh(): d = .4; x = bpsweep(nz(d), 400, 4000, .3) * np.sin(np.pi * t_(d) / d) ** 2; return norm(x + np.sin(2 * np.pi * np.cumsum(np.linspace(200, 900, len(x))) / SR) * np.sin(np.pi * t_(d) / d) * .3)
def suck(): d = .35; x = bpsweep(nz(d), 3000, 250, .4) * np.linspace(.3, 1, int(round(d * SR))); return norm(np.concatenate([x, pop(.8)[:int(.12 * SR)] * .6]))
def boing(): d = .7; tt = t_(d); f = 180 * (1 + .35 * np.sin(2 * np.pi * 16 * tt) * np.exp(-tt / .25)) * (1 + .6 * np.exp(-tt / .04)); return norm(np.sin(2 * np.pi * np.cumsum(f) / SR) * env_exp(d, .22))
def thud(): return norm(thump(1, 70) + np.pad(lp(nz(.15), 1200) * env_exp(.15, .03), (0, int(.2 * SR))))
def crunch(): d = .25; return norm(bp(nz(d), 1500, 7000) * (rng.random(int(round(d * SR))) > .6) * env_exp(d, .08) + thump(.5, 90)[:int(d * SR)] * .4)
def sizzle(d): tt = t_(d); return fade(norm(hp(nz(d), 3000) * (rng.random(len(tt)) > .5) * (.6 + .4 * np.sin(2 * np.pi * 3 * tt))), .05, .2)
def chatter(d):
    out = np.zeros(int(d * SR)); k = 0
    while k * .075 < d:
        c = click(2.2 + rng.random() * .4, .6 * min(1, k * .075 / 1.0)); s = int(k * .075 * SR); out[s:s + len(c)] += c[:len(out) - s]; k += 1
    return fade(out, .01, .3)
def plink(): return norm(sweep(1800, 900, .08) * env_exp(.08, .03))
def sneeze():
    a = bp(nz(.35), 400, 2500) * np.linspace(0, 1, int(.35 * SR)) ** 2 * .4
    b = bp(nz(.25), 800, 6000) * env_exp(.25, .06)
    return norm(np.concatenate([a, b + sweep(900, 500, .25) * env_exp(.25, .05) * .5]))
def blip(): d = .05; return norm(np.sin(2 * np.pi * 1700 * t_(d)) * np.sin(np.pi * t_(d) / d))
def lid(): d = .6; tt = t_(d); creak = np.sin(2 * np.pi * np.cumsum(300 + 80 * np.sin(2 * np.pi * 11 * tt)) / SR) * np.sin(np.pi * tt / d) * .3; x = np.concatenate([creak, thump(.8, 110)[:int(.25 * SR)]]); return norm(x + 0)
def cold_hiss(d): tt = t_(d); return fade(norm(bp(nz(d), 3000, 9000)) * env_exp(d, d * .6), .05, .4)
def slam():
    d = 1.0; tt = t_(d)
    return norm(np.sin(2 * np.pi * np.cumsum(40 + 90 * np.exp(-tt / .05)) / SR) * env_exp(d, .3) + bp(nz(d), 1000, 7000) * env_exp(d, .05) * .6)
def title_pop(): return norm(pop(1)[:int(.15 * SR)])

FX = {'flap': (flap, .14), 'clink': (clink, .22), 'zzzt': None, 'portalOpen': (portal_open, .6), 'portalClose': (portal_close, .45), 'portalWhoosh': (portal_whoosh, .42),
      'suck': (suck, .38), 'whooshBig': (lambda: whoosh(.45), .4), 'pop': (lambda: pop(1), .3), 'boing': (boing, .35), 'thud': (thud, .5), 'crunch': (crunch, .45),
      'plink': (plink, .16), 'sneeze': (sneeze, .45), 'blip': (blip, .3), 'lid': (lid, .45), 'slam': (slam, .55), 'title': (title_pop, .3)}
for e in E['ev']:
    ty, t, v = e['type'], e['t'], e.get('v', 1.0)
    if ty in FX and FX[ty]: f, gn = FX[ty]; add(sfxb, f() * v, t, gn, float(rng.uniform(-.2, .2)))
    elif ty == 'zzzt': add(sfxb, zzzt(e['d']) * v, t, .22)
    elif ty == 'portalHum': add(sfxb, portal_hum(e['d']) * v, t, .14)
    elif ty == 'slurp': add(sfxb, slurp(e['d']) * v, t, .2)
    elif ty == 'sizzle': add(sfxb, sizzle(e['d']) * v, t, .14)
    elif ty == 'chatter': add(sfxb, chatter(e['d']) * v, t, .16)
    elif ty == 'coldHiss': add(sfxb, cold_hiss(e['d']) * v, t, .12)

# —— ambience: one bed per world ——
def crickets(d):
    tt = t_(d); x = np.zeros_like(tt)
    for f, rate, ph in [(4300, 2.1, 0), (4700, 1.7, .4)]:
        gate = (np.sin(2 * np.pi * rate * tt + ph) > .6) * (np.sin(2 * np.pi * 30 * tt) > 0)
        x += np.sin(2 * np.pi * f * tt) * uniform_filter1d(gate.astype(float), 200)
    return x * .02 + lp(brown_(d), 250) * .02
def lava_bed(d):
    out = lp(brown_(d), 200) * .06
    for k in range(int(d * 4)):
        f0 = 80 + rng.random() * 120; b = sweep(f0, f0 * 2.5, .09) * np.sin(np.pi * t_(.09) / .09) * .05; s = int(rng.random() * (d - .1) * SR); out[s:s + len(b)] += b
    return out
def wind(d): tt = t_(d); return bp(brown_(d), 200, 1400) * .05 * (.7 + .3 * np.sin(2 * np.pi * .3 * tt))
def beige_bed(d):   # fluorescent hum + a clock tick: the only sounds in brain fog
    tt = t_(d); x = (np.sin(2 * np.pi * 120 * tt) + .5 * np.sin(2 * np.pi * 240 * tt) + .3 * np.sin(2 * np.pi * 360 * tt)) * .008
    for k in range(int(d) + 1):
        s = int(k * SR); tk = hp(nz(.025), 2500) * env_exp(.025, .003) * (.06 if k % 2 else .045)
        if s < len(x): x[s:s + len(tk)] += tk[:len(x) - s]
    return x
def freezer_hum(d): tt = t_(d); return (np.sin(2 * np.pi * 60 * tt) * .4 + np.sin(2 * np.pi * 180 * tt) * .2 + bp(nz(d), 100, 400) * .3) * .02
for e in E['ev']:
    if e['type'] != 'amb': continue
    t, d, w = e['t'], e['d'], e['w']
    if w == 'porch': add(amb, fade(crickets(d), .05, .3), t, 1.0)
    elif w == 'lava': add(amb, fade(lava_bed(d), .05, .25), t - .1, 1.0)   # bubbles ride over the wipe (L-cut)
    elif w == 'ice': add(amb, fade(wind(d), .05, .05), t, 1.0)
    elif w == 'beige': add(amb, fade(beige_bed(d), .02, .02), t, 1.0)
    elif w == 'home': add(amb, fade(crickets(d) + freezer_hum(d) * (t_(d) > .6), .2, .05), t, 1.0)
# lava bubbling leaks past the wipe into the ice world (L-cut), the portal hum leads every jump (J-cut, in events)
add(amb, fade(lava_bed(.8), .01, .7), 22.6, .8)

# —— dialogue ——
for e in E['ev']:
    if e['type'] != 'vo': continue
    y, sr = sf.read(os.path.join(HERE, 'voices', e['id'] + '.wav'))
    y = compress(y / np.abs(y).max(), .28, 3.2)
    y = y / (np.sqrt((y ** 2).mean()) + 1e-9) * .12
    who = LINES[e['id']]['who']
    add(vob, y, e['t'], {'NEECY': 1.0, 'LORETTA': .92}[who], {'NEECY': .12, 'LORETTA': -.12}[who])
er = np.zeros(int(.09 * SR)); er[0] = 1
for dly, gn in [(.011, .25), (.019, .18), (.031, .12), (.047, .08), (.067, .05)]: er[int(dly * SR)] += gn
vob = np.stack([fftconvolve(vob[:, c], er)[:N] for c in range(2)], 1)

# —— score + ducking (~ −7 dB under dialogue) ——
mus, _ = sf.read(os.path.join(HERE, 'music', 'score.wav'))
mus = mus[:N] if len(mus) >= N else np.pad(mus, ((0, N - len(mus)), (0, 0)))
act = (np.abs(vob).max(1) > .01).astype(float)
duck = 1 - .55 * np.clip(uniform_filter1d(maximum_filter1d(act, int(.3 * SR)), int(.15 * SR)), 0, 1)
mix = mus * .4 * duck[:, None] + sfxb * .8 + vob * 1.0 + amb * .9
for c in range(2): mix[:, c] = limit(mix[:, c], .95)
os.makedirs(os.path.join(HERE, 'out'), exist_ok=True)
sf.write(os.path.join(HERE, 'out', 'mix.wav'), mix.astype(np.float32), SR)
def rms_db(x): return 20 * np.log10(np.sqrt((x ** 2).mean()) + 1e-9)
print('mix peak %.3f  rms %.1f dB | voice %.1f  music %.1f  sfx %.1f  amb %.1f' % (np.abs(mix).max(), rms_db(mix), rms_db(vob), rms_db(mus * .4 * duck[:, None]), rms_db(sfxb * .8), rms_db(amb)))
