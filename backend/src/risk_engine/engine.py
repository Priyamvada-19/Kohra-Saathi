from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from .models import (
    ConfidenceBreakdown,
    FactorResult,
    JourneyAssessment,
    ReportedHazardInput,
    RiskWeights,
    SegmentAssessment,
    SegmentInput,
)

DEFAULT_WEIGHTS = RiskWeights()

MODEL_DISCLAIMER = (
    "Kohra Saathi risk scores use a deterministic weighted model across forecast visibility, "
    "weather, user-reported hazards, time-of-day, and regional fog climatology indicators. "
    "Scores do not predict accident probability or guarantee safe travel conditions."
)

VALID_TRAVEL_MODES = {"car", "bus", "two_wheeler", "other"}
VALID_DATA_TYPES = {
    "observed",
    "current_model_analysis",
    "forecast",
    "estimated",
    "user_reported",
    "unavailable",
}
VALID_AVAILABILITY = {"available", "partial", "unavailable"}

FOG_WEATHER_CODES = {45, 48}
PRECIP_SEVERE_CODES = {65, 67, 75, 82, 86, 95, 96, 99}
PRECIP_MODERATE_CODES = {55, 57, 63, 66, 73, 81, 85}
PRECIP_LIGHT_CODES = {51, 53, 56, 61, 71, 77, 80}


def categorize_risk(score: Optional[float]) -> str:
    if score is None:
        return "Incomplete"
    if score < 25:
        return "Low"
    if score < 45:
        return "Moderate"
    if score < 70:
        return "High"
    return "Very High"


def describe_wmo_code(code: Optional[int]) -> str:
    if code is None:
        return "Unavailable"
    if code == 0:
        return "Clear sky"
    if code == 1:
        return "Mainly clear"
    if code == 2:
        return "Partly cloudy"
    if code == 3:
        return "Overcast"
    if code == 45:
        return "Fog"
    if code == 48:
        return "Depositing rime fog"
    if 51 <= code <= 57:
        return "Drizzle"
    if 61 <= code <= 67:
        return "Rain"
    if 71 <= code <= 77:
        return "Snow"
    if 80 <= code <= 82:
        return "Rain showers"
    if code >= 95:
        return "Thunderstorm"
    return f"WMO {code}"


def _clamp(value: float, low: float = 0.0, high: float = 100.0) -> float:
    return max(low, min(high, value))


