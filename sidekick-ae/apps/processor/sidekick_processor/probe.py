"""INGEST: inspect an uploaded file with ffprobe and decide what it is.

Two passes:

1. Header probe (bounded by `probeTimeoutSeconds`): container, streams, sizes.
   Every safety limit that can be checked from headers is checked here, before
   anything walks the whole file.
2. Packet scan: every video packet's timestamp, without decoding. This gives
   the real frame count and tells constant from variable frame rate; header
   fields alone are wrong often enough (phones, screen recorders) to break
   frame-accurate export.
"""

from __future__ import annotations

import json
import tempfile
from dataclasses import asdict, dataclass
from fractions import Fraction
from pathlib import Path
from typing import Callable

from . import commands
from .limits import SafetyLimits, UnsafeMedia, UnsupportedMedia
from .runner import ToolFailed, ToolTimeout, run_tool
from .timebase import STANDARD_RATES, parse_rational, snap_to_standard_rate, timecode_to_frames

MAX_FPS = 240
# The scan reads the whole file from local disk. It gets more time than the
# header probe but stays well inside the INGEST job's 10-minute budget.
SCAN_TIMEOUT_MULTIPLIER = 5


@dataclass(frozen=True)
class ProbeResult:
    is_vfr: bool
    fps_num: int
    fps_den: int
    duration_frames: int
    duration_seconds: float
    width: int
    height: int
    codec: str
    audio_sample_rate: int | None
    audio_channels: int | None
    timecode_start_frame: int
    # Not part of the job output; kept in Clip.probeJson and used by later steps.
    container: str
    rotation: int
    timecode: str | None
    video_start_seconds: Fraction
    container_start_seconds: Fraction
    raw: dict

    @property
    def fps(self) -> Fraction:
        return Fraction(self.fps_num, self.fps_den)

    @property
    def has_audio(self) -> bool:
        return self.audio_sample_rate is not None

    @property
    def audio_trim_start_seconds(self) -> Fraction:
        """Audio before the first video frame, to drop so sample 0 == frame 0."""
        return max(Fraction(0), self.video_start_seconds - self.container_start_seconds)

    def to_job_output(self) -> dict:
        """`ingestOutputSchema` in apps/web/src/lib/contracts.ts."""
        return {
            "isVfr": self.is_vfr,
            "fpsNum": self.fps_num,
            "fpsDen": self.fps_den,
            "durationFrames": self.duration_frames,
            "durationSeconds": round(self.duration_seconds, 6),
            "width": self.width,
            "height": self.height,
            "codec": self.codec,
            "audioSampleRate": self.audio_sample_rate,
            "audioChannels": self.audio_channels,
            "timecodeStartFrame": self.timecode_start_frame,
        }

    def to_probe_json(self) -> dict:
        """Value for Clip.probeJson: the derived facts plus ffprobe's own output."""
        data = asdict(self)
        data["video_start_seconds"] = str(self.video_start_seconds)
        data["container_start_seconds"] = str(self.container_start_seconds)
        return data


