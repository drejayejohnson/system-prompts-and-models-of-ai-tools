"""Voice post-processing: out/raw/<id>.wav (Kokoro, 24 kHz) → voices/<id>.wav (48 kHz, processed per character)
+ voices/dur.json + voices/lips.json (mouth openness o and brightness b per 1/24 s).
- "cut": the line is interrupted after this word (read from out/raw/words.json), 40 ms fade
- NEECY: light saturation + 180 Hz bump (low, gravelly deadpan); LORETTA: presence boost (bright, nervous)
Usage: python voice.py"""
import json, os, numpy as np, soundfile as sf, soxr
from scipy.signal import lfilter
HERE = os.path.dirname(os.path.abspath(__file__)); SR = 48000
L = json.load(open(os.path.join(HERE, 'lines.json')))
RAWW = json.load(open(os.path.join(HERE, 'out/raw/words.json')))
os.makedirs(os.path.join(HERE, 'voices'), exist_ok=True)

def peq(x, f, gain_db, q=1.0):
    A = 10 ** (gain_db / 40); w = 2 * np.pi * f / SR; al = np.sin(w) / (2 * q)
    b = [1 + al * A, -2 * np.cos(w), 1 - al * A]; a = [1 + al / A, -2 * np.cos(w), 1 - al / A]
    return lfilter(np.array(b) / a[0], np.array(a) / a[0], x)

dur, lips = {}, {}
for l in L:
    y, sr = sf.read(os.path.join(HERE, 'out/raw', l['id'] + '.wav'))
    if y.ndim > 1: y = y.mean(1)
    if 'cut' in l:   # interrupted line: keep up to the end of the word "out", then fade
        w = [w for w in RAWW[l['id']] if w[0].lower().strip(',.?!') == 'out']
        end = (w[0][2] + .04) if w else l['cut']
        y = y[:int(end * sr)]; f = int(.04 * sr); y[-f:] *= np.linspace(1, 0, f)
    y = soxr.resample(y, sr, SR)
    y = y / (np.abs(y).max() + 1e-9) * .9
    if l['who'] == 'NEECY':
        sat = np.tanh(y * 2.4) / np.tanh(2.4); y = .72 * y + .28 * sat
        y = peq(y, 180, 3.0, .8); y = peq(y, 3000, -1.5, 1.0)
    else:
        y = peq(y, 3200, 2.5, .9)
    y = y / (np.abs(y).max() + 1e-9) * .9
    sf.write(os.path.join(HERE, 'voices', l['id'] + '.wav'), y.astype(np.float32), SR)
    dur[l['id']] = round(len(y) / SR, 3)
    # lip sync: 50 ms RMS (normalised to the line's 95th percentile) + spectral centroid, at 24 Hz
    hop, win = SR // 24, int(.05 * SR); o, b = [], []
    pad = np.pad(y, (win // 2, win))
    for i in range(0, len(y), hop):
        seg = pad[i:i + win] * np.hanning(win)
        sp = np.abs(np.fft.rfft(seg, 4096)); fr = np.fft.rfftfreq(4096, 1 / SR)
        o.append(np.sqrt((seg ** 2).mean())); b.append((sp * fr).sum() / (sp.sum() + 1e-9))
    o = np.array(o); p = np.percentile(o, 95) + 1e-9
    lips[l['id']] = {'o': [round(float(np.clip((v / p - .1) / .8, 0, 1)), 2) for v in o],
                     'b': [round(float(np.clip((c - 1200) / 2600, 0, 1)), 2) for c in b]}
    print(l['id'], dur[l['id']])
json.dump(dur, open(os.path.join(HERE, 'voices/dur.json'), 'w'), indent=0)
json.dump(lips, open(os.path.join(HERE, 'voices/lips.json'), 'w'))
