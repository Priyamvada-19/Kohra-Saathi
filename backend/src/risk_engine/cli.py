from __future__ import annotations

import json
import sys
from pathlib import Path

# Allow running both as `python3 -m backend.src.risk_engine.cli` and direct script
ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.src.risk_engine.engine import RiskEngine, parse_segment_from_dict
from backend.src.risk_engine.models import RiskWeights


def main() -> int:
    try:
        raw_text = sys.stdin.read()
        payload = json.loads(raw_text)
        weights_cfg = payload.get("weights")
        weights = (
            RiskWeights(
                visibility=float(weights_cfg.get("visibility", 0.35)),
                weather=float(weights_cfg.get("weather", 0.20)),
                reported_hazard=float(weights_cfg.get("reported_hazard", 0.20)),
                time_environment=float(weights_cfg.get("time_environment", 0.10)),
                local_historical=float(weights_cfg.get("local_historical", 0.15)),
            )
            if weights_cfg
            else RiskWeights()
        )
        engine = RiskEngine(weights=weights)
        segments = [parse_segment_from_dict(s) for s in payload.get("segments", [])]
        result = engine.assess_journey(segments)
        sys.stdout.write(json.dumps(result.to_dict()))
        return 0
    except Exception as exc:
        sys.stderr.write(json.dumps({"error": str(exc)}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
