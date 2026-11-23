#!/bin/sh
# Rebuild "Hot Flash" from scratch: sh build.sh   (needs the Lemo-Opuscar library; set LIB if it lives elsewhere)
set -e
LIB=${LIB:-/root/lemo-opuscar}
HERE=$(cd "$(dirname "$0")" && pwd)
export LIB
[ -f "$LIB/core/render/video.mjs" ] || { echo "set LIB to the Lemo-Opuscar library folder"; exit 1; }
PY="$LIB/.venv/bin/python"
cd "$LIB"
python3 -c "import json;L=json.load(open('$HERE/lines.json'));json.dump([{'id':l['id'],'text':l.get('tts',l['text']),'voice':l['voice'],'speed':l['speed']} for l in L],open('$HERE/tts_lines.json','w'),indent=0)"
$PY core/tts/tts.py "$HERE/tts_lines.json" "$HERE/out/raw"         # 1. Kokoro voices (raw)
$PY "$HERE/asr.py" "$HERE/lines.json" "$HERE/out/raw" || true      # 2. word timings for the interrupted line
$PY "$HERE/voice.py"                                               # 3. per-character processing + lip-sync envelopes
$PY "$HERE/asr.py" "$HERE/lines.json" "$HERE/voices"               # 4. speech check (must pass)
node core/render/events.mjs "$HERE"                                # 5. timeline → events.json
$PY "$HERE/music/score.py"                                         # 6. synthesized score
$PY "$HERE/mix.py"                                                 # 7. foley + dialogue + ducked score + ambience
$PY "$HERE/subs.py"                                                # 8. subtitles_en.srt
node core/render/video.mjs "$HERE" --fps 24 --workers 4 --out "$HERE/out/video.mp4"   # 9. picture
# 10. mux + −14 LUFS: the library's mux.sh needs ffmpeg 7+; with ffmpeg 6, master in Python (BS.1770) and mux with ffmpeg
if ! sh core/render/mux.sh "$HERE/out/video.mp4" "$HERE/out/mix.wav" "$HERE/hot-flash.mp4" 24 0; then
  $PY "$HERE/master.py"
  ffmpeg -v error -y -i "$HERE/out/video.mp4" -i "$HERE/out/master.wav" -map 0:v -map 1:a -c:v copy -c:a aac -b:a 256k -ar 48000 -shortest -movflags +faststart "$HERE/hot-flash.mp4"
fi
node core/render/still.mjs "$HERE" 26.0 --out "$HERE/out" && cp "$HERE/out/t_26.0.jpg" "$HERE/poster.jpg"
