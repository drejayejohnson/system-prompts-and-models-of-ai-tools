"""TRANSCRIBE, media half: speech audio for Whisper, aligned to video frames.

`extract_audio` writes the canonical track: 16 kHz mono 16-bit WAV whose
sample 0 is the instant of video frame 0. Transcript positions are stored as
sample indices into this track (`Transcript.transcriptSampleRate` = 16000) and
converted to frames with `timebase.sample_range_to_frames`.

`plan_chunks` / `write_chunks` split that track for the transcription API's
upload limit, cutting in pauses where possible so words are not split.
"""

from __future__ import annotations

import re
import wave
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from . import commands
from .commands import WHISPER_SAMPLE_RATE
from .limits import SafetyLimits, UnsafeMedia, UnsupportedMedia
from .probe import ProbeResult
from .runner import ToolFailed, ToolTimeout, run_tool

# Whisper accepts 25 MB per upload. Ten minutes of 16 kHz mono 16-bit audio is
# 19.2 MB before FLAC compression, so a chunk can never exceed the limit.
MAX_UPLOAD_BYTES = 25 * 1024 * 1024
TARGET_CHUNK_SECONDS = 10 * 60
# How far from the ideal cut point we will move to land in a pause.
BOUNDARY_SEARCH_SECONDS = 45


@dataclass(frozen=True)
class AudioTrack:
    path: Path
    sample_rate: int
    sample_count: int

    @property
    def duration_seconds(self) -> float:
        return self.sample_count / self.sample_rate


@dataclass(frozen=True)
class Chunk:
    index: int
    start_sample: int  # in the canonical track
    end_sample: int  # exclusive
    path: Path | None = None

    @property
    def sample_count(self) -> int:
        return self.end_sample - self.start_sample


