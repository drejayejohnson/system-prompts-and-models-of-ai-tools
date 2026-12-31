import array
import subprocess
import wave
from fractions import Fraction

import pytest

from sidekick_processor.audio import (
    AudioTrack,
    Chunk,
    MAX_UPLOAD_BYTES,
    detect_silences,
    extract_audio,
    plan_chunks,
    prepare_transcription_audio,
    write_chunks,
)
from sidekick_processor.limits import UnsupportedMedia
from sidekick_processor.probe import probe_media
from sidekick_processor.timebase import sample_to_frame_floor

RATE = 16000


def read_samples(path) -> array.array:
    with wave.open(str(path), "rb") as wav:
        assert (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) == (RATE, 1, 2)
        samples = array.array("h")
        samples.frombytes(wav.readframes(wav.getnframes()))
    return samples


def tone_onset_seconds(path) -> float:
    samples = read_samples(path)
    return next(i for i, s in enumerate(samples) if abs(s) > 2000) / RATE


def extract(media, limits, tmp_path, name):
    src = media / name
    probe = probe_media(src, limits)
    return extract_audio(src, tmp_path / f"{name}.wav", source_probe=probe, limits=limits), probe


def test_track_is_16k_mono_and_as_long_as_the_video(media, limits, tmp_path):
    track, probe = extract(media, limits, tmp_path, "cfr.mp4")
    assert track.sample_rate == RATE
    assert abs(track.duration_seconds - probe.duration_seconds) < 0.05


# The tone begins at video time 1.0 s in sync.mkv. Shifting a stream moves it.
@pytest.mark.parametrize("name,expected_onset", [
    ("sync.mkv", 1.0),
    ("audio_late.mkv", 1.5),  # audio stream starts 0.5 s after the picture
    ("video_late.mkv", 0.5),  # picture starts 0.5 s after the audio
])
def test_sample_zero_is_video_frame_zero(media, limits, tmp_path, name, expected_onset):
    track, probe = extract(media, limits, tmp_path, name)
    onset = tone_onset_seconds(track.path)
    assert abs(onset - expected_onset) < 0.005  # 5 ms: a sixth of a frame at 30 fps
    # ...so the word starting at the tone lands on the right video frame.
    frame = sample_to_frame_floor(round(onset * RATE), RATE, probe.fps)
    assert abs(frame - expected_onset * 30) <= 1


def test_normalized_copy_keeps_audio_in_sync(media, limits, tmp_path):
    from sidekick_processor.normalize import normalize_to_cfr

    src = media / "audio_late.mkv"
    probe = probe_media(src, limits)
    copy = tmp_path / "copy.mp4"
    copy_probe = normalize_to_cfr(src, copy, fps=Fraction(30), source_probe=probe, limits=limits, preset="ultrafast")
    track = extract_audio(copy, tmp_path / "copy.wav", source_probe=copy_probe, limits=limits)
    assert abs(tone_onset_seconds(track.path) - 1.5) < 0.03  # AAC re-encode: within one frame


def test_clip_without_audio_cannot_be_transcribed(media, limits, tmp_path):
    with pytest.raises(UnsupportedMedia, match="no audio"):
        extract(media, limits, tmp_path, "silent25.mp4")


@pytest.fixture(scope="module")
def speech(tmp_path_factory) -> AudioTrack:
    """50 s of 'speech': tone bursts separated by 1 s pauses every 7 s."""
    path = tmp_path_factory.mktemp("speech") / "speech.wav"
    expr = "if(lt(mod(t,7),6),0.4*sin(2*PI*(200+30*floor(t))*t)*(0.6+0.4*sin(2*PI*3*t)),0)"
    subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", f"aevalsrc='{expr}':s={RATE}",
                    "-t", "50", "-ac", "1", "-c:a", "pcm_s16le", str(path)], check=True)
    return AudioTrack(path=path, sample_rate=RATE, sample_count=len(read_samples(path)))


def test_pauses_are_found(speech):
    silences = detect_silences(speech, timeout=60)
    assert len(silences) == 7
    for i, (start, end) in enumerate(silences):
        assert abs(start / RATE - (6 + 7 * i)) < 0.05
        assert abs(end / RATE - (7 + 7 * i)) < 0.05


def test_chunks_are_cut_in_pauses_and_cover_every_sample_once(speech):
    silences = detect_silences(speech, timeout=60)
    chunks = plan_chunks(speech.sample_count, RATE, silences, target_seconds=20, search_seconds=10)
    assert [c.index for c in chunks] == list(range(len(chunks)))
    assert chunks[0].start_sample == 0 and chunks[-1].end_sample == speech.sample_count
    for before, after in zip(chunks, chunks[1:]):
        assert before.end_sample == after.start_sample
    for c in chunks:
        assert 0 < c.sample_count <= 20 * RATE
    for c in chunks[:-1]:
        assert any(start < c.end_sample < end for start, end in silences), "cut is not inside a pause"


def test_cut_falls_back_to_the_limit_when_there_is_no_pause():
    chunks = plan_chunks(50 * RATE, RATE, [], target_seconds=20)
    assert [(c.start_sample // RATE, c.end_sample // RATE) for c in chunks] == [(0, 20), (20, 40), (40, 50)]


def test_short_audio_is_one_chunk():
    assert plan_chunks(5 * RATE, RATE, [(RATE, 2 * RATE)]) == [Chunk(0, 0, 5 * RATE)]


def test_written_chunks_reassemble_to_the_exact_original(speech, tmp_path):
    silences = detect_silences(speech, timeout=60)
    planned = plan_chunks(speech.sample_count, RATE, silences, target_seconds=20, search_seconds=10)
    written = write_chunks(speech, planned, tmp_path / "chunks", timeout=60)

    rebuilt = array.array("h")
    for chunk in written:
        assert chunk.path.stat().st_size <= MAX_UPLOAD_BYTES
        raw = subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-i", str(chunk.path), "-f", "s16le", "-"],
                             check=True, capture_output=True).stdout
        piece = array.array("h")
        piece.frombytes(raw)
        assert len(piece) == chunk.sample_count
        rebuilt.extend(piece)
    assert rebuilt == read_samples(speech.path)


def test_whole_pipeline_from_a_video_file(media, limits, tmp_path):
    src = media / "sync.mkv"
    probe = probe_media(src, limits)
    track, chunks = prepare_transcription_audio(src, tmp_path / "work", source_probe=probe, limits=limits)
    assert len(chunks) == 1 and chunks[0].path.exists()
    assert (chunks[0].start_sample, chunks[0].end_sample) == (0, track.sample_count)


def test_ten_minute_chunk_can_never_exceed_the_upload_limit():
    assert 10 * 60 * RATE * 2 < MAX_UPLOAD_BYTES  # even if FLAC saved nothing
