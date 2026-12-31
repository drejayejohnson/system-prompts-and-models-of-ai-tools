import dataclasses
import stat
import time
from fractions import Fraction

import pytest

from sidekick_processor.limits import SafetyLimits, UnsafeMedia, UnsupportedMedia
from sidekick_processor.probe import classify_frame_rate, probe_media, vfr_target_rate

NTSC = Fraction(30000, 1001)


def test_constant_rate_mp4(media, limits):
    p = probe_media(media / "cfr.mp4", limits)
    assert p.to_job_output() == {
        "isVfr": False,
        "fpsNum": 30000,
        "fpsDen": 1001,
        "durationFrames": 90,
        "durationSeconds": 3.003,
        "width": 320,
        "height": 240,
        "codec": "h264",
        "audioSampleRate": 48000,
        "audioChannels": 2,
        "timecodeStartFrame": 108000,
    }
    assert p.timecode == "01:00:00:00"
    assert p.rotation == 0


def test_millisecond_timestamps_are_still_constant_rate(media, limits):
    # Matroska rounds 29.97 fps to 33/34 ms steps; that must not look variable.
    p = probe_media(media / "cfr.mkv", limits)
    assert (p.is_vfr, p.fps, p.duration_frames) == (False, NTSC, 90)
    assert p.timecode == "01:00:00:00"  # tag is upper-case in Matroska


def test_video_without_audio(media, limits):
    p = probe_media(media / "silent25.mp4", limits)
    assert (p.is_vfr, p.fps, p.duration_frames) == (False, Fraction(25), 50)
    assert p.audio_sample_rate is None and p.audio_channels is None
    assert not p.has_audio
    assert p.timecode_start_frame == 0


def test_variable_rate_is_detected_with_a_standard_target(media, limits):
    p = probe_media(media / "vfr.mp4", limits)
    assert p.is_vfr
    assert p.fps == 30  # the capture grid, not the 20.4 fps average
    assert 118 <= p.duration_frames <= 121  # 4 s on the 30 fps grid


def test_rotated_clip_reports_displayed_size(media, limits):
    p = probe_media(media / "rotated.mp4", limits)
    assert (p.width, p.height, p.rotation) == (240, 320, 90)


def test_stream_start_offsets_are_recorded(media, limits):
    late_video = probe_media(media / "video_late.mkv", limits)
    assert late_video.video_start_seconds == Fraction(1, 2)
    assert late_video.audio_trim_start_seconds == Fraction(1, 2)
    late_audio = probe_media(media / "audio_late.mkv", limits)
    assert late_audio.audio_trim_start_seconds == 0


@pytest.mark.parametrize("name,message", [
    ("audio_only.wav", "no video stream"),
    ("cover_art.mp3", "no video stream"),  # embedded cover art is not video
    ("garbage.mp4", "not readable"),
    ("empty.mp4", "empty"),
])
def test_unsupported_files_fail_without_quarantine(media, limits, name, message):
    with pytest.raises(UnsupportedMedia, match=message):
        probe_media(media / name, limits)


@pytest.mark.parametrize("name", ["playlist.m3u8", "concat.mp4"])
def test_files_that_reference_other_files_are_quarantined(media, limits, name):
    with pytest.raises(UnsafeMedia, match="not an allowed media container"):
        probe_media(media / name, limits)


@pytest.mark.parametrize("change,message", [
    ({"max_file_size_bytes": 1000}, "bytes; the limit"),
    ({"max_duration_seconds": 2.0}, "duration is"),
    ({"max_pixel_count": 320 * 240 - 1}, "pixels"),
    ({"max_stream_count": 2}, "streams; the limit"),  # video + audio + timecode track
])
def test_safety_limits_quarantine(media, limits, change, message):
    with pytest.raises(UnsafeMedia, match=message) as info:
        probe_media(media / "cfr.mp4", dataclasses.replace(limits, **change))
    assert info.value.quarantine_output() == {"quarantined": True, "reason": str(info.value)}


