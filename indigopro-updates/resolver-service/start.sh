#!/bin/sh
# Starts the PO-token provider, then the API. The API still serves TikTok
# and Instagram if the provider fails, so a provider problem is logged
# rather than fatal.

if [ "${YTDLP_AUTO_UPDATE:-1}" = "1" ]; then
  timeout 60 pip install --quiet --no-cache-dir --upgrade "yt-dlp[default]" \
    || echo "start: yt-dlp update skipped (using the version in the image)"
fi
echo "start: yt-dlp $(yt-dlp --version 2>/dev/null || echo missing), node $(node --version 2>/dev/null || echo missing)"

(cd /opt/bgutil/server && node build/main.js 2>&1 | sed -u 's/^/[pot-provider] /') &

tries=0
until wget -q -O /dev/null http://127.0.0.1:4416/ping 2>/dev/null; do
  tries=$((tries + 1))
  if [ "$tries" -ge 20 ]; then
    echo "start: PO-token provider did not come up; YouTube downloads may be refused"
    break
  fi
  sleep 1
done

exec uvicorn main:app --host 0.0.0.0 --port "${PORT:-8000}"
