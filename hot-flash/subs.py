"""events.json → subtitles_en.srt (the captions are also burned into the picture)."""
import json, os, subprocess, sys
HERE = os.path.dirname(os.path.abspath(__file__))
E = json.load(open(os.path.join(HERE, 'events.json')))
cues = [{'t0': e['t'], 't1': e['t1'], 'text': e['text']} for e in E['ev'] if e['type'] == 'sub']
json.dump(cues, open(os.path.join(HERE, 'out', 'cues.json'), 'w'), indent=0)
subprocess.run([sys.executable, os.path.join(os.environ['LIB'], 'core/render/srt.py'), os.path.join(HERE, 'out', 'cues.json'), os.path.join(HERE, 'subtitles_en.srt')], check=True)
