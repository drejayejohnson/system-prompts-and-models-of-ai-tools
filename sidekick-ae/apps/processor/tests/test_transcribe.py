import json
from fractions import Fraction
from pathlib import Path

import httpx
import pytest

from sidekick_processor.audio import AudioTrack, Chunk
from sidekick_processor.errors import ConfigError, TransientError
from sidekick_processor.limits import UnsupportedMedia
from sidekick_processor.transcribe import OpenAITranscriber, build_transcript

RATE = 16000
TRACK = AudioTrack(path=Path("speech.wav"), sample_rate=RATE, sample_count=30 * RATE)
FPS = Fraction(25)  # 640 samples per frame


def build(results, frames=750):
    return build_transcript(results, TRACK, fps=FPS, duration_frames=frames)


def test_chunk_relative_seconds_become_clip_samples_and_frames():
    first = Chunk(0, 0, 12 * RATE)
    second = Chunk(1, 12 * RATE, 30 * RATE)
    rows = build([
        (second, {"language": "english", "segments": [{"start": 1.0, "end": 3.5, "text": " Second chunk. "}],
                  "words": [{"word": "Second", "start": 1.0, "end": 1.4}, {"word": "chunk.", "start": 1.5, "end": 3.5}]}),
        (first, {"language": "english", "segments": [{"start": 0.5, "end": 2.0, "text": "First chunk."}],
                 "words": [{"word": "First", "start": 0.5, "end": 0.9}, {"word": "chunk.", "start": 1.0, "end": 2.0}]}),
    ])
    assert [(s.index, s.text, s.start_sample, s.end_sample, s.start_frame, s.end_frame) for s in rows.segments] == [
        (0, "First chunk.", 8000, 32000, 12, 50),
        (1, "Second chunk.", 13 * RATE, int(15.5 * RATE), 325, 388),
    ]
    assert rows.plain_text == "First chunk. Second chunk."
    assert rows.language == "english"
    assert [w.index for w in rows.words] == [0, 1, 2, 3]
    assert [w.segment_id for w in rows.words] == [rows.segments[0].id] * 2 + [rows.segments[1].id] * 2
    assert rows.words[2].start_sample == 13 * RATE
    assert [c["index"] for c in rows.raw["chunks"]] == [0, 1]


def test_timestamps_are_clamped_to_their_chunk_and_the_clip():
    chunk = Chunk(0, 0, 30 * RATE)
    rows = build([(chunk, {"segments": [
        {"start": 29.5, "end": 31.2, "text": "runs past the end"},
        {"start": 5.0, "end": 4.0, "text": "ends before it starts"},
        {"start": 6.0, "end": 6.0, "text": "instant"},
    ]})])
    by_text = {s.text: s for s in rows.segments}
    assert by_text["runs past the end"].end_sample == 30 * RATE
    assert by_text["runs past the end"].end_frame == 750
    for s in rows.segments:
        assert 0 <= s.start_sample <= s.end_sample <= TRACK.sample_count
        assert 0 <= s.start_frame < s.end_frame <= 750  # never an empty frame range
    assert [s.index for s in rows.segments] == [0, 1, 2]
    assert [s.start_sample for s in rows.segments] == sorted(s.start_sample for s in rows.segments)


def test_empty_and_malformed_items_are_dropped():
    chunk = Chunk(0, 0, 30 * RATE)
    rows = build([(chunk, {"segments": [{"start": 1, "end": 2, "text": "  "}, {"start": None, "end": 2, "text": "x"},
                                        {"start": 3, "end": 4, "text": "kept"}],
                           "words": [{"word": "", "start": 3, "end": 4}, {"word": "kept", "start": "bad", "end": 4},
                                     {"word": "kept", "start": 3, "end": 4}]})])
    assert [s.text for s in rows.segments] == ["kept"]
    assert [w.word for w in rows.words] == ["kept"]


def test_text_without_segments_becomes_one_segment_for_the_chunk():
    chunk = Chunk(0, 5 * RATE, 9 * RATE)
    rows = build([(chunk, {"text": "Only text came back."})])
    assert [(s.start_sample, s.end_sample, s.text) for s in rows.segments] == [(5 * RATE, 9 * RATE, "Only text came back.")]