def probe_media(
    path: Path,
    limits: SafetyLimits,
    *,
    ffprobe: str = commands.FFPROBE,
    on_tick: Callable[[], None] | None = None,
) -> ProbeResult:
    """Probe `path`, enforce `limits`, and return frame-accurate facts.

    Raises UnsafeMedia (quarantine) or UnsupportedMedia (ordinary failure).
    """
    path = Path(path)
    size = path.stat().st_size
    if size > limits.max_file_size_bytes:
        raise UnsafeMedia(f"file is {size} bytes; the limit is {limits.max_file_size_bytes}")
    if size == 0:
        raise UnsupportedMedia("file is empty")

    raw = _run_header_probe(path, limits, ffprobe)
    streams = raw.get("streams") or []
    fmt = raw.get("format") or {}

    if len(streams) > limits.max_stream_count:
        raise UnsafeMedia(f"file has {len(streams)} streams; the limit is {limits.max_stream_count}")

    video = next(
        (s for s in streams if s.get("codec_type") == "video" and not (s.get("disposition") or {}).get("attached_pic")),
        None,
    )
    if video is None:
        raise UnsupportedMedia("file has no video stream")
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)

    coded_width, coded_height = int(video.get("width") or 0), int(video.get("height") or 0)
    if coded_width <= 0 or coded_height <= 0:
        raise UnsupportedMedia("video stream has no picture size")
    if coded_width * coded_height > limits.max_pixel_count:
        raise UnsafeMedia(f"picture is {coded_width}x{coded_height}; the limit is {limits.max_pixel_count} pixels")

    declared_duration = max(_seconds(fmt.get("duration")), _seconds(video.get("duration")))
    if declared_duration > limits.max_duration_seconds:
        raise UnsafeMedia(f"duration is {declared_duration:.0f}s; the limit is {limits.max_duration_seconds:.0f}s")

    time_base = parse_rational(video.get("time_base"))
    if time_base is None:
        raise UnsupportedMedia("video stream has no time base")

    pts = _scan_video_packets(path, limits, ffprobe, on_tick)
    if not pts:
        raise UnsupportedMedia("video stream has no frames")

    header_rates = [r for r in (parse_rational(video.get("r_frame_rate")), parse_rational(video.get("avg_frame_rate"))) if r]
    is_vfr, fps = classify_frame_rate(pts, time_base, header_rates)
    if fps > MAX_FPS:
        raise UnsafeMedia(f"frame rate is {float(fps):.1f} fps; the limit is {MAX_FPS}")

    if is_vfr:
        # Frame count on the target grid. Replaced by the real count once the
        # CFR copy exists; nothing is cut against a VFR original.
        span = (pts[-1] - pts[0]) * time_base + 1 / fps
        duration_frames = max(1, round(span * fps))
    else:
        duration_frames = len(pts)
    duration_seconds = Fraction(duration_frames) / fps
    if duration_seconds > limits.max_duration_seconds:
        raise UnsafeMedia(f"duration is {float(duration_seconds):.0f}s; the limit is {limits.max_duration_seconds:.0f}s")

    rotation = _rotation(video)
    width, height = (coded_height, coded_width) if rotation in (90, 270) else (coded_width, coded_height)
    timecode = _find_timecode(video, streams, fmt)
    video_start = pts[0] * time_base
    container_start = Fraction(str(fmt["start_time"])) if _is_number(fmt.get("start_time")) else video_start

    return ProbeResult(
        is_vfr=is_vfr,
        fps_num=fps.numerator,
        fps_den=fps.denominator,
        duration_frames=duration_frames,
        duration_seconds=float(duration_seconds),
        width=width,
        height=height,
        codec=str(video.get("codec_name") or "unknown"),
        audio_sample_rate=int(audio["sample_rate"]) if audio and _is_number(audio.get("sample_rate")) else None,
        audio_channels=int(audio["channels"]) if audio and audio.get("channels") else None,
        timecode_start_frame=(timecode_to_frames(timecode, fps) or 0) if timecode else 0,
        container=str(fmt.get("format_name") or ""),
        rotation=rotation,
        timecode=timecode,
        video_start_seconds=video_start,
        container_start_seconds=min(container_start, video_start),
        raw=raw,
    )


def classify_frame_rate(pts: list[int], time_base: Fraction, header_rates: list[Fraction]) -> tuple[bool, Fraction]:
    """(is_vfr, fps) from sorted presentation timestamps.

    A stream is constant-rate when every frame sits on the grid
    `first + i/fps`, allowing one time-base tick of rounding (Matroska stores
    milliseconds, so 29.97 fps alternates 33/34 ms and is still constant).
    A stream that fits no grid (dropped frames, phone or screen-recorder
    timing) is variable and gets a target rate to be conformed to.
    """
    if len(pts) == 1:
        return False, (header_rates[0] if header_rates else Fraction(30))

    measured = Fraction(len(pts) - 1) / ((pts[-1] - pts[0]) * time_base) if pts[-1] > pts[0] else None
    candidates = list(header_rates)
    if measured:
        candidates.append(snap_to_standard_rate(measured))
    seen: set[Fraction] = set()
    for fps in candidates:
        if fps in seen:
            continue
        seen.add(fps)
        if _fits_grid(pts, time_base, fps):
            return False, fps

    if measured is None:
        raise UnsupportedMedia("video timestamps do not advance")
    return True, vfr_target_rate(measured, header_rates[0] if header_rates else None)