def _parse_iso(ts: Optional[str]) -> Optional[datetime]:
    if not ts:
        return None
    cleaned = ts.strip()
    if cleaned.endswith("Z"):
        cleaned = cleaned[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(cleaned)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def _ist_hour(dt: Optional[datetime]) -> Optional[int]:
    if dt is None:
        return None
    ist_minutes = (dt.hour * 60 + dt.minute + 330) % (24 * 60)
    return ist_minutes // 60


class RiskEngine:
    """Deterministic Journey Risk Intelligence & Fog Confidence Engine."""

    def __init__(
        self,
        weights: Optional[RiskWeights] = None,
        stale_threshold_minutes: float = 180.0,
    ) -> None:
        self.weights = (weights or DEFAULT_WEIGHTS).validate()
        self.stale_threshold_minutes = stale_threshold_minutes

    def _validate_segment_input(self, seg: SegmentInput) -> None:
        if not (-90.0 <= seg.latitude <= 90.0) or not (-180.0 <= seg.longitude <= 180.0):
            raise ValueError(
                f"Segment {seg.segment_index} coordinates out of range: ({seg.latitude}, {seg.longitude})"
            )
        if seg.travel_mode not in VALID_TRAVEL_MODES:
            raise ValueError(f"Unsupported travel_mode '{seg.travel_mode}'")
        if seg.data_type not in VALID_DATA_TYPES:
            raise ValueError(f"Unsupported data_type '{seg.data_type}'")
        if seg.data_availability not in VALID_AVAILABILITY:
            raise ValueError(f"Unsupported data_availability '{seg.data_availability}'")
        if seg.visibility_m is not None and seg.visibility_m < 0:
            raise ValueError("visibility_m cannot be negative.")
        if seg.humidity_pct is not None and not (0.0 <= seg.humidity_pct <= 100.0):
            raise ValueError("humidity_pct must be between 0 and 100.")
        if seg.cloud_cover_pct is not None and not (0.0 <= seg.cloud_cover_pct <= 100.0):
            raise ValueError("cloud_cover_pct must be between 0 and 100.")
        if seg.precipitation_mm is not None and seg.precipitation_mm < 0:
            raise ValueError("precipitation_mm cannot be negative.")
        if seg.wind_speed_kmh is not None and seg.wind_speed_kmh < 0:
            raise ValueError("wind_speed_kmh cannot be negative.")

    def calc_visibility_risk(self, seg: SegmentInput) -> FactorResult:
        vis_source = f"{seg.source_name} (visibility forecast)" if seg.data_type != "observed" else f"{seg.source_name} (observed visibility)"
        if seg.data_availability == "unavailable" or seg.visibility_m is None:
            return FactorResult(
                name="Visibility Risk",
                weight=self.weights.visibility,
                score=None,
                available=False,
                source=vis_source,
                explanation="Forecast/observed visibility is unavailable; missing data is never treated as zero risk.",
                inputs_used={"visibility_m": None},
            )

        vis = seg.visibility_m
        if vis < 50:
            base = 95.0 + (50.0 - vis) / 50.0 * 5.0
            band = "very dense fog (<50 m)"
        elif vis < 200:
            base = 72.0 + (200.0 - vis) / 150.0 * 23.0
            band = "dense fog (50–200 m)"
        elif vis < 500:
            base = 45.0 + (500.0 - vis) / 300.0 * 27.0
            band = "moderate fog (200–500 m)"
        elif vis < 1000:
            base = 25.0 + (1000.0 - vis) / 500.0 * 20.0
            band = "shallow fog / mist (500–1000 m)"
        elif vis < 4000:
            base = 8.0 + (4000.0 - vis) / 3000.0 * 17.0
            band = "haze / reduced visibility (1–4 km)"
        elif vis < 10000:
            base = (10000.0 - vis) / 6000.0 * 8.0
            band = "generally clear (4–10 km)"
        else:
            base = 0.0
            band = "clear (>=10 km)"

        mode_multiplier = 1.08 if seg.travel_mode == "two_wheeler" else 1.0
        score = round(_clamp(base * mode_multiplier), 1)
        source_qualifier = "observed roadside reading" if seg.data_type == "observed" else "model forecast (not roadside sensor)"
        explanation = (
            f"Visibility from {source_qualifier} is {int(round(vis))} m ({band})"
            + (" with elevated exposure for two-wheeler travel." if mode_multiplier > 1.0 else ".")
        )
        return FactorResult(
            name="Visibility Risk",
            weight=self.weights.visibility,
            score=score,
            available=True,
            source=vis_source,
            explanation=explanation,
            inputs_used={"visibility_m": vis, "travel_mode": seg.travel_mode},
        )

    def calc_weather_risk(self, seg: SegmentInput) -> FactorResult:
        weather_source = f"{seg.source_name} (temperature, humidity, wind, precipitation)"
        if seg.data_availability == "unavailable":
            return FactorResult(
                name="Weather & Condensation Risk",
                weight=self.weights.weather,
                score=None,
                available=False,
                source=weather_source,
                explanation="Meteorological data is unavailable for this segment.",
                inputs_used={},
            )

        has_any = any(
            v is not None
            for v in (
                seg.humidity_pct,
                seg.precipitation_mm,
                seg.wind_speed_kmh,
                seg.weather_code,
            )
        )
        if not has_any:
            return FactorResult(
                name="Weather & Condensation Risk",
                weight=self.weights.weather,
                score=None,
                available=False,
                source=weather_source,
                explanation="Essential weather fields (humidity, precipitation, wind, weather code) are missing.",
                inputs_used={},
            )

        components: List[float] = []
        notes: List[str] = []

        if seg.humidity_pct is not None:
            hum = seg.humidity_pct
            if hum >= 92:
                hum_score = 35.0 + (hum - 92.0) / 8.0 * 15.0
            elif hum >= 80:
                hum_score = 18.0 + (hum - 80.0) / 12.0 * 17.0
            elif hum >= 65:
                hum_score = 6.0 + (hum - 65.0) / 15.0 * 12.0
            else:
                hum_score = 0.0
            if seg.temperature_c is not None and seg.dew_point_c is not None:
                spread = seg.temperature_c - seg.dew_point_c
                if spread <= 1.5:
                    hum_score += 18.0
                    notes.append(f"near-saturation dew-point spread ({spread:.1f}°C)")
                elif spread <= 3.0:
                    hum_score += 8.0
            components.append(_clamp(hum_score, 0.0, 55.0))
            notes.append(f"humidity {hum:.0f}%")

        if seg.precipitation_mm is not None:
            p = seg.precipitation_mm
            if p >= 10.0:
                p_score = 45.0
            elif p >= 2.5:
                p_score = 22.0 + (p - 2.5) / 7.5 * 23.0
            elif p > 0.0:
                p_score = 6.0 + (p / 2.5) * 16.0
            else:
                p_score = 0.0
            if seg.travel_mode == "two_wheeler" and p > 0:
                p_score *= 1.25
            components.append(_clamp(p_score, 0.0, 50.0))
            if p > 0:
                notes.append(f"precipitation {p:.1f} mm/h")

        if seg.wind_speed_kmh is not None:
            w = seg.wind_speed_kmh
            if w <= 5.0 and (seg.humidity_pct or 0.0) >= 80.0:
                w_score = 15.0
                notes.append(f"calm wind ({w:.1f} km/h) supporting persistent fog")
            elif w >= 40.0:
                w_score = 28.0
                notes.append(f"strong wind ({w:.1f} km/h)")
            elif w >= 25.0:
                w_score = 12.0
                notes.append(f"breezy ({w:.1f} km/h)")
            else:
                w_score = 2.0
            components.append(w_score)

        code_boost = 0.0
        if seg.weather_code is not None:
            if seg.weather_code in FOG_WEATHER_CODES:
                code_boost = 22.0
                notes.append(f"WMO fog code {seg.weather_code}")
            elif seg.weather_code in PRECIP_SEVERE_CODES:
                code_boost = 28.0
                notes.append(f"severe weather code {seg.weather_code}")
            elif seg.weather_code in PRECIP_MODERATE_CODES:
                code_boost = 16.0
                notes.append(f"moderate precipitation code {seg.weather_code}")
            elif seg.weather_code in PRECIP_LIGHT_CODES:
                code_boost = 8.0

        total_weather = _clamp(sum(components) + code_boost)
        return FactorResult(
            name="Weather & Condensation Risk",
            weight=self.weights.weather,
            score=round(total_weather, 1),
            available=True,
            source=weather_source,
            explanation="Weather forecast indicates: " + (", ".join(notes) if notes else "mild meteorological conditions."),
            inputs_used={
                "temperature_c": seg.temperature_c,
                "dew_point_c": seg.dew_point_c,
                "humidity_pct": seg.humidity_pct,
                "precipitation_mm": seg.precipitation_mm,
                "wind_speed_kmh": seg.wind_speed_kmh,
                "weather_code": seg.weather_code,
            },
        )

    def calc_hazard_risk(self, seg: SegmentInput) -> FactorResult:
        hazard_source = "Kohra Saathi User-Reported Road Hazards"
        if not seg.reported_hazards:
            return FactorResult(
                name="Reported Road Hazards",
                weight=self.weights.reported_hazard,
                score=0.0,
                available=True,
                source=hazard_source,
                explanation="No active user-reported road hazards recorded within 18 km of this segment.",
                inputs_used={"hazard_count": 0},
            )

        severity_weights = {
            "low": 22.0,
            "moderate": 45.0,
            "high": 72.0,
            "critical": 92.0,
        }
        max_score = 0.0
        extra_boost = 0.0
        categories: List[str] = []
        for idx, hz in enumerate(seg.reported_hazards):
            base = severity_weights.get(hz.severity.lower(), 35.0)
            proximity_decay = 1.0 if hz.distance_km <= 5.0 else max(0.45, 1.0 - (hz.distance_km - 5.0) / 25.0)
            corroboration = min(1.15, 1.0 + max(0, hz.verified_count - 1) * 0.05)
            val = base * proximity_decay * corroboration
            if val > max_score:
                max_score = val
            if idx > 0:
                extra_boost += 6.0
            categories.append(f"{hz.category} ({hz.severity}, {hz.distance_km:.1f} km away)")

        score = round(_clamp(max_score + min(extra_boost, 18.0)), 1)
        return FactorResult(
            name="Reported Road Hazards",
            weight=self.weights.reported_hazard,
            score=score,
            available=True,
            source=hazard_source,
            explanation=f"{len(seg.reported_hazards)} active user-reported hazard(s): {', '.join(categories)}.",
            inputs_used={"hazard_count": len(seg.reported_hazards), "categories": categories},
        )

    def calc_time_env_risk(self, seg: SegmentInput) -> FactorResult:
        time_source = "IST Diurnal & Seasonal Fog Window Model"
        dt = _parse_iso(seg.estimated_arrival_iso)
        if dt is None:
            return FactorResult(
                name="Time & Environmental Risk",
                weight=self.weights.time_environment,
                score=None,
                available=False,
                source=time_source,
                explanation="Arrival/departure timestamp is unavailable for diurnal fog-window calculation.",
                inputs_used={},
            )

        hour_ist = _ist_hour(dt)
        month = dt.month
        assert hour_ist is not None

        if 4 <= hour_ist <= 8:
            time_score = 72.0
            window_desc = f"peak dawn fog window ({hour_ist:02d}:00 IST)"
        elif hour_ist in (2, 3, 9):
            time_score = 52.0
            window_desc = f"early morning / pre-dawn transition ({hour_ist:02d}:00 IST)"
        elif 21 <= hour_ist or hour_ist <= 1:
            time_score = 46.0
            window_desc = f"nighttime low-light window ({hour_ist:02d}:00 IST)"
        elif 18 <= hour_ist <= 20:
            time_score = 32.0
            window_desc = f"dusk transition ({hour_ist:02d}:00 IST)"
        else:
            time_score = 12.0
            window_desc = f"daylight dispersion window ({hour_ist:02d}:00 IST)"

        if month in (12, 1):
            season_adj = 18.0
            season_desc = "peak North/Central winter season"
        elif month in (11, 2):
            season_adj = 10.0
            season_desc = "winter shoulder season"
        else:
            season_adj = 0.0
            season_desc = "non-peak fog season"

        mode_adj = 8.0 if seg.travel_mode == "two_wheeler" else (4.0 if seg.travel_mode == "bus" else 0.0)
        score = round(_clamp(time_score + season_adj + mode_adj), 1)
        return FactorResult(
            name="Time & Environmental Risk",
            weight=self.weights.time_environment,
            score=score,
            available=True,
            source=time_source,
            explanation=f"Scheduled passage during {window_desc} in {season_desc}.",
            inputs_used={
                "hour_ist": hour_ist,
                "month": month,
                "travel_mode": seg.travel_mode,
            },
        )

    def calc_local_historical_risk(self, seg: SegmentInput) -> FactorResult:
        local_source = "India Regional Fog Climatology Baseline"
        lat, lon = seg.latitude, seg.longitude
        dt = _parse_iso(seg.estimated_arrival_iso)
        is_winter = dt.month in (11, 12, 1, 2) if dt else True

        score = 15.0
        reasons: List[str] = []

        if 24.5 <= lat <= 31.8 and 73.5 <= lon <= 88.5:
            score = 68.0 if is_winter else 24.0
            reasons.append("Indo-Gangetic plain winter radiation-fog belt")
        elif 24.0 <= lat <= 28.5 and 88.5 < lon <= 96.5:
            score = 54.0 if is_winter else 28.0
            reasons.append("Brahmaputra / Eastern valley mist corridor")
        elif lat > 31.8 or (seg.elevation_m is not None and seg.elevation_m >= 900):
            score = 58.0
            reasons.append("high-elevation / foothill valley cloud-fog terrain")
        elif 10.0 <= lat <= 20.5 and 73.0 <= lon <= 77.5:
            score = 26.0
            reasons.append("Western Ghats / Deccan morning mist zone")
        else:
            score = 16.0
            reasons.append("peninsular / coastal baseline climatology")

        return FactorResult(
            name="Regional & Climatological Indicator",
            weight=self.weights.local_historical,
            score=round(_clamp(score), 1),
            available=True,
            source=local_source,
            explanation=f"Regional indicator ({'; '.join(reasons)}). Represents geographic fog-belt climatology rather than live telemetry.",
            inputs_used={
                "latitude": round(lat, 4),
                "longitude": round(lon, 4),
                "elevation_m": seg.elevation_m,
            },
        )

    def calc_confidence(
        self,
        seg: SegmentInput,
        now_utc: Optional[datetime] = None,
    ) -> ConfidenceBreakdown:
        now = now_utc or datetime.now(timezone.utc)
        notes: List[str] = []

        # 1. Data freshness
        retrieved_dt = _parse_iso(seg.retrieved_timestamp_iso)
        source_dt = _parse_iso(seg.source_timestamp_iso)
        age_minutes: Optional[float] = None
        is_stale = False

        if retrieved_dt is not None:
            age_minutes = max(0.0, (now - retrieved_dt).total_seconds() / 60.0)
        elif source_dt is not None:
            age_minutes = max(0.0, (now - source_dt).total_seconds() / 60.0)

        if age_minutes is None:
            freshness_score = 30.0
            notes.append("Retrieval timestamp missing; data freshness cannot be verified.")
        elif age_minutes <= 30:
            freshness_score = 98.0
            notes.append(f"Freshly retrieved ({age_minutes:.0f} min ago).")
        elif age_minutes <= 90:
            freshness_score = 86.0
            notes.append(f"Retrieved {age_minutes:.0f} min ago.")
        elif age_minutes <= self.stale_threshold_minutes:
            freshness_score = 68.0
            notes.append(f"Data age is {age_minutes:.0f} min (approaching staleness threshold).")
        else:
            is_stale = True
            freshness_score = max(15.0, 55.0 - (age_minutes - self.stale_threshold_minutes) / 10.0)
            notes.append(f"Data is stale ({age_minutes:.0f} min old).")

        # 2. Source reliability
        reliability_map = {
            "observed": 95.0,
            "current_model_analysis": 82.0,
            "forecast": 76.0,
            "user_reported": 58.0,
            "estimated": 45.0,
            "unavailable": 0.0,
        }
        source_reliability_score = reliability_map.get(seg.data_type, 50.0)
        if seg.data_type == "forecast":
            notes.append("Visibility & weather rely on numerical model forecast rather than roadside visibility sensors.")
        elif seg.data_type == "estimated":
            notes.append("Based on estimated proxy data; direct forecast or sensor telemetry unavailable.")
        elif seg.data_type == "unavailable":
            notes.append("Upstream meteorological source is unavailable for this checkpoint.")

        # 3. Completeness across 8 meteorological fields
        fields = [
            seg.visibility_m,
            seg.temperature_c,
            seg.dew_point_c,
            seg.humidity_pct,
            seg.wind_speed_kmh,
            seg.precipitation_mm,
            seg.cloud_cover_pct,
            seg.weather_code,
        ]
        present_count = sum(1 for f in fields if f is not None)
        completeness_score = round((present_count / len(fields)) * 100.0, 1)
        if present_count < len(fields):
            notes.append(f"Only {present_count}/{len(fields)} meteorological variables reported.")

        # 4. Geographic / spatial coverage (grid cell proximity)
        if seg.spatial_grid_distance_km is None:
            spatial_coverage_score = 72.0
            notes.append("Weather grid offset unknown; using standard spatial coverage baseline.")
        elif seg.spatial_grid_distance_km <= 6.0:
            spatial_coverage_score = 94.0
        elif seg.spatial_grid_distance_km <= 15.0:
            spatial_coverage_score = 82.0
        else:
            spatial_coverage_score = max(35.0, 82.0 - (seg.spatial_grid_distance_km - 15.0) * 1.5)
            notes.append(f"Weather model grid center is {seg.spatial_grid_distance_km:.1f} km from route checkpoint.")

        # 5. Cross-source / physical variable agreement
        agreement_score = 84.0
        if seg.data_availability == "unavailable" or seg.visibility_m is None:
            agreement_score = 20.0
            notes.append("Cross-variable agreement cannot be verified without visibility data.")
        elif seg.humidity_pct is not None:
            if seg.visibility_m < 500 and seg.humidity_pct < 60:
                agreement_score = 52.0
                notes.append("Low forecast visibility coincides with dry humidity (<60%); smoke/haze or model spread possible.")
            elif seg.visibility_m < 1000 and seg.humidity_pct >= 80:
                agreement_score = 93.0
                notes.append("Low visibility forecast aligns physically with high relative humidity (>=80%).")
            elif seg.weather_code in FOG_WEATHER_CODES and seg.visibility_m > 4000:
                agreement_score = 58.0
                notes.append("WMO fog code conflicts with higher forecast visibility estimate.")

        overall = (
            0.25 * freshness_score
            + 0.25 * source_reliability_score
            + 0.25 * completeness_score
            + 0.15 * spatial_coverage_score
            + 0.10 * agreement_score
        )
        if seg.data_availability == "unavailable":
            overall = min(overall, 20.0)

        overall_clamped = round(_clamp(overall), 1)
        band = "High confidence" if overall_clamped >= 75 else ("Moderate confidence" if overall_clamped >= 50 else "Low confidence")
        summary = f"{band} ({overall_clamped}/100): {notes[0] if notes else 'Complete forecast inputs.'}"

        return ConfidenceBreakdown(
            overall_confidence=overall_clamped,
            freshness_score=round(freshness_score, 1),
            source_reliability_score=round(source_reliability_score, 1),
            completeness_score=round(completeness_score, 1),
            spatial_coverage_score=round(spatial_coverage_score, 1),
            source_agreement_score=round(agreement_score, 1),
            is_stale=is_stale,
            age_minutes=round(age_minutes, 1) if age_minutes is not None else None,
            summary=summary,
            notes=notes,
        )

    def assess_segment(
        self,
        seg: SegmentInput,
        now_utc: Optional[datetime] = None,
    ) -> SegmentAssessment:
        self._validate_segment_input(seg)

        f_vis = self.calc_visibility_risk(seg)
        f_weather = self.calc_weather_risk(seg)
        f_hazard = self.calc_hazard_risk(seg)
        f_time = self.calc_time_env_risk(seg)
        f_local = self.calc_local_historical_risk(seg)

        factors = {
            "visibility": f_vis,
            "weather": f_weather,
            "reported_hazard": f_hazard,
            "time_environment": f_time,
            "local_historical": f_local,
        }

        confidence = self.calc_confidence(seg, now_utc=now_utc)

        missing_essential: List[str] = []
        if not f_vis.available:
            missing_essential.append("visibility_m")
        if not f_weather.available:
            missing_essential.append("weather_fields")
        if not f_time.available:
            missing_essential.append("estimated_arrival_iso")

        if seg.data_availability == "unavailable" or not f_vis.available or not f_weather.available or not f_time.available:
            assessment_status = "incomplete"
            risk_score = None
            risk_category = "Incomplete"
            data_status = "Unavailable" if seg.data_availability == "unavailable" else "Incomplete meteorological data"
        else:
            assessment_status = "complete"
            assert f_vis.score is not None and f_weather.score is not None and f_hazard.score is not None
            assert f_time.score is not None and f_local.score is not None
            raw_score = (
                self.weights.visibility * f_vis.score
                + self.weights.weather * f_weather.score
                + self.weights.reported_hazard * f_hazard.score
                + self.weights.time_environment * f_time.score
                + self.weights.local_historical * f_local.score
            )
            risk_score = round(_clamp(raw_score), 1)
            risk_category = categorize_risk(risk_score)
            if seg.data_type == "observed":
                data_status = "Observed (Stale)" if confidence.is_stale else "Observed"
            elif seg.data_type in ("forecast", "current_model_analysis"):
                data_status = "Forecast-supported (Stale)" if confidence.is_stale else "Forecast-supported"
            else:
                data_status = f"{seg.data_type.replace('_', ' ').title()}" + (" (Stale)" if confidence.is_stale else "")

        highlights: List[str] = []
        sorted_factors = sorted(
            [f for f in factors.values() if f.available and f.score is not None],
            key=lambda x: (x.score or 0.0) * x.weight,
            reverse=True,
        )
        for fac in sorted_factors[:3]:
            if (fac.score or 0.0) >= 20.0:
                highlights.append(f"{fac.name}: {fac.score:.0f}/100")
        if missing_essential:
            highlights.append(f"Missing essential inputs: {', '.join(missing_essential)}")

        weather_desc = seg.weather_description or describe_wmo_code(seg.weather_code)

        return SegmentAssessment(
            segment_index=seg.segment_index,
            label=seg.label,
            latitude=seg.latitude,
            longitude=seg.longitude,
            distance_from_start_km=round(seg.distance_from_start_km, 1),
            estimated_arrival_iso=seg.estimated_arrival_iso,
            assessment_status=assessment_status,
            risk_score=risk_score,
            risk_category=risk_category,
            confidence=confidence,
            data_status=data_status,
            is_stale=confidence.is_stale,
            source_name=seg.source_name,
            data_type=seg.data_type,
            source_timestamp_iso=seg.source_timestamp_iso,
            retrieved_timestamp_iso=seg.retrieved_timestamp_iso,
            weather_description=weather_desc,
            factors=factors,
            missing_essential_fields=missing_essential,
            contributing_highlights=highlights,
        )

    def assess_journey(
        self,
        segments: List[SegmentInput],
        now_utc: Optional[datetime] = None,
    ) -> JourneyAssessment:
        if not segments:
            raise ValueError("At least one route segment is required for assessment.")

        now = now_utc or datetime.now(timezone.utc)
        assessed = [self.assess_segment(seg, now_utc=now) for seg in segments]

        complete_segs = [s for s in assessed if s.assessment_status == "complete" and s.risk_score is not None]
        incomplete_count = len(assessed) - len(complete_segs)

        highest_seg: Optional[SegmentAssessment] = None
        if not complete_segs or (incomplete_count / len(assessed)) > 0.5:
            route_status = "incomplete"
            route_risk: Optional[float] = None
            route_category = "Incomplete"
            highest_idx: Optional[int] = None
        else:
            route_status = "partial" if incomplete_count > 0 else "complete"
            scores = [s.risk_score for s in complete_segs if s.risk_score is not None]
            peak_score = max(scores)
            mean_score = sum(scores) / len(scores)
            route_risk = round(_clamp(0.60 * peak_score + 0.40 * mean_score), 1)
            route_category = categorize_risk(route_risk)
            highest_seg = max(complete_segs, key=lambda s: s.risk_score or -1.0)
            highest_idx = highest_seg.segment_index

        highest_summary: Optional[Dict[str, Any]] = None
        if highest_seg is not None:
            top_drivers = sorted(
                [f for f in highest_seg.factors.values() if f.available and f.score is not None],
                key=lambda x: (x.score or 0.0) * x.weight,
                reverse=True,
            )[:3]
            highest_summary = {
                "segment_index": highest_seg.segment_index,
                "label": highest_seg.label,
                "distance_from_start_km": highest_seg.distance_from_start_km,
                "estimated_arrival_iso": highest_seg.estimated_arrival_iso,
                "risk_score": highest_seg.risk_score,
                "risk_category": highest_seg.risk_category,
                "confidence_score": highest_seg.confidence.overall_confidence,
                "forecast_visibility_m": highest_seg.factors["visibility"].inputs_used.get("visibility_m"),
                "weather_description": highest_seg.weather_description,
                "primary_drivers": [
                    {
                        "name": f.name,
                        "score": f.score,
                        "weight": f.weight,
                        "explanation": f.explanation,
                        "source": f.source,
                    }
                    for f in top_drivers
                ],
            }

        avg_conf = round(sum(s.confidence.overall_confidence for s in assessed) / len(assessed), 1)

        # Deduplicate confidence reasons across segments for route-level transparency
        reason_pool: List[str] = []
        seen_reasons = set()
        for s in assessed:
            for note in s.confidence.notes:
                if note not in seen_reasons:
                    seen_reasons.add(note)
                    reason_pool.append(note)
        if incomplete_count > 0:
            reason_pool.insert(
                0,
                f"{incomplete_count} of {len(assessed)} route segments lack essential visibility or weather fields.",
            )

        any_stale = any(s.is_stale for s in assessed)
        if route_status == "incomplete":
            data_status = "Unavailable / Incomplete"
        elif route_status == "partial":
            data_status = f"Partial forecast coverage ({len(complete_segs)}/{len(assessed)} segments complete)"
        elif any_stale:
            data_status = "Forecast-supported (Includes stale segments)"
        elif all(s.data_type == "observed" for s in complete_segs):
            data_status = "Observed"
        else:
            data_status = "Forecast-supported"

        summary_factors: Dict[str, Optional[float]] = {}
        for key in ("visibility", "weather", "reported_hazard", "time_environment", "local_historical"):
            vals = [s.factors[key].score for s in assessed if s.factors[key].available and s.factors[key].score is not None]
            summary_factors[key] = round(sum(vals) / len(vals), 1) if vals else None

        retrieval_times = [s.retrieved_timestamp_iso for s in assessed if s.retrieved_timestamp_iso]
        last_updated = max(retrieval_times) if retrieval_times else now.isoformat()

        return JourneyAssessment(
            assessment_status=route_status,
            risk_score=route_risk,
            risk_category=route_category,
            confidence_score=avg_conf,
            confidence_reasons=reason_pool[:5],
            data_status=data_status,
            last_updated_iso=last_updated,
            weights_used=self.weights.to_dict(),
            model_disclaimer=MODEL_DISCLAIMER,
            segments=assessed,
            highest_risk_segment_index=highest_idx,
            highest_risk_segment_summary=highest_summary,
            incomplete_segment_count=incomplete_count,
            total_segment_count=len(assessed),
            summary_factors=summary_factors,
        )


def parse_segment_from_dict(raw: Dict[str, Any]) -> SegmentInput:
    hazards = [
        ReportedHazardInput(
            category=str(h.get("category", "Hazard")),
            severity=str(h.get("severity", "moderate")),
            distance_km=float(h.get("distance_km", 0.0)),
            reported_at_iso=h.get("reported_at_iso"),
            verified_count=int(h.get("verified_count", 1)),
        )
        for h in (raw.get("reported_hazards") or [])
    ]
    return SegmentInput(
        segment_index=int(raw["segment_index"]),
        latitude=float(raw["latitude"]),
        longitude=float(raw["longitude"]),
        label=str(raw.get("label", f"Segment {raw['segment_index']}")),
        travel_mode=str(raw.get("travel_mode", "car")),
        estimated_arrival_iso=str(raw.get("estimated_arrival_iso", "")),
        distance_from_start_km=float(raw.get("distance_from_start_km", 0.0)),
        visibility_m=float(raw["visibility_m"]) if raw.get("visibility_m") is not None else None,
        temperature_c=float(raw["temperature_c"]) if raw.get("temperature_c") is not None else None,
        dew_point_c=float(raw["dew_point_c"]) if raw.get("dew_point_c") is not None else None,
        humidity_pct=float(raw["humidity_pct"]) if raw.get("humidity_pct") is not None else None,
        wind_speed_kmh=float(raw["wind_speed_kmh"]) if raw.get("wind_speed_kmh") is not None else None,
        precipitation_mm=float(raw["precipitation_mm"]) if raw.get("precipitation_mm") is not None else None,
        cloud_cover_pct=float(raw["cloud_cover_pct"]) if raw.get("cloud_cover_pct") is not None else None,
        weather_code=int(raw["weather_code"]) if raw.get("weather_code") is not None else None,
        weather_description=raw.get("weather_description"),
        source_name=str(raw.get("source_name", "Open-Meteo Forecast API")),
        data_type=str(raw.get("data_type", "forecast")),
        data_availability=str(raw.get("data_availability", "available")),
        source_timestamp_iso=raw.get("source_timestamp_iso"),
        retrieved_timestamp_iso=raw.get("retrieved_timestamp_iso"),
        spatial_grid_distance_km=float(raw["spatial_grid_distance_km"])
        if raw.get("spatial_grid_distance_km") is not None
        else None,
        reported_hazards=hazards,
        elevation_m=float(raw["elevation_m"]) if raw.get("elevation_m") is not None else None,
    )
