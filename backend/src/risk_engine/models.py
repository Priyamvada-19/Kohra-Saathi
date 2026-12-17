from __future__ import annotations

from dataclasses import dataclass, field, asdict
from typing import Any, Dict, List, Optional


@dataclass(frozen=True)
class RiskWeights:
    visibility: float = 0.35
    weather: float = 0.20
    reported_hazard: float = 0.20
    time_environment: float = 0.10
    local_historical: float = 0.15

    def validate(self) -> "RiskWeights":
        values = [
            self.visibility,
            self.weather,
            self.reported_hazard,
            self.time_environment,
            self.local_historical,
        ]
        if any(v < 0 for v in values):
            raise ValueError("All risk weights must be non-negative.")
        total = sum(values)
        if total <= 0:
            raise ValueError("Sum of risk weights must be greater than zero.")
        if abs(total - 1.0) > 1e-6:
            return RiskWeights(
                visibility=self.visibility / total,
                weather=self.weather / total,
                reported_hazard=self.reported_hazard / total,
                time_environment=self.time_environment / total,
                local_historical=self.local_historical / total,
            )
        return self

    def to_dict(self) -> Dict[str, float]:
        return asdict(self)


@dataclass
class ReportedHazardInput:
    category: str
    severity: str  # "low" | "moderate" | "high" | "critical"
    distance_km: float = 0.0
    reported_at_iso: Optional[str] = None
    verified_count: int = 1


@dataclass
class SegmentInput:
    segment_index: int
    latitude: float
    longitude: float
    label: str
    travel_mode: str = "car"  # "car" | "bus" | "two_wheeler" | "other"
    estimated_arrival_iso: str = ""
    distance_from_start_km: float = 0.0
    # Weather & visibility fields (None means missing/unavailable)
    visibility_m: Optional[float] = None
    temperature_c: Optional[float] = None
    dew_point_c: Optional[float] = None
    humidity_pct: Optional[float] = None
    wind_speed_kmh: Optional[float] = None
    precipitation_mm: Optional[float] = None
    cloud_cover_pct: Optional[float] = None
    weather_code: Optional[int] = None
    weather_description: Optional[str] = None
    # Provenance & freshness metadata
    source_name: str = "Open-Meteo Forecast API"
    data_type: str = "forecast"  # "observed" | "current_model_analysis" | "forecast" | "estimated" | "user_reported" | "unavailable"
    data_availability: str = "available"  # "available" | "partial" | "unavailable"
    source_timestamp_iso: Optional[str] = None
    retrieved_timestamp_iso: Optional[str] = None
    spatial_grid_distance_km: Optional[float] = None
    # Reported hazards near this segment
    reported_hazards: List[ReportedHazardInput] = field(default_factory=list)
    # Optional elevation in meters (for valley/hill corridor context)
    elevation_m: Optional[float] = None


@dataclass
class FactorResult:
    name: str
    weight: float
    score: Optional[float]
    available: bool
    source: str
    explanation: str
    inputs_used: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass
class ConfidenceBreakdown:
    overall_confidence: float
    freshness_score: float
    source_reliability_score: float
    completeness_score: float
    spatial_coverage_score: float
    source_agreement_score: float
    is_stale: bool
    age_minutes: Optional[float]
    summary: str = ""
    notes: List[str] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass
class SegmentAssessment:
    segment_index: int
    label: str
    latitude: float
    longitude: float
    distance_from_start_km: float
    estimated_arrival_iso: str
    assessment_status: str  # "complete" | "incomplete"
    risk_score: Optional[float]
    risk_category: str  # "Low" | "Moderate" | "High" | "Very High" | "Incomplete"
    confidence: ConfidenceBreakdown
    data_status: str
    is_stale: bool
    source_name: str
    data_type: str
    source_timestamp_iso: Optional[str]
    retrieved_timestamp_iso: Optional[str]
    weather_description: str
    factors: Dict[str, FactorResult]
    missing_essential_fields: List[str]
    contributing_highlights: List[str]

    def to_dict(self) -> Dict[str, Any]:
        return {
            "segment_index": self.segment_index,
            "label": self.label,
            "latitude": self.latitude,
            "longitude": self.longitude,
            "distance_from_start_km": self.distance_from_start_km,
            "estimated_arrival_iso": self.estimated_arrival_iso,
            "assessment_status": self.assessment_status,
            "risk_score": self.risk_score,
            "risk_category": self.risk_category,
            "confidence": self.confidence.to_dict(),
            "data_status": self.data_status,
            "is_stale": self.is_stale,
            "source_name": self.source_name,
            "data_type": self.data_type,
            "source_timestamp_iso": self.source_timestamp_iso,
            "retrieved_timestamp_iso": self.retrieved_timestamp_iso,
            "weather_description": self.weather_description,
            "factors": {k: v.to_dict() for k, v in self.factors.items()},
            "missing_essential_fields": self.missing_essential_fields,
            "contributing_highlights": self.contributing_highlights,
        }


@dataclass
class JourneyAssessment:
    assessment_status: str  # "complete" | "partial" | "incomplete"
    risk_score: Optional[float]
    risk_category: str
    confidence_score: float
    confidence_reasons: List[str]
    data_status: str
    last_updated_iso: str
    weights_used: Dict[str, float]
    model_disclaimer: str
    segments: List[SegmentAssessment]
    highest_risk_segment_index: Optional[int]
    highest_risk_segment_summary: Optional[Dict[str, Any]]
    incomplete_segment_count: int
    total_segment_count: int
    summary_factors: Dict[str, Optional[float]]

    def to_dict(self) -> Dict[str, Any]:
        return {
            "assessment_status": self.assessment_status,
            "risk_score": self.risk_score,
            "risk_category": self.risk_category,
            "confidence_score": self.confidence_score,
            "confidence_reasons": self.confidence_reasons,
            "data_status": self.data_status,
            "last_updated_iso": self.last_updated_iso,
            "weights_used": self.weights_used,
            "model_disclaimer": self.model_disclaimer,
            "segments": [s.to_dict() for s in self.segments],
            "highest_risk_segment_index": self.highest_risk_segment_index,
            "highest_risk_segment_summary": self.highest_risk_segment_summary,
            "incomplete_segment_count": self.incomplete_segment_count,
            "total_segment_count": self.total_segment_count,
            "summary_factors": self.summary_factors,
        }