def vfr_target_rate(measured: Fraction, base_rate: Fraction | None) -> Fraction:
    """Standard rate a variable-rate stream is conformed to.

    ffprobe's base rate (`r_frame_rate`) is the grid the frames were captured
    on when frames were merely dropped (30 fps capture averaging 27). Use it
    when it is a standard rate no more than double the measured average;
    otherwise (phones often report 90000 or 120 there) take the standard rate
    nearest the average.
    """
    if base_rate in STANDARD_RATES and measured <= base_rate <= 2 * measured:
        return base_rate
    return min(STANDARD_RATES, key=lambda r: abs(r - measured))


def _fits_grid(pts: list[int], time_base: Fraction, fps: Fraction) -> bool:
    # |(pts[i]-pts[0])*tb - i/fps| <= tb, cross-multiplied so it is all integers.
    tbn, tbd = time_base.numerator, time_base.denominator
    fn, fd = fps.numerator, fps.denominator
    tolerance = tbn * fn
    if 2 * tbn * fn > tbd * fd:  # tick longer than half a frame: cannot tell frames apart
        tolerance = (tbd * fd) // 2
    first = pts[0]
    step = fd * tbd
    scale = tbn * fn
    for i, value in enumerate(pts):
        if abs((value - first) * scale - i * step) > tolerance:
            return False
    return True


def _run_header_probe(path: Path, limits: SafetyLimits, ffprobe: str) -> dict:
    try:
        result = run_tool(commands.probe_command(path, ffprobe=ffprobe), timeout=limits.probe_timeout_seconds)
    except ToolTimeout as err:
        raise UnsafeMedia(f"probe timed out after {limits.probe_timeout_seconds}s") from err
    except ToolFailed as err:
        if "not on whitelist" in err.stderr_tail:
            raise UnsafeMedia("container format is not an allowed media container") from err
        raise UnsupportedMedia("file is not readable as video") from err
    try:
        return json.loads(result.stdout)
    except json.JSONDecodeError as err:
        raise UnsupportedMedia("file is not readable as video") from err


def _scan_video_packets(
    path: Path, limits: SafetyLimits, ffprobe: str, on_tick: Callable[[], None] | None
) -> list[int]:
    """Sorted presentation timestamps of every displayed video packet."""
    timeout = limits.probe_timeout_seconds * SCAN_TIMEOUT_MULTIPLIER
    max_packets = int(limits.max_duration_seconds * MAX_FPS)
    with tempfile.TemporaryDirectory(prefix="sidekick-scan-") as tmp:
        out = Path(tmp, "packets.csv")
        try:
            run_tool(commands.packet_scan_command(path, ffprobe=ffprobe), timeout=timeout, stdout_path=out, on_tick=on_tick)
        except ToolTimeout as err:
            raise UnsafeMedia(f"frame scan timed out after {timeout}s") from err
        except ToolFailed as err:
            raise UnsupportedMedia("video stream could not be read") from err

        pts: list[int] = []
        with open(out, "r", errors="replace") as f:
            for line in f:
                parts = line.strip().split(",")
                if len(parts) < 3:
                    continue
                if "D" in parts[2]:  # discarded by an edit list: never shown
                    continue
                stamp = parts[0] if _is_int(parts[0]) else parts[1]
                if not _is_int(stamp):
                    continue
                pts.append(int(stamp))
                if len(pts) > max_packets:
                    raise UnsafeMedia("video has more frames than the duration limit allows")
    pts.sort()
    return pts


def _rotation(video: dict) -> int:
    for side in video.get("side_data_list") or []:
        if "rotation" in side:
            try:
                return int(round(float(side["rotation"]))) % 360
            except (TypeError, ValueError):
                return 0
    return 0


def _find_timecode(video: dict, streams: list[dict], fmt: dict) -> str | None:
    sources = [video, *(s for s in streams if s.get("codec_tag_string") == "tmcd"), fmt]
    for source in sources:
        for key, value in (source.get("tags") or {}).items():
            if key.lower() == "timecode" and isinstance(value, str) and value.strip():
                return value.strip()
    return None


def _seconds(value: object) -> float:
    return float(value) if _is_number(value) else 0.0


def _is_number(value: object) -> bool:
    try:
        float(value)  # type: ignore[arg-type]
        return True
    except (TypeError, ValueError):
        return False


def _is_int(value: str) -> bool:
    return value.lstrip("-").isdigit()
