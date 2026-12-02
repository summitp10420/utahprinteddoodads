"""Intake filter: decide PASS / WARN / REJECT for an uploaded model, with reasons.

Pure library: no Supabase or network access. See PLAN.md section 5.

    from intake import analyze_file, FilterConfig
    result = analyze_file("part.stl")
    result.outcome, result.codes(), result.metrics
"""
from . import codes
from .analyze import DEFAULT_MATERIALS, FILTER_VERSION, analyze_file
from .config import FilterConfig
from .result import FilterResult, Finding

__all__ = ["analyze_file", "FilterConfig", "FilterResult", "Finding", "codes", "FILTER_VERSION",
           "DEFAULT_MATERIALS"]
