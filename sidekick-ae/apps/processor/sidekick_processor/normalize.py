"""NORMALIZE_CFR: make a constant-frame-rate copy of a variable-frame-rate clip."""

from __future__ import annotations

from fractions import Fraction
from pathlib import Path
from typing import Callable

from . import commands
from .limits import MediaError, SafetyLimits, UnsafeMedia, UnsupportedMedia
from .probe import ProbeResult, probe_media
from .runner import ToolFailed, ToolTimeout, run_tool


def normalize_to_cfr(
    src: Path,
    dst: Path,
    *,
    fps: Fraction,
    source_probe: ProbeResult,
    limits: SafetyLimits,
    on_tick: Callable[[], None] | None = None,
    crf: int = 18,
    preset: str = "medium",
    ffmpeg: str = commands.FFMPEG,
    ffprobe: str = commands.FFPROBE,
) -> ProbeResult:
    """Write a CFR copy of `src` to `dst` and return the probe of the copy.

    The copy is only accepted if it really is constant-rate at `fps`. The
    returned probe is what the clip's frame fields must be updated to: edits
    and exports for this clip are counted against the copy, not the original.
    """
    dst = Path(dst)
    command = commands.normalize_cfr_command(
        src,
        dst,
        fps=fps,
        has_audio=source_probe.has_audio,
        max_duration_seconds=limits.max_duration_seconds,
        timecode=source_probe.timecode,
        crf=crf,
        preset=preset,
        ffmpeg=ffmpeg,
    )
    try:
        run_tool(command, timeout=limits.transcode_timeout_seconds, on_tick=on_tick)
    except ToolTimeout as err:
        dst.unlink(missing_ok=True)
        raise UnsafeMedia(f"conversion timed out after {limits.transcode_timeout_seconds}s") from err
    except ToolFailed as err:
        dst.unlink(missing_ok=True)
        raise UnsupportedMedia("video could not be converted to a constant frame rate") from err

    try:
        result = probe_media(dst, limits, ffprobe=ffprobe, on_tick=on_tick)
        if result.is_vfr or result.fps != fps:
            raise UnsupportedMedia("converted video is not at the requested constant frame rate")
    except MediaError:
        dst.unlink(missing_ok=True)
        raise
    return result
