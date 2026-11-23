"""Original score for Hot Flash → music/score.wav (48 kHz stereo, full length) + music/stems/*.wav
All synthesized in numpy (instrument functions adapted from the Lemo-Opuscar Sci-Fi Sitcom Toon demo, MIT).
Cue times come from events.json (exported from story.js): each cue's first beat lands on its cut.
Usage: python music/score.py"""
import json, os, numpy as np, soundfile as sf
from scipy.signal import butter, sosfilt, fftconvolve
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(HERE)
E = json.load(open(os.path.join(ROOT, 'events.json'))); DUR = E['dur']
CUE = {e['name']: e for e in E['ev'] if e['type'] == 'cue'}
SR = 48000; N = int(DUR * SR); BEAT = .5
rng = np.random.default_rng(11)

# ———————————————— basics ————————————————
def tt(d): return np.arange(int(round(d * SR))) / SR
def mf(m): return 440 * 2 ** ((m - 69) / 12)
NOTE = {'C': 0, 'C#': 1, 'Db': 1, 'D': 2, 'D#': 3, 'Eb': 3, 'E': 4, 'F': 5, 'F#': 6, 'Gb': 6, 'G': 7, 'G#': 8, 'Ab': 8, 'A': 9, 'A#': 10, 'Bb': 10, 'B': 11}
def M(s):   # 'D5' → 74
    n, o = (s[:2], s[2:]) if len(s) > 2 and s[1] in '#b' else (s[:1], s[1:]); return 12 * (int(o) + 1) + NOTE[n]
def lp(x, f, o=2): return sosfilt(butter(o, min(f, SR * .45), 'low', fs=SR, output='sos'), x)
def hp(x, f, o=2): return sosfilt(butter(o, f, 'high', fs=SR, output='sos'), x)
def bp(x, a, b, o=2): return sosfilt(butter(o, [a, b], 'band', fs=SR, output='sos'), x)
def adsr(n, a=.005, d=.1, s=.6, r=.1, hold=None):
    e = np.zeros(n); A, D, R = int(a * SR), int(d * SR), int(r * SR); H = n - R if hold is None else int(hold * SR)
    H = max(H, 1); i = np.arange(n)
    e = np.where(i < A, i / max(A, 1), np.where(i < A + D, 1 - (1 - s) * (i - A) / max(D, 1), s))
    rel = np.clip(1 - (i - H) / max(R, 1), 0, 1); e = np.where(i >= H, e[min(H, n - 1)] * rel, e)
    return e
def saw(ph): return 2 * (ph % 1) - 1
def sq(ph, w=.5): return np.where(ph % 1 < w, 1., -1.)
def tri(ph): return 2 * np.abs(2 * (ph % 1) - 1) - 1

class Bus:
    def __init__(s, name): s.name = name; s.b = np.zeros((N, 2))
    def add(s, x, at, g=1., pan=0.):
        st = int(round(at * SR))
        if x.ndim == 1: l, r = np.cos((pan + 1) * np.pi / 4) * 1.414, np.sin((pan + 1) * np.pi / 4) * 1.414; x = np.stack([x * l, x * r], 1)
        if st < 0: x = x[-st:]; st = 0
        e = min(N, st + len(x));
        if e > st: s.b[st:e] += x[:e - st] * g
    def cut(s, t0, t1, fade=.008):   # silence a range (hard cut)
        a, b = int(t0 * SR), int(t1 * SR); f = int(fade * SR)
        s.b[a:b] = 0
        if a - f > 0: s.b[a - f:a] *= np.linspace(1, 0, f)[:, None]
BUS = {k: Bus(k) for k in ['drums', 'bass', 'lead', 'harm', 'fx']}

