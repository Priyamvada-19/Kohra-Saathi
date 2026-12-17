"""AWS Lambda entrypoint for Kohra Saathi Risk Assessment & Scheduled Monitoring.

Deployable via AWS SAM / API Gateway HTTP API and Amazon EventBridge schedules.
Uses boto3 when running in AWS Lambda; preserves strict user isolation via Cognito JWT claims.
"""

from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from typing import Any, Dict

from backend.src.risk_engine.engine import RiskEngine, parse_segment_from_dict


def handler(event: Dict[str, Any], context: Any) -> Dict[str, Any]:
    """Unified AWS Lambda handler for risk assessment and scheduled EventBridge monitoring."""
    # 1. EventBridge scheduled monitoring trigger
    if event.get("source") == "aws.events" or event.get("detail-type") == "Scheduled Event":
        return _handle_scheduled_monitoring(event)

    # 2. API Gateway HTTP API v2 request
    route_key = event.get("routeKey", "")
    claims = (
        event.get("requestContext", {})
        .get("authorizer", {})
        .get("jwt", {})
        .get("claims", {})
    )
    user_id = claims.get("sub")

    if route_key == "GET /health":
        return _json_response(200, {"status": "ok", "service": "kohra-saathi-lambda", "timestamp": datetime.now(timezone.utc).isoformat()})

    if not user_id and route_key != "GET /health":
        return _json_response(401, {"error": "Unauthorized: Cognito JWT claim 'sub' is required."})

    if route_key == "POST /assess":
        try:
            body = json.loads(event.get("body") or "{}")
            segments = [parse_segment_from_dict(s) for s in body.get("segments", [])]
            engine = RiskEngine()
            assessment = engine.assess_journey(segments)
            return _json_response(200, assessment.to_dict())
        except Exception as exc:
            return _json_response(400, {"error": str(exc)})

    return _json_response(404, {"error": f"Route not implemented in Lambda shim: {route_key}"})


def _handle_scheduled_monitoring(event: Dict[str, Any]) -> Dict[str, Any]:
    """Placeholder hook invoking DynamoDB monitored journeys + Open-Meteo + SNS when deployed to AWS."""
    journeys_table = os.environ.get("AWS_DYNAMODB_JOURNEYS_TABLE", "")
    sns_topic = os.environ.get("AWS_SNS_TOPIC_ARN", "")
    return {
        "statusCode": 200,
        "body": json.dumps(
            {
                "checkedAt": datetime.now(timezone.utc).isoformat(),
                "journeysTableConfigured": bool(journeys_table),
                "snsTopicConfigured": bool(sns_topic),
            }
        ),
    }


def _json_response(status_code: int, payload: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "statusCode": status_code,
        "headers": {"Content-Type": "application/json"},
        "body": json.dumps(payload),
    }
