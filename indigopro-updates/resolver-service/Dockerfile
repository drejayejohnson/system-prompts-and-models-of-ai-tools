# Node 22 is the base because both the PO-token provider (>= 22) and
# yt-dlp's YouTube support need a JavaScript runtime; Python goes on top.
FROM node:22-slim

# Must match the bgutil-ytdlp-pot-provider version in requirements.txt.
ARG BGUTIL_VERSION=2.0.2

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       python3 python3-venv ffmpeg git ca-certificates tini wget \
    && rm -rf /var/lib/apt/lists/*

# YouTube refuses downloads from datacenter IPs without a PO token; this
# companion server generates them and yt-dlp's plugin finds it on :4416.
RUN git clone --depth 1 --single-branch --branch "${BGUTIL_VERSION}" \
      https://github.com/Brainicism/bgutil-ytdlp-pot-provider.git /opt/bgutil \
    && cd /opt/bgutil/server \
    && npm ci \
    && npx tsc \
    && test -f build/main.js \
    && rm -rf /opt/bgutil/.git /root/.npm

RUN python3 -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH" \
    PYTHONUNBUFFERED=1
COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt

WORKDIR /app
COPY main.py start.sh ./
RUN chmod +x start.sh \
    && useradd --create-home --uid 10001 resolver \
    && chown -R resolver /opt/venv /opt/bgutil
USER resolver

EXPOSE 8000
ENTRYPOINT ["tini", "--"]
CMD ["./start.sh"]
