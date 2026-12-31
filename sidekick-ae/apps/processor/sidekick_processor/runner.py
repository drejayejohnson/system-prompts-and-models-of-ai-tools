"""Run ffmpeg/ffprobe on untrusted media without a shell, with a hard deadline."""

from __future__ import annotations

import os
import signal
import subprocess
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Sequence


class ToolTimeout(Exception):
    def __init__(self, tool: str, timeout: float):
        super().__init__(f"{tool} exceeded {timeout:g}s")
        self.tool = tool
        self.timeout = timeout


class ToolFailed(Exception):
    def __init__(self, tool: str, returncode: int, stderr_tail: str):
        super().__init__(f"{tool} exited with {returncode}: {stderr_tail}".strip())
        self.tool = tool
        self.returncode = returncode
        self.stderr_tail = stderr_tail


@dataclass(frozen=True)
class ToolResult:
    stdout: str
    stderr: str


# Only what the tools need. Nothing from the worker's environment (API keys,
# database URLs) is visible to a process that parses untrusted files.
_ENV = {"PATH": os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin"), "LC_ALL": "C"}
_STDERR_TAIL_BYTES = 4000


def run_tool(
    argv: Sequence[str],
    *,
    timeout: float,
    stdout_path: Path | None = None,
    on_tick: Callable[[], None] | None = None,
    tick_seconds: float = 15.0,
) -> ToolResult:
    """Run `argv` to completion or kill it at `timeout` seconds.

    - No shell, stdin closed, minimal environment, empty working directory.
    - The child gets its own process group and the whole group is killed on
      timeout, so helper processes cannot outlive the deadline.
    - stdout/stderr go to files, so a chatty child can never block on a pipe.
      Pass `stdout_path` to keep large output on disk instead of in memory.
    - `on_tick` is called every `tick_seconds` while waiting (job heartbeat).
    """
    tool = Path(argv[0]).name
    deadline = time.monotonic() + timeout
    with tempfile.TemporaryDirectory(prefix="sidekick-run-") as workdir:
        out_path = stdout_path or Path(workdir, "stdout")
        err_path = Path(workdir, "stderr")
        cwd = Path(workdir, "cwd")
        cwd.mkdir()
        with open(out_path, "wb") as out, open(err_path, "wb") as err:
            proc = subprocess.Popen(
                list(argv),
                stdin=subprocess.DEVNULL,
                stdout=out,
                stderr=err,
                cwd=cwd,
                env=_ENV,
                start_new_session=True,
            )
            try:
                while True:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise ToolTimeout(tool, timeout)
                    try:
                        proc.wait(timeout=min(tick_seconds, remaining))
                        break
                    except subprocess.TimeoutExpired:
                        if on_tick and time.monotonic() < deadline:
                            on_tick()
            finally:
                if proc.poll() is None:
                    try:
                        os.killpg(proc.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                    proc.wait()

        stderr = _tail(err_path, _STDERR_TAIL_BYTES)
        if proc.returncode != 0:
            raise ToolFailed(tool, proc.returncode, stderr)
        stdout = "" if stdout_path else out_path.read_text(errors="replace")
        return ToolResult(stdout=stdout, stderr=stderr)


def _tail(path: Path, max_bytes: int) -> str:
    size = path.stat().st_size
    with open(path, "rb") as f:
        f.seek(max(0, size - max_bytes))
        return f.read().decode(errors="replace").strip()
