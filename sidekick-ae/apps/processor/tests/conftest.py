"""Fixtures: small real media files made with ffmpeg, once per test session."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from sidekick_processor.limits import SafetyLimits  # noqa: E402

FF = ["ffmpeg", "-nostdin", "-hide_banner", "-v", "error", "-y"]
X264 = ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"]
# Silence for one second, then a tone: the tone's onset marks video time 1.0 s.
TONE_AT_1S = "aevalsrc='if(gte(t,1),0.5*sin(2*PI*1000*t),0)':s=48000"


def ff(*args: str) -> None:
    subprocess.run([*FF, *args], check=True)


@pytest.fixture(scope="session")
def media(tmp_path_factory) -> Path:
    d = tmp_path_factory.mktemp("media")
    video = ["-f", "lavfi", "-i", "testsrc2=s=320x240:r=30000/1001"]
    sine = ["-f", "lavfi", "-i", "sine=f=440:r=48000"]

    # Constant 29.97 fps, stereo audio, embedded timecode.
    ff(*video, *sine, "-t", "3", *X264, "-c:a", "aac", "-ac", "2", "-timecode", "01:00:00:00", str(d / "cfr.mp4"))
    # Same streams in Matroska: millisecond timestamps (33/34 ms alternation).
    ff("-i", str(d / "cfr.mp4"), "-c", "copy", str(d / "cfr.mkv"))
    # 25 fps, no audio.
    ff("-f", "lavfi", "-i", "testsrc2=s=320x240:r=25", "-t", "2", *X264, str(d / "silent25.mp4"))
    # Variable frame rate: 30 fps capture with frames dropped irregularly.
    ff(
        "-f", "lavfi", "-i", "testsrc2=s=320x240:r=30", "-f", "lavfi", "-i", "sine=f=440:r=44100", "-t", "4",
        "-vf", r"select='not(eq(mod(n\,5)\,1)+eq(mod(n\,7)\,3))'", "-fps_mode", "passthrough",
        *X264, "-c:a", "aac", str(d / "vfr.mp4"),
    )
    # Portrait phone clip: landscape pixels plus a 90 degree rotation flag.
    ff("-display_rotation", "90", "-i", str(d / "cfr.mp4"), "-c", "copy", str(d / "rotated.mp4"))
    ff("-display_rotation", "90", "-i", str(d / "vfr.mp4"), "-c", "copy", str(d / "rotated_vfr.mp4"))

    # Sync fixtures: 30 fps video, tone starting exactly at video time 1.0 s.
    ff("-f", "lavfi", "-i", "testsrc2=s=320x240:r=30", "-f", "lavfi", "-i", TONE_AT_1S, "-t", "3",
       *X264, "-c:a", "pcm_s16le", str(d / "sync.mkv"))
    # Audio stream starts 0.5 s late: the tone is now at video time 1.5 s.
    ff("-i", str(d / "sync.mkv"), "-itsoffset", "0.5", "-i", str(d / "sync.mkv"),
       "-map", "0:v", "-map", "1:a", "-c", "copy", str(d / "audio_late.mkv"))
    # Video stream starts 0.5 s late: the tone is now at video time 0.5 s.
    ff("-itsoffset", "0.5", "-i", str(d / "sync.mkv"), "-i", str(d / "sync.mkv"),
       "-map", "0:v", "-map", "1:a", "-c", "copy", str(d / "video_late.mkv"))

    # Things that are not editable video.
    ff("-f", "lavfi", "-i", "sine=f=440:r=44100", "-t", "2", str(d / "audio_only.wav"))
    ff("-f", "lavfi", "-i", "sine=f=440:r=44100", "-f", "lavfi", "-i", "color=red:s=64x64", "-t", "2",
       "-map", "0", "-map", "1", "-frames:v", "1", "-c:a", "libmp3lame", "-c:v", "mjpeg",
       "-disposition:v", "attached_pic", str(d / "cover_art.mp3"))
    (d / "garbage.mp4").write_bytes(bytes(range(256)) * 200)
    (d / "empty.mp4").write_bytes(b"")

    # Files that try to make ffmpeg open a *different* local file.
    secret = d / "cfr.mp4"
    (d / "playlist.m3u8").write_text(f"#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\n{secret}\n#EXT-X-ENDLIST\n")
    (d / "concat.mp4").write_text(f"ffconcat version 1.0\nfile '{secret}'\n")
    return d


@pytest.fixture()
def limits() -> SafetyLimits:
    return SafetyLimits()
