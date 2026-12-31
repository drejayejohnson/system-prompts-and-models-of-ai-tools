from fractions import Fraction

import pytest

from sidekick_processor.timebase import (
    frames_to_timecode,
    parse_rational,
    sample_range_to_frames,
    sample_to_frame_ceil,
    sample_to_frame_floor,
    seconds_to_samples,
    snap_to_standard_rate,
    timecode_to_frames,
)

NTSC = Fraction(30000, 1001)


def test_parse_rational():
    assert parse_rational("30000/1001") == NTSC
    assert parse_rational("25") == 25
    assert parse_rational("0/0") is None
    assert parse_rational("N/A") is None
    assert parse_rational(None) is None


def test_snap_to_standard_rate():
    assert snap_to_standard_rate(Fraction(2997, 100)) == NTSC
    assert snap_to_standard_rate(Fraction(2983, 100)) == NTSC
    assert snap_to_standard_rate(Fraction(30)) == 30
    assert snap_to_standard_rate(Fraction(15)) == 15  # not near any standard rate: kept


def test_samples_map_to_frames_exactly_at_frame_boundaries():
    # At 25 fps and 16 kHz a frame is exactly 640 samples.
    fps = Fraction(25)
    assert sample_to_frame_floor(639, 16000, fps) == 0
    assert sample_to_frame_floor(640, 16000, fps) == 1
    assert sample_to_frame_ceil(640, 16000, fps) == 1
    assert sample_to_frame_ceil(641, 16000, fps) == 2


def test_no_drift_over_four_hours_at_ntsc_rate():
    # 4 h of 29.97 fps is 431568 frames (431568 * 1001 / 30000 s = 14400.3 s).
    # That boundary falls between two samples; the first sample after it is in frame 431568.
    first_sample = -(-431568 * 1001 * 16000 // 30000)
    assert sample_to_frame_floor(first_sample, 16000, NTSC) == 431568
    assert sample_to_frame_floor(first_sample - 1, 16000, NTSC) == 431567


def test_sample_range_covers_speech_and_is_clamped():
    fps = Fraction(25)
    assert sample_range_to_frames(700, 2000, 16000, fps, 100) == (1, 4)
    assert sample_range_to_frames(700, 710, 16000, fps, 100) == (1, 2)  # shorter than a frame
    assert sample_range_to_frames(63_000, 99_999, 16000, fps, 100) == (98, 100)  # runs past the end
    assert sample_range_to_frames(99_999, 99_999, 16000, fps, 100) == (99, 100)  # starts past the end


def test_seconds_to_samples_rounds_decimal_strings_exactly():
    assert seconds_to_samples("1.1", 16000) == 17600
    assert seconds_to_samples(0.30, 16000) == 4800


@pytest.mark.parametrize(
    "timecode,fps,frames",
    [
        ("01:00:00:00", NTSC, 108000),
        ("00:00:01:12", Fraction(25), 37),
        ("01:00:00:00", Fraction(24000, 1001), 86400),
        ("00:01:00;02", NTSC, 1800),  # drop-frame: first label after 00:00:59;29
        ("00:10:00;00", NTSC, 17982),
        ("01:00:00;00", NTSC, 107892),
        ("00:01:00;04", Fraction(60000, 1001), 3600),
    ],
)
def test_timecode_round_trip(timecode, fps, frames):
    assert timecode_to_frames(timecode, fps) == frames
    assert frames_to_timecode(frames, fps, drop_frame=";" in timecode) == timecode


def test_bad_timecode_is_rejected():
    assert timecode_to_frames("not a timecode", NTSC) is None
    assert timecode_to_frames("00:00:00:30", NTSC) is None  # frame 30 does not exist at 30 fps
    assert timecode_to_frames("00:61:00:00", NTSC) is None