# ———————————————— instruments ————————————————
def theremin(notes, glide=.07, vib=.32, rate=5.7, bright=.14, v=1.):
    """notes: [(t, dur, midi)] played legato; returns (start, signal)"""
    t0 = notes[0][0]; t1 = max(t + d for t, d, _ in notes) + .25; n = int((t1 - t0) * SR)
    target = np.full(n, float(notes[0][2])); amp = np.zeros(n)
    for t, d, m in notes:
        a, b = int((t - t0) * SR), int((t + d - t0) * SR); target[a:] = m
        env = adsr(b - a + int(.12 * SR), .035, .08, .85, .12, hold=d); amp[a:a + len(env)] = np.maximum(amp[a:a + len(env)], env[:n - a])
    k = 1 - np.exp(-1 / (glide * SR))
    from scipy.signal import lfilter
    mid = lfilter([k], [1, -(1 - k)], target, zi=[target[0] * (1 - k)])[0]
    # vibrato fades in 150 ms after each note starts
    vib_env = np.zeros(n)
    for t, d, m in notes:
        a = int((t - t0) * SR); L = int((d + .12) * SR); w = np.clip((np.arange(L) / SR - .15) / .25, 0, 1); vib_env[a:a + L] = np.maximum(vib_env[a:a + L], w[:n - a])
    ph_v = np.arange(n) / SR * rate * 2 * np.pi
    f = mf(mid + vib * vib_env * np.sin(ph_v)); ph = np.cumsum(f) / SR
    x = np.sin(2 * np.pi * ph) + bright * np.sin(4 * np.pi * ph) + .05 * np.sin(6 * np.pi * ph)
    return t0, lp(x * amp, 5000) * v
def bass(t, d, m, v=1., cut=900):
    n = int((d + .06) * SR); ph = np.cumsum(np.full(n, mf(m))) / SR
    x = .7 * saw(ph) + .6 * np.sin(2 * np.pi * ph * .5 * 2) ; e = adsr(n, .004, .15, .55, .05, hold=d)
    fe = cut * (.35 + .65 * np.exp(-np.arange(n) / SR / .12))
    y = np.zeros(n); seg = 256
    for i in range(0, n, seg): y[i:i + seg] = lp(x[max(0, i - 2048):i + seg], fe[i])[-len(x[i:i + seg]):]
    return y * e * v
def pluck(t, d, m, v=1., w=.3, cut=3200):
    n = int((d + .15) * SR); ph = np.cumsum(np.full(n, mf(m))) / SR
    return lp(sq(ph, w) * adsr(n, .002, .09, .25, .1, hold=d), cut) * v
def pad(d, ms, v=1., cut=1600, att=.3):
    n = int((d + .6) * SR); x = np.zeros(n)
    for m in ms:
        for dt in (-.08, 0, .09):
            ph = np.cumsum(np.full(n, mf(m + dt))) / SR + rng.random(); x += saw(ph)
    return lp(x / len(ms) / 3, cut, 2) * adsr(n, att, .3, .8, .5, hold=d) * v
def rhodes(d, m, v=1.):
    n = int((d + .8) * SR); tn = np.arange(n) / SR; f = mf(m)
    x = np.sin(2 * np.pi * f * tn) * np.exp(-tn / 1.6) + .35 * np.sin(2 * np.pi * f * 2 * tn) * np.exp(-tn / .35) + .12 * np.sin(2 * np.pi * f * 7.1 * tn) * np.exp(-tn / .04)
    return x * (1 + .15 * np.sin(2 * np.pi * 4.5 * tn)) * adsr(n, .003, .2, 1, .3, hold=d) * v
def vibes(d, m, v=1.):
    n = int(1.6 * SR); tn = np.arange(n) / SR; f = mf(m)
    x = np.sin(2 * np.pi * f * tn) * np.exp(-tn / .9) + .3 * np.sin(2 * np.pi * f * 4 * tn) * np.exp(-tn / .2) + .1 * np.sin(2 * np.pi * f * 10 * tn) * np.exp(-tn / .05)
    return x * (1 + .35 * np.sin(2 * np.pi * 5.5 * tn)) * v
def xylo(m, v=1.):
    n = int(.5 * SR); tn = np.arange(n) / SR; f = mf(m)
    return (np.sin(2 * np.pi * f * tn) * np.exp(-tn / .18) + .4 * np.sin(2 * np.pi * f * 3.93 * tn) * np.exp(-tn / .05) + .2 * hp(rng.standard_normal(n), 3000) * np.exp(-tn / .004)) * v
def ks(m, d=1.2, v=1., bright=.5):   # Karplus-Strong nylon string
    n = int(d * SR); f = mf(m); L = int(SR / f); buf = lp(rng.standard_normal(L), 2000 + 4000 * bright); out = np.zeros(n)
    for i in range(n): out[i] = buf[i % L]; buf[i % L] = .5 * (buf[i % L] + buf[(i + 1) % L]) * .996
    return out * v
