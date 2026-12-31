# Sidekick AE processor

Python side of the media pipeline. So far it holds the **FFmpeg layer**: the
functions that inspect, conform and extract audio from uploaded footage, with
the safety rules for running ffmpeg on files we did not make. The job runner
that calls them (claim a job from Postgres, download from S3, call Whisper,
send the webhook) is not built yet.

Needs `ffmpeg` and `ffprobe` 6.1 or newer on `PATH`, built with libx264.

## Try it on your own footage

```bash
cd apps/processor
python -m sidekick_processor.cli probe     interview.mov
python -m sidekick_processor.cli normalize phone_clip.mp4 phone_clip_cfr.mp4
python -m sidekick_processor.cli audio     interview.mov work/
```

Each prints JSON. Exit status is 0 for success, 2 for unsupported media and 3
for media that would be quarantined.

## What each step does

| Job | Function | Result |
| --- | --- | --- |
| `INGEST` | `probe.probe_media` | Frame rate as a rational, real frame count, constant vs variable rate, displayed size, codec, audio format, start timecode |
| `NORMALIZE_CFR` | `normalize.normalize_to_cfr` | H.264/AAC MP4 at an exact constant rate, re-probed and rejected unless it really is constant |
| `TRANSCRIBE` (media half) | `audio.prepare_transcription_audio` | 16 kHz mono WAV whose sample 0 is video frame 0, split into FLAC chunks for upload |

Every command line lives in `commands.py`.

### Ingest

1. `ffprobe` reads headers only, bounded by `probeTimeoutSeconds`. File size,
   stream count, picture size and declared duration are checked here.
2. `ffprobe` lists every video packet's timestamp without decoding. The frame
   count is the number of packets, and the clip is constant-rate only if every
   frame sits on the grid `first + i/fps` within one time-base tick. Header
   frame rates are not trusted on their own.

A variable-rate clip gets a standard target rate (the capture rate if frames
were merely dropped, otherwise the standard rate nearest its average).

### Normalize

```
ffmpeg -nostdin -hide_banner -v error -y
  -protocol_whitelist file -format_whitelist <containers> -i file:<src>
  -map 0:v:0
  -vf fps=fps=<N/D>:round=near,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p
  -fps_mode cfr -r <N/D>
  -c:v libx264 -preset medium -crf 18 -video_track_timescale <N>
  -map 0:a:0 -af aresample=async=1000:first_pts=0 -c:a aac -b:a 192k
  [-timecode <source timecode>]
  -map_metadata -1 -map_chapters -1 -movflags +faststart
  -t <maxDurationSeconds> -f mp4 file:<dst>
```

Rotation flags from phones are applied to the pixels. The returned probe of the
copy is what the clip's frame fields must be set to: edits and exports for that
clip are counted against the copy.

Known limit: the copy is 8-bit 4:2:0. HDR or 10-bit variable-rate sources lose
that; constant-rate sources are never re-encoded.

### Audio for transcription

```
ffmpeg ... -i file:<src> -map 0:a:0 -vn -sn -dn
  -af aresample=16000:async=1000:first_pts=0[,atrim=start_sample=<n>,asetpts=N/SR/TB]
  -ac 1 -c:a pcm_s16le -map_metadata -1 -t <maxDurationSeconds> -f wav file:<dst>
```

Silence is inserted or audio trimmed so the first sample lines up with the
first video frame, whichever stream starts later in the container. Transcript
positions are sample indices into this track and become frames with
`timebase.sample_range_to_frames` (integer arithmetic, no drift).

Chunks are at most 10 minutes (19.2 MB of PCM, under the 25 MB upload limit
even before FLAC compression). Cuts are moved up to 45 s earlier to land in a
pause found by `silencedetect`. Chunks are contiguous, and FLAC has no encoder
delay, so `chunk.start_sample + position in chunk` is exact.

## Safety rules for untrusted media

- No shell; arguments are lists and inputs are always `file:<absolute path>`.
- `-protocol_whitelist file`: no network or pipe inputs.
- `-format_whitelist`: only real media containers. HLS playlists, concat
  scripts and image sequences, which make ffmpeg open other files, are refused
  and the clip is quarantined.
- Each run has a deadline. On timeout the whole process group is killed, the
  partial output is deleted and the clip is quarantined.
- Tools run with an empty working directory and an environment containing only
  `PATH`, so API keys and database URLs are not visible to them.
- Embedded cover art is not treated as video.

`UnsafeMedia` means quarantine (`{"quarantined": true, "reason": ...}` in the
job's `outputJson`). `UnsupportedMedia` is an ordinary failed job.

## Tests

```bash
pip install -r requirements-dev.txt
python -m pytest
```

The tests build small real clips with ffmpeg (constant and variable rate,
rotated, offset audio, hostile playlists) and run the real tools on them.