def test_silence_gives_an_empty_transcript():
    rows = build([(Chunk(0, 0, 30 * RATE), {"text": "", "segments": [], "words": []})])
    assert rows.segments == [] and rows.words == [] and rows.plain_text == "" and rows.language is None


def test_word_between_segments_goes_to_the_segment_before_it():
    chunk = Chunk(0, 0, 30 * RATE)
    rows = build([(chunk, {"segments": [{"start": 0, "end": 1, "text": "a"}, {"start": 3, "end": 4, "text": "b"}],
                           "words": [{"word": "stray", "start": 1.5, "end": 2.0}]})])
    assert rows.words[0].segment_id == rows.segments[0].id


class TestOpenAITranscriber:
    def client(self, handler):
        return httpx.Client(transport=httpx.MockTransport(handler))

    def audio(self, tmp_path):
        path = tmp_path / "chunk-0000.flac"
        path.write_bytes(b"fLaC-not-really")
        return path

    def test_request_has_the_documented_fields(self, tmp_path):
        seen = {}

        def handler(request: httpx.Request) -> httpx.Response:
            seen["url"] = str(request.url)
            seen["auth"] = request.headers["authorization"]
            seen["body"] = request.read()
            return httpx.Response(200, json={"text": "hi", "segments": [], "words": []})

        t = OpenAITranscriber(api_key="sk-test", base_url="https://api.openai.com/v1/", client=self.client(handler))
        assert t.transcribe(self.audio(tmp_path), model="whisper-1", language="en")["text"] == "hi"
        assert seen["url"] == "https://api.openai.com/v1/audio/transcriptions"
        assert seen["auth"] == "Bearer sk-test"
        body = seen["body"]
        for part in [b'name="model"\r\n\r\nwhisper-1', b'name="response_format"\r\n\r\nverbose_json',
                     b'name="timestamp_granularities[]"\r\n\r\nword', b'name="timestamp_granularities[]"\r\n\r\nsegment',
                     b'name="language"\r\n\r\nen', b'filename="chunk-0000.flac"', b"fLaC-not-really"]:
            assert part in body

    def test_retries_rate_limits_and_server_errors_then_succeeds(self, tmp_path):
        answers = iter([httpx.Response(429), httpx.Response(503), httpx.Response(200, json={"text": "ok"})])
        waits = []
        t = OpenAITranscriber(api_key="k", client=self.client(lambda r: next(answers)), sleep=waits.append)
        assert t.transcribe(self.audio(tmp_path), model="whisper-1", language=None) == {"text": "ok"}
        assert waits == [2.0, 4.0]

    def test_gives_up_as_transient_after_all_attempts(self, tmp_path):
        def handler(request):
            raise httpx.ConnectError("down")

        t = OpenAITranscriber(api_key="k", client=self.client(handler), sleep=lambda s: None, max_attempts=3)
        with pytest.raises(TransientError, match="ConnectError"):
            t.transcribe(self.audio(tmp_path), model="whisper-1", language=None)

    def test_bad_credentials_are_a_configuration_error_not_a_retry(self, tmp_path):
        calls = []
        t = OpenAITranscriber(api_key="k", client=self.client(lambda r: calls.append(1) or httpx.Response(401)))
        with pytest.raises(ConfigError):
            t.transcribe(self.audio(tmp_path), model="whisper-1", language=None)
        assert len(calls) == 1
        with pytest.raises(ConfigError, match="OPENAI_API_KEY"):
            OpenAITranscriber(api_key="").transcribe(self.audio(tmp_path), model="whisper-1", language=None)

    def test_rejected_audio_fails_the_job_without_retrying(self, tmp_path):
        calls = []
        t = OpenAITranscriber(api_key="k", client=self.client(lambda r: calls.append(1) or httpx.Response(400, json={"error": {}})))
        with pytest.raises(UnsupportedMedia):
            t.transcribe(self.audio(tmp_path), model="whisper-1", language=None)
        assert len(calls) == 1