def tuba(t, d, m, v=1.):
    n = int((d + .08) * SR); tn = np.arange(n) / SR; f = mf(m) * (1 - .06 * np.exp(-tn / .03))
    ph = np.cumsum(f) / SR; x = saw(ph) + .5 * np.sin(2 * np.pi * ph)
    return lp(x, 700) * adsr(n, .02, .1, .7, .06, hold=d) * v
def wobble_lead(notes, v=1.):   # jelly wobble lead: wide, fast vibrato
    return theremin(notes, glide=.04, vib=.7, rate=7.5, bright=.35, v=v)
def brass(d, ms, v=1.):
    n = int((d + .2) * SR); x = np.zeros(n)
    for m in ms:
        for dt in (-.1, .1): ph = np.cumsum(np.full(n, mf(m + dt))) / SR + rng.random(); x += saw(ph)
    e = adsr(n, .01, .15, .5, .15, hold=d); fe = 400 + 3200 * np.exp(-np.arange(n) / SR / .15)
    y = np.zeros(n)
    for i in range(0, n, 256): y[i:i + 256] = lp(x[max(0, i - 2048):i + 256], fe[i])[-len(x[i:i + 256]):]
    return y * e * v / len(ms)
def strings_trem(d, ms, v=1., rise=0):
    n = int(d * SR); x = np.zeros(n); tn = np.arange(n) / SR
    for m in ms:
        for dt in (-.12, 0, .12): ph = np.cumsum(mf(m + dt + rise * tn / d)) / SR + rng.random(); x += saw(ph)
    return lp(x, 2600) * (.55 + .45 * np.sin(2 * np.pi * 13 * tn)) * adsr(n, .08, .1, 1, .02, hold=d - .02) * v / len(ms)
# Drums
def kick(v=1.):
    n = int(.4 * SR); tn = np.arange(n) / SR; f = 45 + 95 * np.exp(-tn / .04)
    return (np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-tn / .18) + .3 * hp(rng.standard_normal(n), 2000) * np.exp(-tn / .003)) * v
def snare(v=1.):
    n = int(.3 * SR); tn = np.arange(n) / SR
    return (bp(rng.standard_normal(n), 1200, 7000) * np.exp(-tn / .07) * .8 + np.sin(2 * np.pi * 190 * tn) * np.exp(-tn / .04) * .6) * v
def hat(v=1., open_=False):
    n = int((.25 if open_ else .06) * SR); tn = np.arange(n) / SR
    return lp(hp(rng.standard_normal(n), 6500), 12000) * np.exp(-tn / (.08 if open_ else .012)) * v
def clap(v=1.):
    n = int(.25 * SR); tn = np.arange(n) / SR; e = sum(np.exp(-np.maximum(tn - k * .011, 0) / .006) * (tn >= k * .011) for k in range(3)) + .5 * np.exp(-tn / .08)
    return bp(rng.standard_normal(n), 900, 5000) * e * v
def crash(v=1., d=2.2):
    n = int(d * SR); tn = np.arange(n) / SR
    x = lp(hp(rng.standard_normal(n), 3500), 11000) * np.exp(-tn / .7) + .25 * sum(np.sin(2 * np.pi * f * tn) for f in (2523, 3811, 5123, 6579)) / 4 * np.exp(-tn / .4)
    return hp(x, 2500) * v
def tom(m=45, v=1.):
    n = int(.5 * SR); tn = np.arange(n) / SR; f = mf(m) * (1 + .5 * np.exp(-tn / .05))
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-tn / .2) * v
def brush(v=1., d=.18):
    n = int(d * SR); tn = np.arange(n) / SR
    return bp(rng.standard_normal(n), 2500, 9000) * np.sin(np.pi * tn / d) ** 1.5 * v
def ride(v=1.):
    n = int(.9 * SR); tn = np.arange(n) / SR
    x = bp(rng.standard_normal(n), 3000, 9000) * np.exp(-tn / .3) * .8 + .12 * sum(np.sin(2 * np.pi * f * tn + 3 * np.sin(2 * np.pi * f * 1.41 * tn)) for f in (3150, 4870)) / 2 * np.exp(-tn / .25) + lp(hp(rng.standard_normal(n), 5000), 10000) * np.exp(-tn / .02) * .6
    return hp(x, 2500) * v
