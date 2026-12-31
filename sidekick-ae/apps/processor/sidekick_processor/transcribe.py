"""Speech-to-text: the API client, and turning its answers into transcript rows.

The API returns seconds relative to each uploaded chunk. Rows are stored as
sample indices into the canonical 16 kHz track (chunk start + offset) and as
frames of the clip, so no later step ever converts seconds again.
"""

from __future__ import annotations

import time
import uuid
from dataclasses import dataclass, field
from fractions import Fraction
from pathlib import Path
from typing import Protocol

from .audio import AudioTrack, Chunk
from .errors import ConfigError, TransientError
from .limits import UnsupportedMedia
from .timebase import sample_range_to_frames, seconds_to_samples


class Transcriber(Protocol):
    def transcribe(self, audio: Path, *, model: str, language: str | None) -> dict:
        """Verbose transcription of one audio file: `segments`, `words`, `language`, `text`."""


class OpenAITranscriber:
    """`POST /audio/transcriptions` with segment and word timestamps."""

    def __init__(self, *, api_key: str, base_url: str = "https://api.openai.com/v1", client=None,
                 max_attempts: int = 4, backoff_seconds: float = 2.0, sleep=time.sleep):
        import httpx

        self._client = client or httpx.Client(timeout=httpx.Timeout(600, connect=15))
        self._url = f"{base_url.rstrip('/')}/audio/transcriptions"
        self._api_key = api_key
        self._max_attempts = max_attempts
        self._backoff = backoff_seconds
        self._sleep = sleep

    def transcribe(self, audio: Path, *, model: str, language: str | None) -> dict:
        import httpx

        if not self._api_key:
            raise ConfigError("OPENAI_API_KEY is not set")
        data: dict[str, object] = {
            "model": model,
            "response_format": "verbose_json",
            "timestamp_granularities[]": ["word", "segment"],
        }
        if language:
            data["language"] = language

        last = "no attempt made"
        for attempt in range(1, self._max_attempts + 1):
            try:
                with open(audio, "rb") as handle:
                    response = self._client.post(
                        self._url,
                        headers={"Authorization": f"Bearer {self._api_key}"},
                        data=data,
                        files={"file": (audio.name, handle, "audio/flac")},
                    )
            except httpx.HTTPError as err:
                last = type(err).__name__
            else:
                if response.status_code == 200:
                    return response.json()
                if response.status_code in (401, 403):
                    raise ConfigError("the transcription service rejected our credentials")
                if response.status_code not in (408, 409, 429) and response.status_code < 500:
                    raise UnsupportedMedia("the transcription service could not process this audio")
                last = f"HTTP {response.status_code}"
            if attempt < self._max_attempts:
                self._sleep(self._backoff * 2 ** (attempt - 1))
        raise TransientError(f"transcription service unavailable ({last})")


@dataclass(frozen=True)
class SegmentRow:
    id: uuid.UUID
    index: int
    start_sample: int
    end_sample: int
    start_frame: int
    end_frame: int
    text: str


@dataclass(frozen=True)
class WordRow:
    index: int
    word: str
    start_sample: int
    end_sample: int
    start_frame: int
    end_frame: int
    segment_id: uuid.UUID | None


@dataclass(frozen=True)
class TranscriptRows:
    language: str | None
    plain_text: str
    raw: dict
    segments: list[SegmentRow] = field(default_factory=list)
    words: list[WordRow] = field(default_factory=list)


def build_transcript(
    results: list[tuple[Chunk, dict]], track: AudioTrack, *, fps: Fraction, duration_frames: int
) -> TranscriptRows:
    """Merge per-chunk API responses into rows positioned on the whole clip."""
    rate = track.sample_rate

    def place(chunk: Chunk, start: object, end: object) -> tuple[int, int, int, int] | None:
        try:
            s = chunk.start_sample + seconds_to_samples(float(start), rate)  # type: ignore[arg-type]
            e = chunk.start_sample + seconds_to_samples(float(end), rate)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            return None
        # A timestamp can overshoot its chunk by a few ms; it can never be in another chunk.
        s = min(max(s, chunk.start_sample), chunk.end_sample)
        e = min(max(e, s), chunk.end_sample)
        start_frame, end_frame = sample_range_to_frames(s, e, rate, fps, duration_frames)
        return s, e, start_frame, end_frame

    segments: list[SegmentRow] = []
    words: list[WordRow] = []
    languages: list[str] = []
    for chunk, response in sorted(results, key=lambda r: r[0].index):
        if isinstance(response.get("language"), str):
            languages.append(response["language"])
        raw_segments = response.get("segments") or []
        if not raw_segments and str(response.get("text") or "").strip():
            raw_segments = [{"start": 0, "end": chunk.sample_count / rate, "text": response["text"]}]

        chunk_segments: list[SegmentRow] = []
        for item in raw_segments:
            text = str(item.get("text") or "").strip()
            placed = place(chunk, item.get("start"), item.get("end"))
            if not text or placed is None:
                continue
            chunk_segments.append(SegmentRow(uuid.uuid4(), 0, *placed, text))
        chunk_segments.sort(key=lambda s: (s.start_sample, s.end_sample))

        for item in response.get("words") or []:
            word = str(item.get("word") or "").strip()
            placed = place(chunk, item.get("start"), item.get("end"))
            if not word or placed is None:
                continue
            middle = (placed[0] + placed[1]) // 2
            owner = next((s for s in chunk_segments if s.start_sample <= middle <= s.end_sample), None)
            if owner is None:  # between segments: attach to the one just before
                owner = next((s for s in reversed(chunk_segments) if s.start_sample <= middle), None)
            words.append(WordRow(0, word, *placed, owner.id if owner else None))
        segments.extend(chunk_segments)

    segments = [SegmentRow(s.id, i, s.start_sample, s.end_sample, s.start_frame, s.end_frame, s.text) for i, s in enumerate(segments)]
    words.sort(key=lambda w: (w.start_sample, w.end_sample))
    words = [WordRow(i, w.word, w.start_sample, w.end_sample, w.start_frame, w.end_frame, w.segment_id) for i, w in enumerate(words)]
    return TranscriptRows(
        language=max(set(languages), key=languages.count) if languages else None,
        plain_text=" ".join(s.text for s in segments),
        raw={"chunks": [{"index": c.index, "startSample": c.start_sample, "endSample": c.end_sample, "response": r}
                        for c, r in sorted(results, key=lambda r: r[0].index)]},
        segments=segments,
        words=words,
    )
