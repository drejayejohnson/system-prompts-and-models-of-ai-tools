"""Whisper check with 0.6 s padding (short lines are misheard without it). Writes <dir>/words.json.
Usage: python asr.py lines.json voices_dir"""
import sys, json, re, os, numpy as np, soundfile as sf, soxr
from faster_whisper import WhisperModel
m = WhisperModel(os.environ.get('WHISPER_MODEL', 'base.en'), device='cpu', compute_type='int8')
num = {'3': 'three', '1': 'one'}
def norm(s):
    s = s.lower().replace("'", '').replace('-', ' ').replace('—', ' ')
    return [num.get(w, w) for w in re.sub(r'[^a-z0-9 ]', ' ', s).split()]
bad, words = 0, {}
for L in json.load(open(sys.argv[1])):
    y, sr = sf.read(os.path.join(sys.argv[2], L['id'] + '.wav'))
    if y.ndim > 1: y = y.mean(1)
    y = soxr.resample(y, sr, 16000); pad = np.zeros(int(.6 * 16000))
    segs, _ = m.transcribe(np.concatenate([pad, y, pad]).astype(np.float32), beam_size=5, language='en', word_timestamps=True)
    segs = list(segs); got = ' '.join(s.text.strip() for s in segs)
    words[L['id']] = [(w.word.strip(), round(w.start - .6, 3), round(w.end - .6, 3)) for s in segs for w in s.words]
    want = L.get('asr', L.get('tts', L['text'])); ok = norm(got) == norm(want); bad += not ok
    print(('OK  ' if ok else 'DIFF'), L['id'], '|', want, '→', got)
json.dump(words, open(os.path.join(sys.argv[2], 'words.json'), 'w'), indent=0)
print('mismatches:', bad); sys.exit(1 if bad else 0)