def rim(v=1.):
    n = int(.08 * SR); tn = np.arange(n) / SR
    return (np.sin(2 * np.pi * 1700 * tn) * np.exp(-tn / .012) + bp(rng.standard_normal(n), 2000, 6000) * np.exp(-tn / .004)) * v
def shaker(v=1.):
    n = int(.09 * SR); tn = np.arange(n) / SR
    return lp(hp(rng.standard_normal(n), 4500), 10000) * np.sin(np.pi * tn / .09) ** 2 * v
def noise_riser(d, v=1.):
    n = int(d * SR); x = rng.standard_normal(n); y = np.zeros(n)
    for i in range(0, n, 512):
        f = 300 * (8000 / 300) ** (i / n); y[i:i + 512] = bp(x[max(0, i - 4096):i + 512], f * .7, min(f * 1.4, 20000))[-len(x[i:i + 512]):]
    return y * (np.arange(n) / n) ** 2 * v
def rev_swell(d, ms, v=1.):
    x = pad(d, ms, 1, 3000, .02)[:int(d * SR)]; e = (np.arange(len(x)) / len(x)) ** 3; return x * e * v


# ———————————————— the cues ————————————————
D, L, H, F, B = BUS['drums'], BUS['lead'], BUS['harm'], BUS['fx'], BUS['bass']
def kazoo(d, m0, m1, v=1.):
    n = int(d * SR); tn = np.arange(n) / SR; f = mf(m0) * (mf(m1) / mf(m0)) ** (tn / d) * (1 + .02 * np.sin(2 * np.pi * 6 * tn))
    ph = np.cumsum(f) / SR; x = saw(ph) + .4 * sq(ph, .3)
    x = bp(x, 400, 3500) + .6 * bp(x, 900, 1400) + .25 * bp(rng.standard_normal(n), 1000, 3000) * (.5 + .5 * np.sin(2 * np.pi * f * tn))
    return x * adsr(n, .02, .05, .9, .06) * v

# 1. main theme (porch): D minor, 100 BPM, theremin over bass, square arpeggio, drum machine; hard cut at the flash
c = CUE['theme']; b = 60 / c['bpm']; T0 = c['t0']; T1 = c['t1']
chords = [([M('D3'), M('F3'), M('A3')], M('D2')), ([M('Bb2'), M('D3'), M('F3')], M('Bb1')), ([M('G2'), M('Bb2'), M('D3')], M('G2')), ([M('A2'), M('C#3'), M('E3'), M('G3')], M('A1'))]
for bar in range(4):
    ch, root = chords[bar % 4] if bar < 2 else chords[2 + (bar - 2) % 2]
    for k in range(4):
        tb = T0 + (bar * 4 + k) * b
        if tb >= T1: break
        B.add(bass(0, b * .85, root + (12 if k == 2 else 0), 1, 700), tb, .55)
        D.add(kick(1), tb, .5 if k in (0, 2) else 0); D.add(snare(.8), tb, .32 if k in (1, 3) else 0)
        for h in range(2): D.add(hat(.7), tb + h * b / 2, .16)
        for s in range(4): H.add(pluck(0, b / 4 * .8, ch[(k * 4 + s) % len(ch)] + 24, 1, .25, 2600), tb + s * b / 4, .07, pan=.3 * (1 if s % 2 else -1))
mel = [(0, 1.5, 'D5'), (1.5, .5, 'F5'), (2, 1, 'E5'), (3, 1, 'C#5'), (4, 1, 'D5'), (5, 1, 'A4'), (6, 1.5, 'Bb4'), (7.5, .5, 'A4'), (8, 1, 'G4'), (9, 1, 'Bb4'), (10, .9, 'A4'), (10.9, 1.4, 'E5')]
t0, th = theremin([(T0 + s * b, d * b, M(n)) for s, d, n in mel]); L.add(th, t0, .42)
H.add(brass(.5, [M('D4'), M('F4'), M('A4')], 1), 0.6, .3); D.add(crash(.8), 0.6, .3)   # the title hit
for bus in BUS.values(): bus.cut(T1, T1 + 1.1)

# 2. panic: the portal tears open; tremolo strings rise under the dialogue, a riser into the jump
c = CUE['panic']
H.add(strings_trem(15.75 - 8.45, [M('D3'), M('A3'), M('D4')], 1, rise=5), 8.45, .55)
F.add(noise_riser(1.2, .7), 14.8, .5)

