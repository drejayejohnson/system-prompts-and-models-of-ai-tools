"""Failures that are about the job run, not about the media itself."""

from __future__ import annotations


class TransientError(Exception):
    """Storage or an API was unreachable. The job is retried while attempts remain."""


class ConfigError(Exception):
    """The processor is misconfigured (bad API key). Retrying cannot help."""


class JobLost(Exception):
    """The job is no longer ours: it was failed by reconciliation or canceled.

    Work stops and nothing is written.
    """