def extract_audio(
    src: Path,
    dst: Path,
    *,
    source_probe: ProbeResult,
    limits: SafetyLimits,
    on_tick: Callable[[], None] | None = None,
    ffmpeg: str = commands.FFMPEG,
) -> AudioTrack:
    """Write the canonical speech track for `src` to `dst` (a .wav path)."""
    if not source_probe.has_audio:
        raise UnsupportedMedia("clip has no audio to transcribe")
    dst = Path(dst)
    command = commands.extract_audio_command(
        src,
        dst,
        trim_start_seconds=source_probe.audio_trim_start_seconds,
        max_duration_seconds=limits.max_duration_seconds,
        ffmpeg=ffmpeg,
    )
    try:
        run_tool(command, timeout=limits.transcode_timeout_seconds, on_tick=on_tick)
    except ToolTimeout as err:
        dst.unlink(missing_ok=True)
        raise UnsafeMedia(f"audio extraction timed out after {limits.transcode_timeout_seconds}s") from err
    except ToolFailed as err:
        dst.unlink(missing_ok=True)
        raise UnsupportedMedia("audio could not be decoded") from err

    with wave.open(str(dst), "rb") as wav:
        if (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (WHISPER_SAMPLE_RATE, 1, 2):
            raise UnsupportedMedia("extracted audio is not 16 kHz mono 16-bit")
        count = wav.getnframes()
    if count == 0:
        raise UnsupportedMedia("clip has no audio to transcribe")
    return AudioTrack(path=dst, sample_rate=WHISPER_SAMPLE_RATE, sample_count=count)


_SILENCE_START = re.compile(r"silence_start:\s*(-?\d+(?:\.\d+)?)")
_SILENCE_END = re.compile(r"silence_end:\s*(-?\d+(?:\.\d+)?)")


def detect_silences(
    track: AudioTrack, *, timeout: float, on_tick: Callable[[], None] | None = None, ffmpeg: str = commands.FFMPEG
) -> list[tuple[int, int]]:
    """Pauses in the track as (start_sample, end_sample) pairs, in order."""
    try:
        result = run_tool(commands.silence_detect_command(track.path, ffmpeg=ffmpeg), timeout=timeout, on_tick=on_tick)
    except (ToolTimeout, ToolFailed):
        return []  # boundaries are an optimisation; fall back to fixed cuts
    silences: list[tuple[int, int]] = []
    start: int | None = None
    for line in result.stderr.splitlines():
        if (m := _SILENCE_START.search(line)) is not None:
            start = max(0, round(float(m.group(1)) * track.sample_rate))
        elif (m := _SILENCE_END.search(line)) is not None and start is not None:
            end = min(track.sample_count, round(float(m.group(1)) * track.sample_rate))
            if end > start:
                silences.append((start, end))
            start = None
    if start is not None and start < track.sample_count:
        silences.append((start, track.sample_count))  # silence runs to the end of the file
    return silences


def plan_chunks(
    sample_count: int,
    sample_rate: int,
    silences: list[tuple[int, int]],
    *,
    target_seconds: float = TARGET_CHUNK_SECONDS,
    search_seconds: float = BOUNDARY_SEARCH_SECONDS,
) -> list[Chunk]:
    """Split [0, sample_count) into contiguous chunks no longer than `target_seconds`.

    Each cut is moved back, by at most `search_seconds`, to the middle of the
    nearest pause; with no pause in reach the cut is made at the limit. Chunks
    never overlap and never leave a gap, so every sample is transcribed once.
    """
    target = int(target_seconds * sample_rate)
    search = int(search_seconds * sample_rate)
    if target <= 0:
        raise ValueError("target_seconds must be positive")
    midpoints = sorted((start + end) // 2 for start, end in silences)

    chunks: list[Chunk] = []
    position = 0
    while sample_count - position > target:
        limit = position + target
        lowest = max(position + 1, limit - search)
        candidates = [m for m in midpoints if lowest <= m <= limit]
        cut = max(candidates) if candidates else limit
        chunks.append(Chunk(index=len(chunks), start_sample=position, end_sample=cut))
        position = cut
    if sample_count > position or not chunks:
        chunks.append(Chunk(index=len(chunks), start_sample=position, end_sample=sample_count))
    return chunks


def write_chunks(
    track: AudioTrack,
    chunks: list[Chunk],
    out_dir: Path,
    *,
    timeout: float,
    on_tick: Callable[[], None] | None = None,
    ffmpeg: str = commands.FFMPEG,
) -> list[Chunk]:
    """Encode each planned chunk as FLAC in `out_dir`; returns chunks with paths."""
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    written: list[Chunk] = []
    for chunk in chunks:
        path = out_dir / f"chunk-{chunk.index:04d}.flac"
        command = commands.chunk_command(
            track.path, path, start_sample=chunk.start_sample, end_sample=chunk.end_sample, ffmpeg=ffmpeg
        )
        try:
            run_tool(command, timeout=timeout, on_tick=on_tick)
        except ToolTimeout as err:
            raise UnsafeMedia(f"audio chunking timed out after {timeout:g}s") from err
        except ToolFailed as err:
            raise UnsupportedMedia("audio could not be split for transcription") from err
        if path.stat().st_size > MAX_UPLOAD_BYTES:
            raise UnsupportedMedia("audio chunk is larger than the transcription upload limit")
        written.append(Chunk(chunk.index, chunk.start_sample, chunk.end_sample, path))
    return written


def prepare_transcription_audio(
    src: Path,
    work_dir: Path,
    *,
    source_probe: ProbeResult,
    limits: SafetyLimits,
    on_tick: Callable[[], None] | None = None,
    ffmpeg: str = commands.FFMPEG,
) -> tuple[AudioTrack, list[Chunk]]:
    """Extract, find pauses, plan and write chunks. The whole media half of TRANSCRIBE."""
    work_dir = Path(work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)
    track = extract_audio(src, work_dir / "speech.wav", source_probe=source_probe, limits=limits, on_tick=on_tick, ffmpeg=ffmpeg)
    timeout = limits.transcode_timeout_seconds
    silences = detect_silences(track, timeout=timeout, on_tick=on_tick, ffmpeg=ffmpeg)
    chunks = plan_chunks(track.sample_count, track.sample_rate, silences)
    return track, write_chunks(track, chunks, work_dir / "chunks", timeout=timeout, on_tick=on_tick, ffmpeg=ffmpeg)