# 3. lava: surf guitar (Karplus-Strong, tremolo picked), 150 BPM, E minor
c = CUE['surf']; b = 60 / c['bpm']; T0 = c['t0']; T1 = c['t1']
riff = ['E4', 'E4', 'G4', 'A4', 'Bb4', 'A4', 'G4', 'E4', 'D4', 'E4', 'G4', 'E4', 'B3', 'D4', 'E4', 'E4']
nb = int((T1 - T0) / b)
for k in range(nb):
    tb = T0 + k * b
    D.add(kick(1), tb, .45 if k % 2 == 0 else 0); D.add(snare(.9), tb, .3 if k % 4 in (1, 3) else 0); D.add(hat(.8), tb, .14); D.add(hat(.6), tb + b / 2, .1)
    B.add(bass(0, b * .8, M('E2') + [0, 0, 3, 5][(k // 4) % 4], 1, 800), tb, .5)
    m = M(riff[k % 16])
    for s in range(4): H.add(ks(m, .18, 1, .7), tb + s * b / 4, .2 * (1 if s == 0 else .7), pan=-.2)
D.add(crash(.9), T0, .3)

# 4. ice: toy-piano lullaby (84 BPM), sweet in G major, then it turns minor and wobbly when the sweats start
c = CUE['lullaby']; b = 60 / c['bpm']; T0 = c['t0']; T1 = c['t1']
tune = ['B5', 'D6', 'G5', 'D6', 'B5', 'A5', 'G5', 'D5', 'E5', 'G5', 'B5', 'A5', 'G5', 'F#5', 'G5', 'D5']
k = 0
while T0 + k * b < T1 - .3:
    tb = T0 + k * b; sad = tb > 25.3
    m = M(tune[k % 16]) - (1 if sad and tune[k % 16][0] in 'B' else 0)
    H.add(xylo(m, 1), tb, .32 if not sad else .26); H.add(vibes(b, m - 12, 1), tb, .07)
    if k % 2 == 0: B.add(rhodes(b * 1.8, [M('G3'), M('C4'), M('D4'), M('G3')][(k // 4) % 4] - (1 if sad and (k // 4) % 4 == 0 else 0) - 12 + 12, 1), tb, .12)
    k += 1
H.add(strings_trem(1.0, [M('B4'), M('D5')], .6, rise=-2), 25.3, .25)
for bus in BUS.values(): bus.cut(T1, T1 + 7.0)   # beige world: dead silence

# 5. the mood swing: three kazoo stings, shorter each time
for (tk, d, m0, m1, g) in [(40.7, .6, 'C5', 'E5', .5), (41.8, .45, 'G3', 'F#3', .55), (43.1, .3, 'E5', 'G5', .45)]:
    L.add(kazoo(d, M(m0), M(m1)), tk, g)

# 6. home: warm Rhodes, a soft theremin reprise; strings creep in when the next flash starts
c = CUE['rhodes']; b = 60 / c['bpm']; T0 = c['t0']; T1 = c['t1']
prog = [[M('D3'), M('F#3'), M('A3'), M('C#4')], [M('B2'), M('D3'), M('F#3'), M('A3')], [M('G2'), M('B2'), M('D3'), M('F#3')], [M('A2'), M('C#3'), M('E3'), M('G3')]]
bar = 0
while T0 + bar * 4 * b < T1:
    tb = T0 + bar * 4 * b
    for m in prog[bar % 4]: H.add(rhodes(4 * b * .95, m, 1), tb, .09)
    B.add(bass(0, 4 * b * .9, prog[bar % 4][0] - 12, 1, 500), tb, .35)
    for k in range(4): D.add(brush(.6), tb + k * b, .08)
    bar += 1
t0, th = theremin([(51.5, 1.2, M('F#5')), (52.8, .8, M('E5')), (53.7, 1.6, M('D5'))], vib=.4, rate=5.2); L.add(th, t0, .2)
H.add(strings_trem(57.95 - 56.2, [M('A3'), M('E4')], 1, rise=4), 56.2, .3)
for bus in BUS.values(): bus.cut(57.95, 58.6)

# 7. finale: the bloom slides the theremin up, then the end card button
t0, gl = theremin([(57.95, .05, M('D4')), (58.0, .55, M('D6'))], glide=.25, vib=.5); L.add(gl * np.linspace(.4, 1, len(gl)), t0, .4)
hit = CUE['finale']['hit']; b = .6
H.add(pad(3.2, [M('D3'), M('A3'), M('D4'), M('F4'), M('A4')], 1, 2600, .01), hit, .5)
B.add(bass(0, 3.0, M('D2'), 1, 500), hit, .55); D.add(crash(.9), hit, .35); D.add(kick(1), hit, .5)
for k in range(10): H.add(pluck(0, .09, [M('D5'), M('F5'), M('A5'), M('D6')][k % 4], 1, .25, 2600), hit + .5 + k * .15, .1 * (1 - k / 10), pan=.4 * (1 if k % 2 else -1))
tb = hit + 2.4
t0, bt = theremin([(tb, .22, M('D5')), (tb + .25, .22, M('A4')), (tb + .5, .7, M('D5'))], glide=.03, vib=.3); L.add(bt, t0, .4)
D.add(tom(50, 1), tb + .5, .25)

# ———————————————— reverb + bus ————————————————
def ir(d=2.0, decay=.45, lpf=5000, pre=.015):
    n = int(d * SR); tn = np.arange(n) / SR
    x = np.stack([lp(rng.standard_normal(n), lpf) * np.exp(-tn / decay), lp(rng.standard_normal(n), lpf) * np.exp(-tn / decay)], 1)
    x[:int(pre * SR)] = 0; return x / np.sqrt((x ** 2).sum(0))
def spring_ir(d=1.2):
    n = int(d * SR); tn = np.arange(n) / SR; ch = np.sin(2 * np.pi * (1800 * tn - 700 * tn ** 2)) * np.exp(-tn / .05) * .3
    x = np.stack([rng.standard_normal(n), rng.standard_normal(n)], 1) * np.exp(-tn / .35)[:, None]; x[:, 0] += ch; x[:, 1] += np.roll(ch, 300)
    x = np.stack([bp(x[:, 0], 300, 4500), bp(x[:, 1], 300, 4500)], 1); x[:int(.02 * SR)] = 0; return x / np.sqrt((x ** 2).sum(0))
def conv(x, h): return np.stack([fftconvolve(x[:, c], h[:, c])[:N] for c in range(2)], 1)
room, spr = ir(), spring_ir()
send = {'drums': .08, 'bass': .0, 'lead': .28, 'harm': .22, 'fx': .2}
dry = sum(b_.b for b_ in BUS.values())
wet = conv(sum(BUS[k].b * send[k] for k in ['drums', 'harm', 'fx']), room) * .9 + conv(BUS['lead'].b * send['lead'], spr) * 1.1
out = dry + wet
# silences are silent: cut the reverb tails too (flash on the porch; the beige world; just before the bloom)
for c0, c1 in [(7.3, 8.45), (33.5, 40.68), (57.95 - .001, 57.96)]:
    a, b_ = int(c0 * SR), int(c1 * SR); f = int(.01 * SR)
    out[a - f:a] *= np.linspace(1, 0, f)[:, None]; out[a:b_] = 0
out[int(41.8 * SR) - 400:int(41.8 * SR)] *= np.linspace(1, 0, 400)[:, None]   # each sting cut clean
out = np.stack([hp(out[:, c], 35) for c in range(2)], 1)
pk = np.abs(out).max(); out = out / pk * .89
os.makedirs(os.path.join(HERE, 'stems'), exist_ok=True)
for k, b_ in BUS.items(): sf.write(os.path.join(HERE, 'stems', k + '.wav'), (b_.b / pk * .89).astype(np.float32), SR)
sf.write(os.path.join(HERE, 'score.wav'), out.astype(np.float32), SR)
X = np.abs(np.fft.rfft(out.mean(1))) ** 2; fr = np.fft.rfftfreq(N, 1 / SR); tot = X.sum()
for a, b_ in [(20, 120), (120, 500), (500, 2000), (2000, 8000), (8000, 20000)]: print(f'{a:>5}-{b_:<5} Hz  {10 * np.log10(X[(fr >= a) & (fr < b_)].sum() / tot):6.1f} dB')
print('score.wav', DUR, 's  peak', round(pk, 3))