def test_probe_timeout_quarantines_and_kills_the_whole_process_group(media, limits, tmp_path):
    pidfile = tmp_path / "child.pid"
    slow = tmp_path / "slow-ffprobe"
    slow.write_text(f"#!/bin/sh\nsleep 60 &\necho $! > {pidfile}\nwait\n")
    slow.chmod(slow.stat().st_mode | stat.S_IEXEC)

    started = time.monotonic()
    with pytest.raises(UnsafeMedia, match="probe timed out after 1s"):
        probe_media(media / "cfr.mp4", dataclasses.replace(limits, probe_timeout_seconds=1), ffprobe=str(slow))
    assert time.monotonic() - started < 5

    # The background child is dead too: gone, or a zombie waiting for init to reap it.
    child = int(pidfile.read_text())
    time.sleep(0.2)
    try:
        state = open(f"/proc/{child}/stat").read().rsplit(")", 1)[1].split()[0]
    except FileNotFoundError:
        state = "gone"
    assert state in ("gone", "Z")


def test_tools_do_not_inherit_the_workers_environment(media, limits, tmp_path, monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "sk-should-not-leak")
    dump = tmp_path / "env.txt"
    spy = tmp_path / "spy-ffprobe"
    spy.write_text(f"#!/bin/sh\nenv > {dump}\npwd >> {dump}\nexit 1\n")
    spy.chmod(spy.stat().st_mode | stat.S_IEXEC)
    with pytest.raises(UnsupportedMedia):
        probe_media(media / "cfr.mp4", limits, ffprobe=str(spy))
    seen = dump.read_text()
    assert "OPENAI_API_KEY" not in seen and "sk-should-not-leak" not in seen
    assert str(media) not in seen  # runs in its own empty directory


def test_limits_parse_from_job_input_json():
    parsed = SafetyLimits.from_json({
        "maxFileSizeBytes": 21474836480, "maxDurationSeconds": 14400, "maxPixelCount": 35389440,
        "maxStreamCount": 16, "probeTimeoutSeconds": 60, "transcodeTimeoutSeconds": 14400,
    })
    assert parsed == SafetyLimits()


class TestClassifyFrameRate:
    tb = Fraction(1, 1000)

    def test_exact_grid(self):
        pts = [i * 1001 for i in range(300)]
        assert classify_frame_rate(pts, Fraction(1, 30000), [NTSC]) == (False, NTSC)

    def test_header_rate_wrong_but_timestamps_regular(self):
        # Header claims 1000 fps (seen from some recorders); frames are a steady 25 fps.
        pts = [i * 40 for i in range(200)]
        assert classify_frame_rate(pts, self.tb, [Fraction(1000)]) == (False, Fraction(25))

    def test_one_dropped_frame_makes_it_variable(self):
        pts = [i * 40 for i in range(200) if i != 77]
        assert classify_frame_rate(pts, self.tb, [Fraction(25)]) == (True, Fraction(25))

    def test_jittery_phone_timing_is_variable(self):
        pts = [round(i * 33.6 + (7 if i % 9 == 0 else 0)) for i in range(400)]
        is_vfr, fps = classify_frame_rate(pts, self.tb, [Fraction(90000)])
        assert is_vfr and fps in (NTSC, Fraction(30))

    def test_single_frame(self):
        assert classify_frame_rate([0], self.tb, [Fraction(25)]) == (False, Fraction(25))

    def test_timestamps_that_never_advance(self):
        with pytest.raises(UnsupportedMedia):
            classify_frame_rate([5, 5, 5], self.tb, [])


def test_vfr_target_rate():
    assert vfr_target_rate(Fraction(27), Fraction(30)) == 30  # dropped frames on a 30 fps grid
    assert vfr_target_rate(Fraction(2983, 100), Fraction(90000)) == NTSC  # meaningless base rate
    assert vfr_target_rate(Fraction(2983, 100), Fraction(120)) == NTSC  # base rate too far off
    assert vfr_target_rate(Fraction(2380, 100), None) == Fraction(24000, 1001)
