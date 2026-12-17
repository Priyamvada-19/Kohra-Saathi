import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.src.risk_engine.engine import RiskEngine, categorize_risk
from backend.src.risk_engine.models import ReportedHazardInput, RiskWeights, SegmentInput


class TestRiskEngine(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = RiskEngine()
        self.now = datetime(2026, 12, 17, 1, 0, tzinfo=timezone.utc)  # 06:30 IST
        self.fresh_ts = (self.now - timedelta(minutes=10)).isoformat()

    def test_risk_categories_boundaries(self) -> None:
        self.assertEqual(categorize_risk(0), "Low")
        self.assertEqual(categorize_risk(24.9), "Low")
        self.assertEqual(categorize_risk(25.0), "Moderate")
        self.assertEqual(categorize_risk(44.9), "Moderate")
        self.assertEqual(categorize_risk(45.0), "High")
        self.assertEqual(categorize_risk(69.9), "High")
        self.assertEqual(categorize_risk(70.0), "Very High")
        self.assertEqual(categorize_risk(None), "Incomplete")

    def test_dense_fog_morning_indo_gangetic_high_or_very_high(self) -> None:
        seg = SegmentInput(
            segment_index=0,
            latitude=27.1767,
            longitude=78.0081,
            label="Agra Expressway km 120",
            travel_mode="car",
            estimated_arrival_iso=self.now.isoformat(),  # 06:30 IST in Dec
            visibility_m=90.0,
            temperature_c=7.2,
            dew_point_c=6.8,
            humidity_pct=97.0,
            wind_speed_kmh=3.0,
            precipitation_mm=0.0,
            cloud_cover_pct=85.0,
            weather_code=45,
            data_type="forecast",
            data_availability="available",
            source_timestamp_iso=self.now.isoformat(),
            retrieved_timestamp_iso=self.fresh_ts,
            reported_hazards=[
                ReportedHazardInput(category="Dense Fog", severity="high", distance_km=1.2)
            ],
        )
        res = self.engine.assess_segment(seg, now_utc=self.now)
        self.assertEqual(res.assessment_status, "complete")
        self.assertIsNotNone(res.risk_score)
        self.assertGreaterEqual(res.risk_score or 0, 70.0)
        self.assertEqual(res.risk_category, "Very High")
        self.assertFalse(res.is_stale)
        self.assertGreater(res.confidence.overall_confidence, 70.0)

    def test_clear_daytime_peninsular_low_risk(self) -> None:
        daytime_utc = datetime(2026, 12, 17, 7, 30, tzinfo=timezone.utc)  # 13:00 IST
        seg = SegmentInput(
            segment_index=0,
            latitude=12.9716,
            longitude=77.5946,
            label="Bengaluru Outer Ring",
            travel_mode="car",
            estimated_arrival_iso=daytime_utc.isoformat(),
            visibility_m=15000.0,
            temperature_c=25.0,
            dew_point_c=11.0,
            humidity_pct=42.0,
            wind_speed_kmh=12.0,
            precipitation_mm=0.0,
            cloud_cover_pct=15.0,
            weather_code=1,
            data_type="forecast",
            data_availability="available",
            source_timestamp_iso=daytime_utc.isoformat(),
            retrieved_timestamp_iso=(daytime_utc - timedelta(minutes=5)).isoformat(),
        )
        res = self.engine.assess_segment(seg, now_utc=daytime_utc)
        self.assertEqual(res.assessment_status, "complete")
        self.assertLess(res.risk_score or 100, 25.0)
        self.assertEqual(res.risk_category, "Low")

    def test_missing_visibility_returns_incomplete_never_zero(self) -> None:
        seg = SegmentInput(
            segment_index=0,
            latitude=28.6139,
            longitude=77.2090,
            label="Delhi NCR",
            estimated_arrival_iso=self.now.isoformat(),
            visibility_m=None,
            humidity_pct=88.0,
            wind_speed_kmh=4.0,
            precipitation_mm=0.0,
            weather_code=45,
            data_type="forecast",
            data_availability="partial",
            retrieved_timestamp_iso=self.fresh_ts,
        )
        res = self.engine.assess_segment(seg, now_utc=self.now)
        self.assertEqual(res.assessment_status, "incomplete")
        self.assertIsNone(res.risk_score)
        self.assertEqual(res.risk_category, "Incomplete")
        self.assertIn("visibility_m", res.missing_essential_fields)
        self.assertIsNone(res.factors["visibility"].score)

    def test_unavailable_data_produces_incomplete_journey(self) -> None:
        segs = [
            SegmentInput(
                segment_index=0,
                latitude=26.8467,
                longitude=80.9462,
                label="Lucknow",
                estimated_arrival_iso=self.now.isoformat(),
                data_type="unavailable",
                data_availability="unavailable",
            ),
            SegmentInput(
                segment_index=1,
                latitude=26.4499,
                longitude=80.3319,
                label="Kanpur",
                estimated_arrival_iso=self.now.isoformat(),
                data_type="unavailable",
                data_availability="unavailable",
            ),
        ]
        journey = self.engine.assess_journey(segs, now_utc=self.now)
        self.assertEqual(journey.assessment_status, "incomplete")
        self.assertIsNone(journey.risk_score)
        self.assertEqual(journey.risk_category, "Incomplete")

    def test_stale_data_flagged_and_penalizes_confidence(self) -> None:
        stale_ts = (self.now - timedelta(hours=6)).isoformat()
        seg = SegmentInput(
            segment_index=0,
            latitude=28.6139,
            longitude=77.2090,
            label="Delhi",
            estimated_arrival_iso=self.now.isoformat(),
            visibility_m=400.0,
            humidity_pct=90.0,
            wind_speed_kmh=4.0,
            precipitation_mm=0.0,
            weather_code=45,
            data_type="forecast",
            data_availability="available",
            source_timestamp_iso=self.now.isoformat(),
            retrieved_timestamp_iso=stale_ts,
        )
        res = self.engine.assess_segment(seg, now_utc=self.now)
        self.assertTrue(res.is_stale)
        self.assertIn("Stale", res.data_status)
        self.assertLess(res.confidence.freshness_score, 50.0)

    def test_configurable_weights_and_validation(self) -> None:
        custom = RiskEngine(
            weights=RiskWeights(
                visibility=0.50,
                weather=0.20,
                reported_hazard=0.10,
                time_environment=0.10,
                local_historical=0.10,
            )
        )
        self.assertAlmostEqual(custom.weights.visibility, 0.50)
        with self.assertRaises(ValueError):
            RiskWeights(visibility=-0.1).validate()
        with self.assertRaises(ValueError):
            self.engine.assess_segment(
                SegmentInput(
                    segment_index=0,
                    latitude=120.0,
                    longitude=77.0,
                    label="Invalid",
                )
            )

    def test_every_factor_has_explanation_and_source(self) -> None:
        seg = SegmentInput(
            segment_index=0,
            latitude=28.6139,
            longitude=77.2090,
            label="New Delhi",
            estimated_arrival_iso=self.now.isoformat(),
            visibility_m=320.0,
            temperature_c=9.0,
            dew_point_c=8.2,
            humidity_pct=94.0,
            wind_speed_kmh=4.0,
            precipitation_mm=0.0,
            cloud_cover_pct=80.0,
            weather_code=45,
            weather_description="Fog",
            source_name="Open-Meteo Forecast API",
            data_type="forecast",
            data_availability="available",
            source_timestamp_iso=self.now.isoformat(),
            retrieved_timestamp_iso=self.fresh_ts,
            spatial_grid_distance_km=2.5,
        )
        res = self.engine.assess_segment(seg, now_utc=self.now)
        self.assertEqual(res.weather_description, "Fog")
        self.assertTrue(res.confidence.summary)
        for key, fac in res.factors.items():
            self.assertTrue(fac.explanation, f"Missing explanation for {key}")
            self.assertTrue(fac.source, f"Missing source for {key}")

    def test_journey_highest_risk_segment_summary_and_confidence_decoupling(self) -> None:
        clear_seg = SegmentInput(
            segment_index=0,
            latitude=26.9124,
            longitude=75.7873,
            label="Jaipur",
            distance_from_start_km=0.0,
            estimated_arrival_iso=datetime(2026, 12, 17, 7, 30, tzinfo=timezone.utc).isoformat(),
            visibility_m=12000.0,
            temperature_c=20.0,
            dew_point_c=8.0,
            humidity_pct=45.0,
            wind_speed_kmh=10.0,
            precipitation_mm=0.0,
            cloud_cover_pct=10.0,
            weather_code=0,
            weather_description="Clear sky",
            data_type="forecast",
            data_availability="available",
            source_timestamp_iso=datetime(2026, 12, 17, 7, 30, tzinfo=timezone.utc).isoformat(),
            retrieved_timestamp_iso=self.fresh_ts,
            spatial_grid_distance_km=1.5,
        )
        fog_stale_seg = SegmentInput(
            segment_index=1,
            latitude=27.1767,
            longitude=78.0081,
            label="Agra Corridor",
            distance_from_start_km=240.0,
            estimated_arrival_iso=self.now.isoformat(),
            visibility_m=80.0,
            temperature_c=6.5,
            dew_point_c=None,
            humidity_pct=98.0,
            wind_speed_kmh=2.0,
            precipitation_mm=0.0,
            cloud_cover_pct=None,
            weather_code=45,
            weather_description="Fog",
            data_type="forecast",
            data_availability="available",
            source_timestamp_iso=self.now.isoformat(),
            retrieved_timestamp_iso=(self.now - timedelta(hours=5)).isoformat(),
            spatial_grid_distance_km=19.0,
        )
        journey = self.engine.assess_journey([clear_seg, fog_stale_seg], now_utc=self.now)
        self.assertEqual(journey.highest_risk_segment_index, 1)
        self.assertIsNotNone(journey.highest_risk_segment_summary)
        assert journey.highest_risk_segment_summary is not None
        self.assertEqual(journey.highest_risk_segment_summary["label"], "Agra Corridor")
        self.assertGreaterEqual(journey.highest_risk_segment_summary["risk_score"], 60.0)
        self.assertEqual(journey.highest_risk_segment_summary["weather_description"], "Fog")
        self.assertTrue(len(journey.highest_risk_segment_summary["primary_drivers"]) >= 1)
        self.assertTrue(len(journey.confidence_reasons) >= 1)
        # High risk at Agra Corridor should still reflect lowered confidence due to 5h staleness, partial fields & 19km grid offset
        self.assertLess(journey.segments[1].confidence.overall_confidence, 70.0)
        self.assertLess(journey.segments[1].confidence.overall_confidence, journey.segments[0].confidence.overall_confidence)
        # Clear segment should remain low risk with high confidence
        self.assertEqual(journey.segments[0].risk_category, "Low")
        self.assertGreater(journey.segments[0].confidence.overall_confidence, 85.0)


if __name__ == "__main__":
    unittest.main()
