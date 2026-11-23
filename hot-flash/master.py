"""Master out/mix.wav to −14 LUFS integrated (ITU-R BS.1770-4: K-weighting, 400 ms blocks, −70 LUFS absolute
and −10 LU relative gates), true peak ≤ −1 dBTP (4× oversampled look-ahead limiter) → out/master.wav.
Used instead of core/render/mux.sh's loudnorm pass where only ffmpeg 6 is available.
Usage: python master.py"""
import os, numpy as np, soundfile as sf
from scipy.signal import lfilter, resample_poly
from scipy.ndimage import maximum_filter1d, uniform_filter1d
HERE = os.path.dirname(os.path.abspath(__file__))
x, sr = sf.read(os.path.join(HERE, 'out', 'mix.wav'))
TARGET, CEIL = -14.0, 10 ** (-1.2 / 20)

def kweight(y):
    # BS.1770 pre-filter (high shelf) + RLB high-pass, coefficients for 48 kHz
    b1, a1 = [1.53512485958697, -2.69169618940638, 1.19839281085285], [1.0, -1.69065929318241, 0.73248077421585]
    b2, a2 = [1.0, -2.0, 1.0], [1.0, -1.99004745483398, 0.99007225036621]
    return lfilter(b2, a2, lfilter(b1, a1, y, axis=0), axis=0)
def lufs(y):
    k = kweight(y); blk, hop = int(.4 * sr), int(.1 * sr)
    ms = np.array([(k[i:i + blk] ** 2).mean(0).sum() for i in range(0, len(k) - blk, hop)])
    L = -0.691 + 10 * np.log10(ms + 1e-12)
    g = ms[L > -70]; rel = -0.691 + 10 * np.log10(g.mean()) - 10
    g2 = ms[(L > -70) & (L > rel)]
    return -0.691 + 10 * np.log10(g2.mean())
def true_peak(y): return np.abs(resample_poly(y, 4, 1, axis=0)).max()

assert sr == 48000
for it in range(3):
    gain = 10 ** ((TARGET - lufs(x)) / 20); x = x * gain
    # look-ahead limiter on the 4×-oversampled envelope
    over = np.abs(resample_poly(x, 4, 1, axis=0)).max(1)
    env = maximum_filter1d(over.reshape(-1, 4).max(1) if len(over) % 4 == 0 else over[:len(x) * 4].reshape(-1, 4).max(1), int(.005 * sr))
    g = np.minimum(1, CEIL / np.maximum(env, 1e-9))
    g = np.minimum(g, uniform_filter1d(g, int(.01 * sr)))   # smooth, never above the instant gain
    g = uniform_filter1d(g, int(.003 * sr)); x = x * np.minimum(g, 1)[:, None]
    L, tp = lufs(x), 20 * np.log10(true_peak(x))
    print(f'pass {it + 1}: {L:.2f} LUFS  true peak {tp:.2f} dBTP')
    if abs(L - TARGET) < .3 and tp <= -1.0: break
sf.write(os.path.join(HERE, 'out', 'master.wav'), x.astype(np.float32), sr, subtype='FLOAT')
