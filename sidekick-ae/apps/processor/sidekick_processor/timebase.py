"""Exact conversions between seconds, audio samples, frames and timecode.

Frames are the canonical unit for edits. Everything here is integer or
Fraction arithmetic: no float ever decides which frame a cut lands on.
"""

from __future__ import annotations

import re
from fractions import Fraction

# Rates an NLE timeline can actually be set to.
STANDARD_RATES: tuple[Fraction, ...] = tuple(
    Fraction(n, d)
    for n, d in [
        (24000, 1001), (24, 1), (25, 1), (30000, 1001), (30, 1),
        (48, 1), (50, 1), (60000, 1001), (60, 1), (100, 1), (120000, 1001), (120, 1),
    ]
)


def parse_rational(text: str | None) -> Fraction | None:
    """Parse ffprobe's "30000/1001" / "25" style values; None for "0/0" or junk."""
    if not text:
        return None
    try:
        value = Fraction(text)
    except (ValueError, ZeroDivisionError):
        return None
    return value if value > 0 else None


def snap_to_standard_rate(rate: Fraction, tolerance: Fraction = Fraction(2, 100)) -> Fraction:
    """Nearest standard rate if within `tolerance` (relative), else a tidy rational."""
    nearest = min(STANDARD_RATES, key=lambda r: abs(r - rate))
    if abs(nearest - rate) <= rate * tolerance:
        return nearest
    return rate.limit_denominator(1001)


def seconds_to_samples(seconds: float | Fraction | str, sample_rate: int) -> int:
    return round(Fraction(str(seconds)) * sample_rate)


def sample_to_frame_floor(sample: int, sample_rate: int, fps: Fraction) -> int:
    """Frame containing `sample`. Use for a range's start."""
    return (sample * fps.numerator) // (sample_rate * fps.denominator)


def sample_to_frame_ceil(sample: int, sample_rate: int, fps: Fraction) -> int:
    """First frame boundary at or after `sample`. Use for a range's exclusive end."""
    return -((-sample * fps.numerator) // (sample_rate * fps.denominator))


def sample_range_to_frames(
    start_sample: int, end_sample: int, sample_rate: int, fps: Fraction, duration_frames: int
) -> tuple[int, int]:
    """Half-open frame range covering [start_sample, end_sample), clamped to the clip.

    Never returns an empty range for a non-empty clip: speech shorter than one
    frame still occupies the frame it falls in.
    """
    start = max(0, min(sample_to_frame_floor(start_sample, sample_rate, fps), max(duration_frames - 1, 0)))
    end = max(start + 1, min(sample_to_frame_ceil(end_sample, sample_rate, fps), duration_frames))
    return start, min(end, max(duration_frames, start + 1))


_TIMECODE_RE = re.compile(r"^(\d{1,2}):(\d{2}):(\d{2})([:;.,])(\d{2,3})$")


def timecode_to_frames(timecode: str, fps: Fraction) -> int | None:
    """SMPTE "HH:MM:SS:FF" (or ";FF" drop-frame) to a frame count; None if unparseable."""
    match = _TIMECODE_RE.match(timecode.strip())
    if not match:
        return None
    hours, minutes, seconds, separator, frames = match.groups()
    h, m, s, f = int(hours), int(minutes), int(seconds), int(frames)
    base = round(fps)  # timecode counts in whole frames per second: 30 for 29.97
    if base <= 0 or m > 59 or s > 59 or f >= base:
        return None
    total = ((h * 60 + m) * 60 + s) * base + f
    if separator in ";," and fps.denominator == 1001:
        # Drop-frame skips 2 (4 at 59.94) frame numbers each minute except every tenth.
        drop = 2 * (base // 30)
        total_minutes = h * 60 + m
        total -= drop * (total_minutes - total_minutes // 10)
    return total


def frames_to_timecode(frame: int, fps: Fraction, drop_frame: bool = False) -> str:
    """Inverse of `timecode_to_frames`."""
    base = round(fps)
    separator = ":"
    if drop_frame and fps.denominator == 1001 and base % 30 == 0:
        drop = 2 * (base // 30)
        per_ten = base * 600 - drop * 9
        per_minute = base * 60 - drop
        tens, rem = divmod(frame, per_ten)
        frame += drop * 9 * tens
        if rem >= drop:
            frame += drop * ((rem - drop) // per_minute)
        separator = ";"
    f = frame % base
    s = (frame // base) % 60
    m = (frame // (base * 60)) % 60
    h = frame // (base * 3600)
    return f"{h:02d}:{m:02d}:{s:02d}{separator}{f:02d}"
