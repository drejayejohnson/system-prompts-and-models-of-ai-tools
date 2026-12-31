"""Every ffmpeg/ffprobe command line the processor runs, in one place.

Rules that hold for all of them:

- argv lists only, never a shell string.
- The input is always `file:<absolute path>`, so a filename can never be read
  as an option or as another protocol.
- `-protocol_whitelist file`: the tools may not open network or pipe inputs.
- `-format_whitelist`: only real media containers are demuxed. Playlist-style
  formats (HLS, concat, image sequences) that make ffmpeg open *other* files
  are refused before any of their contents are followed.
- `-nostdin`, and only stream 0:v:0 / 0:a:0 are ever mapped.
"""

from __future__ import annotations

from fractions import Fraction
from pathlib import Path

FFMPEG = "ffmpeg"
FFPROBE = "ffprobe"

# Demuxer names (any one alias is enough) for containers cameras, phones,
# recorders and NLEs produce.
ALLOWED_DEMUXERS = "mov,matroska,webm,avi,mxf,mpegts,mpeg,wav,mp3,aac,flac,ogg,asf"

WHISPER_SAMPLE_RATE = 16_000


def _input(path: Path) -> list[str]:
    absolute = Path(path).resolve()
    return ["-protocol_whitelist", "file", "-format_whitelist", ALLOWED_DEMUXERS, "-i", f"file:{absolute}"]


def _output(path: Path) -> str:
    return f"file:{Path(path).resolve()}"


def _ffmpeg_base(ffmpeg: str) -> list[str]:
    return [ffmpeg, "-nostdin", "-hide_banner", "-v", "error", "-y"]


def probe_command(path: Path, *, ffprobe: str = FFPROBE) -> list[str]:
    """Container and stream headers as JSON. Reads headers only: fast on any size."""
    entries = (
        "format=format_name,start_time,duration,size,bit_rate:format_tags=timecode"
        ":stream=index,codec_type,codec_name,codec_tag_string,profile,pix_fmt,width,height,"
        "r_frame_rate,avg_frame_rate,time_base,start_time,duration,nb_frames,field_order,"
        "sample_rate,channels,channel_layout,bits_per_raw_sample,color_transfer,color_primaries"
        ":stream_tags=timecode,language:stream_disposition=attached_pic,default"
        ":stream_side_data=rotation"
    )
    return [ffprobe, "-v", "error", "-hide_banner", "-of", "json", "-show_entries", entries, *_input(path)]


def packet_scan_command(path: Path, *, ffprobe: str = FFPROBE) -> list[str]:
    """One `pts,dts,flags` line per video packet. Demuxes the file, decodes nothing."""
    return [
        ffprobe, "-v", "error", "-hide_banner",
        "-select_streams", "v:0",
        "-show_entries", "packet=pts,dts,flags",
        "-of", "csv=p=0",
        *_input(path),
    ]


def normalize_cfr_command(
    src: Path,
    dst: Path,
    *,
    fps: Fraction,
    has_audio: bool,
    max_duration_seconds: float,
    timecode: str | None = None,
    crf: int = 18,
    preset: str = "medium",
    ffmpeg: str = FFMPEG,
) -> list[str]:
    """Re-encode variable-frame-rate video to constant `fps` (H.264/AAC in MP4).

    - `fps=...:round=near` duplicates or drops frames so every output frame sits
      on the exact `fps` grid; picture and sound stay in sync because the
      filter works from source timestamps.
    - Phone rotation metadata is applied to the pixels (ffmpeg autorotate), so
      the output has no rotation flag for an NLE to misread.
    - `-video_track_timescale` makes one frame an exact number of ticks.
    - Audio timestamps are honoured (`aresample=async`): gaps become silence
      and the first sample sits at the same zero as the first video frame.
    - `-t` stops a file that lied about its duration from encoding forever.
    """
    rate = f"{fps.numerator}/{fps.denominator}"
    argv = [
        *_ffmpeg_base(ffmpeg),
        *_input(src),
        "-map", "0:v:0",
        "-vf", f"fps=fps={rate}:round=near,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p",
        "-fps_mode", "cfr",
        "-r", rate,
        "-c:v", "libx264", "-preset", preset, "-crf", str(crf),
        "-video_track_timescale", str(fps.numerator),
    ]
    if has_audio:
        argv += [
            "-map", "0:a:0",
            "-af", "aresample=async=1000:first_pts=0",
            "-c:a", "aac", "-b:a", "192k",
        ]
    if timecode:
        argv += ["-timecode", timecode]
    argv += [
        "-map_metadata", "-1",
        "-map_chapters", "-1",
        "-movflags", "+faststart",
        "-t", f"{max_duration_seconds:.3f}",
        "-f", "mp4",
        _output(dst),
    ]
    return argv


def extract_audio_command(
    src: Path,
    dst: Path,
    *,
    trim_start_seconds: Fraction,
    max_duration_seconds: float,
    ffmpeg: str = FFMPEG,
) -> list[str]:
    """First audio stream as 16 kHz mono 16-bit WAV whose sample 0 is video frame 0.

    ffmpeg places timestamp zero at the container's start time. `first_pts=0`
    pads with silence (or trims) so the WAV starts exactly there and
    `async` keeps later samples on their timestamps. If the picture starts
    after the container start, `trim_start_seconds` removes that lead-in so
    transcript time 0.0 is the first video frame.
    """
    filters = [f"aresample={WHISPER_SAMPLE_RATE}:async=1000:first_pts=0"]
    if trim_start_seconds > 0:
        start_sample = round(trim_start_seconds * WHISPER_SAMPLE_RATE)
        filters += [f"atrim=start_sample={start_sample}", "asetpts=N/SR/TB"]
    return [
        *_ffmpeg_base(ffmpeg),
        *_input(src),
        "-map", "0:a:0",
        "-vn", "-sn", "-dn",
        "-af", ",".join(filters),
        "-ac", "1",
        "-c:a", "pcm_s16le",
        "-map_metadata", "-1",
        "-t", f"{max_duration_seconds:.3f}",
        "-f", "wav",
        _output(dst),
    ]


def silence_detect_command(
    wav: Path, *, noise_db: int = -35, min_silence_seconds: float = 0.35, ffmpeg: str = FFMPEG
) -> list[str]:
    """Report pauses on stderr; nothing is written. Used to pick chunk boundaries."""
    return [
        ffmpeg, "-nostdin", "-hide_banner", "-v", "info", "-nostats",
        *_input(wav),
        "-map", "0:a:0",
        "-af", f"silencedetect=noise={noise_db}dB:d={min_silence_seconds}",
        "-f", "null", "-",
    ]


def chunk_command(wav: Path, dst: Path, *, start_sample: int, end_sample: int, ffmpeg: str = FFMPEG) -> list[str]:
    """Samples [start_sample, end_sample) of the canonical WAV as FLAC.

    FLAC is lossless and has no encoder delay, so chunk-relative timestamps
    plus `start_sample` give exact positions in the original.
    """
    return [
        *_ffmpeg_base(ffmpeg),
        *_input(wav),
        "-map", "0:a:0",
        "-af", f"atrim=start_sample={start_sample}:end_sample={end_sample},asetpts=N/SR/TB",
        "-c:a", "flac", "-compression_level", "8",
        "-map_metadata", "-1",
        "-f", "flac",
        _output(dst),
    ]
