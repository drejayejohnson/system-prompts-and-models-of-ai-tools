"""Run the media steps on a local file, without the job runner.

    python -m sidekick_processor.cli probe INPUT
    python -m sidekick_processor.cli normalize INPUT OUTPUT.mp4 [--fps 30000/1001]
    python -m sidekick_processor.cli audio INPUT WORK_DIR

Each prints JSON on stdout. Exit status: 0 ok, 2 unsupported media,
3 unsafe media (would be quarantined).
"""

from __future__ import annotations

import argparse
import json
import sys
from fractions import Fraction
from pathlib import Path

from .audio import prepare_transcription_audio
from .limits import SafetyLimits, UnsafeMedia, UnsupportedMedia
from .normalize import normalize_to_cfr
from .probe import probe_media


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="sidekick_processor.cli")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("probe").add_argument("input", type=Path)
    norm = sub.add_parser("normalize")
    norm.add_argument("input", type=Path)
    norm.add_argument("output", type=Path)
    norm.add_argument("--fps", type=Fraction, help="target rate, e.g. 30000/1001 (default: chosen by probe)")
    norm.add_argument("--preset", default="medium")
    audio = sub.add_parser("audio")
    audio.add_argument("input", type=Path)
    audio.add_argument("work_dir", type=Path)
    args = parser.parse_args(argv)

    if not args.input.is_file():
        parser.error(f"no such file: {args.input}")
    limits = SafetyLimits()
    try:
        probe = probe_media(args.input, limits)
        if args.command == "probe":
            result = {"output": probe.to_job_output(), "timecode": probe.timecode, "rotation": probe.rotation, "container": probe.container}
        elif args.command == "normalize":
            out = normalize_to_cfr(args.input, args.output, fps=args.fps or probe.fps, source_probe=probe, limits=limits, preset=args.preset)
            result = {"output": out.to_job_output(), "path": str(args.output)}
        else:
            track, chunks = prepare_transcription_audio(args.input, args.work_dir, source_probe=probe, limits=limits)
            result = {
                "path": str(track.path),
                "sampleRate": track.sample_rate,
                "sampleCount": track.sample_count,
                "chunks": [{"index": c.index, "startSample": c.start_sample, "endSample": c.end_sample, "path": str(c.path)} for c in chunks],
            }
    except UnsupportedMedia as err:
        print(json.dumps({"error": str(err)}))
        return 2
    except UnsafeMedia as err:
        print(json.dumps(err.quarantine_output()))
        return 3
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
