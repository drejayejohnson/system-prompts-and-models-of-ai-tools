import dataclasses
from fractions import Fraction

import pytest

from sidekick_processor import commands
from sidekick_processor.limits import UnsafeMedia, UnsupportedMedia
from sidekick_processor.normalize import normalize_to_cfr
from sidekick_processor.probe import probe_media

FAST = {"preset": "ultrafast"}


def test_variable_rate_clip_becomes_constant_rate(media, limits, tmp_path):
    src = media / "vfr.mp4"
    source = probe_media(src, limits)
    assert source.is_vfr
    out = tmp_path / "normalized.mp4"

    result = normalize_to_cfr(src, out, fps=source.fps, source_probe=source, limits=limits, **FAST)

    assert out.exists()
    assert (result.is_vfr, result.fps) == (False, Fraction(30))
    assert 119 <= result.duration_frames <= 121  # 4 s at 30 fps
    assert (result.width, result.height, result.codec) == (320, 240, "h264")
    assert result.audio_sample_rate == 44100
    assert result.video_start_seconds == 0 and result.audio_trim_start_seconds == 0
    # The estimate made at ingest is within a frame of the real count.
    assert abs(result.duration_frames - source.duration_frames) <= 1


def test_ntsc_target_rate_is_exact(media, limits, tmp_path):
    src = media / "vfr.mp4"
    source = probe_media(src, limits)
    result = normalize_to_cfr(src, tmp_path / "ntsc.mp4", fps=Fraction(30000, 1001), source_probe=source, limits=limits, **FAST)
    assert (result.is_vfr, result.fps_num, result.fps_den) == (False, 30000, 1001)
    assert 119 <= result.duration_frames <= 121


def test_rotation_is_baked_into_the_pixels(media, limits, tmp_path):
    src = media / "rotated_vfr.mp4"
    source = probe_media(src, limits)
    assert (source.width, source.height, source.rotation) == (240, 320, 90)
    result = normalize_to_cfr(src, tmp_path / "upright.mp4", fps=source.fps, source_probe=source, limits=limits, **FAST)
    assert (result.width, result.height, result.rotation) == (240, 320, 0)


def test_source_timecode_is_carried_over(media, limits, tmp_path):
    src = media / "cfr.mp4"
    source = probe_media(src, limits)
    result = normalize_to_cfr(src, tmp_path / "tc.mp4", fps=source.fps, source_probe=source, limits=limits, **FAST)
    assert result.timecode == "01:00:00:00"
    assert result.timecode_start_frame == 108000
    assert result.duration_frames == source.duration_frames  # already constant: frame-for-frame


def test_clip_without_audio(media, limits, tmp_path):
    src = media / "silent25.mp4"
    source = probe_media(src, limits)
    result = normalize_to_cfr(src, tmp_path / "silent.mp4", fps=source.fps, source_probe=source, limits=limits, **FAST)
    assert not result.has_audio and result.duration_frames == 50


def test_timeout_quarantines_and_leaves_no_partial_file(media, limits, tmp_path):
    src = media / "vfr.mp4"
    source = probe_media(src, limits)
    slow = tmp_path / "slow-ffmpeg"
    slow.write_text("#!/bin/sh\nfor a; do last=$a; done\necho partial > \"${last#file:}\"\nsleep 60\n")
    slow.chmod(0o755)
    out = tmp_path / "never.mp4"
    with pytest.raises(UnsafeMedia, match="conversion timed out after 1s"):
        normalize_to_cfr(src, out, fps=source.fps, source_probe=source,
                         limits=dataclasses.replace(limits, transcode_timeout_seconds=1), ffmpeg=str(slow))
    assert not out.exists()


def test_encoder_failure_is_reported_and_cleaned_up(media, limits, tmp_path):
    src = media / "vfr.mp4"
    source = probe_media(src, limits)
    out = tmp_path / "missing-dir" / "out.mp4"
    with pytest.raises(UnsupportedMedia, match="could not be converted"):
        normalize_to_cfr(src, out, fps=source.fps, source_probe=source, limits=limits, **FAST)
    assert not out.exists()


def test_heartbeat_is_called_while_encoding(media, limits, tmp_path, monkeypatch):
    src = media / "vfr.mp4"
    source = probe_media(src, limits)
    slow = tmp_path / "slow-ffmpeg"
    slow.write_text("#!/bin/sh\nsleep 0.5\nexit 1\n")
    slow.chmod(0o755)
    ticks = []
    import sidekick_processor.normalize as normalize

    real = normalize.run_tool
    monkeypatch.setattr(normalize, "run_tool", lambda argv, **kw: real(argv, **{**kw, "tick_seconds": 0.1}))
    with pytest.raises(UnsupportedMedia):
        normalize_to_cfr(src, tmp_path / "x.mp4", fps=source.fps, source_probe=source, limits=limits,
                         ffmpeg=str(slow), on_tick=lambda: ticks.append(1))
    assert len(ticks) >= 2


def test_command_line_is_the_documented_one(tmp_path):
    argv = commands.normalize_cfr_command(
        tmp_path / "in put.mov", tmp_path / "out.mp4", fps=Fraction(30000, 1001), has_audio=True,
        max_duration_seconds=14400, timecode="01:00:00;00",
    )
    assert argv == [
        "ffmpeg", "-nostdin", "-hide_banner", "-v", "error", "-y",
        "-protocol_whitelist", "file", "-format_whitelist", commands.ALLOWED_DEMUXERS,
        "-i", f"file:{tmp_path}/in put.mov",
        "-map", "0:v:0",
        "-vf", "fps=fps=30000/1001:round=near,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p",
        "-fps_mode", "cfr", "-r", "30000/1001",
        "-c:v", "libx264", "-preset", "medium", "-crf", "18",
        "-video_track_timescale", "30000",
        "-map", "0:a:0", "-af", "aresample=async=1000:first_pts=0", "-c:a", "aac", "-b:a", "192k",
        "-timecode", "01:00:00;00",
        "-map_metadata", "-1", "-map_chapters", "-1", "-movflags", "+faststart",
        "-t", "14400.000", "-f", "mp4", f"file:{tmp_path}/out.mp4",
    ]


def test_hostile_filenames_cannot_become_options_or_protocols(tmp_path):
    for name in ["-y.mp4", "concat:a|b.mp4", "http:evil.mp4"]:
        for argv in (commands.probe_command(tmp_path / name), commands.packet_scan_command(tmp_path / name)):
            assert argv[-2:] == ["-i", f"file:{tmp_path}/{name}"]
