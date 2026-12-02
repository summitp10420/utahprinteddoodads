"""Result types. Shapes match SCHEMA.md filter_results / filter_findings."""
from __future__ import annotations

from dataclasses import asdict, dataclass, field

from . import codes


@dataclass
class Finding:
    code: str
    message: str  # shown to the customer
    details: dict = field(default_factory=dict)

    @property
    def severity(self) -> str:
        return codes.SEVERITY[self.code]

    @property
    def requires_acceptance(self) -> bool:
        return self.severity == codes.WARN

    def to_dict(self) -> dict:
        return {"code": self.code, "severity": self.severity, "message": self.message,
                "details": self.details, "requires_acceptance": self.requires_acceptance}


@dataclass
class FilterResult:
    outcome: str  # pass / warn / reject (filter_outcome enum)
    findings: list[Finding]
    metrics: dict
    filter_version: str
    duration_ms: int

    def codes(self) -> list[str]:
        return [f.code for f in self.findings]

    def to_dict(self) -> dict:
        d = asdict(self)
        d["findings"] = [f.to_dict() for f in self.findings]
        return d


def outcome_of(findings: list[Finding]) -> str:
    sev = {f.severity for f in findings}
    if codes.REJECT in sev:
        return "reject"
    if codes.WARN in sev:
        return "warn"
    return "pass"
