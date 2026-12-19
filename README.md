# KOHRA SAATHI (कोहरा साथी)

**"Every journey, a little safer." — "हर सफ़र, थोड़ा और सुरक्षित।"**

Kohra Saathi is a full-stack winter journey risk intelligence and travel safety platform built for road travel across all Indian states and union territories.

## Key Capabilities

- **Pan-India Location Search**: Search cities, towns, villages, districts, and PIN codes across India via Open-Meteo Geocoding with OpenStreetMap Nominatim fallback.
- **Real Routing & Segment Sampling**: Calculates drivable routes and samples intermediate route checkpoints via configurable routing providers (Google Routes API, OpenRouteService, or OSRM).
- **Real Weather & Visibility Forecasts**: Retrieves segment-aligned hourly forecasts and model analysis from Open-Meteo with explicit source, data-type, and retrieval timestamps.
- **Deterministic Python Risk Engine**: Computes `R = 0.35V + 0.20W + 0.20H + 0.10T + 0.15L` alongside an independent 5-dimension **Fog Confidence Index**. Missing essential data never receives zero risk and returns an explicit `Incomplete` assessment.
- **Interactive Route & Hazard Map**: Leaflet + OpenStreetMap-compatible map displaying route geometry, segment risk markers, and user-reported road hazards.
- **What-If Departure Simulator**: Compares original and alternative departure windows across the route against actual hourly forecasts.
- **Gemini AI Travel Advisor**: Server-side `@google/genai` (`gemini-3.5-flash-lite`) integration translating deterministic risk-engine outputs into practical multilingual guidance without overriding scores or fabricating telemetry.
- **Multilingual & Email OTP Authentication**: Supports 10 Indian/English UI languages (`en`, `hi`, `or`, `bn`, `ta`, `te`, `mr`, `gu`, `kn`, `ml`) and custom `scrypt` + HMAC JWT authentication with Resend 6-digit signup verification and password-reset OTPs.
- **Smart Alerts & Monitoring**: Configurable risk thresholds, deduplicated alerts, and local periodic monitoring.

## Project Structure

```text
kohra-saathi/
  src/                        # React + TypeScript SPA frontend (10 locales, Leaflet map, Auth, Dashboard)
    components/               # LocationAutocomplete, RouteMap, RiskAssessmentPanel, Timeline, Simulator, Advisor
    i18n/                     # 10-language dictionaries and formatting helpers
    pages/                    # LandingPage, AuthPage, DashboardApp
    services/                 # Bearer API client supporting VITE_API_BASE_URL
    types/                    # Shared TypeScript interfaces
    utils/                    # Risk color palette & IST formatters
  backend/
    src/
      risk_engine/            # Deterministic Python risk & confidence engine (models.py, engine.py, cli.py)
      handlers/               # Scheduled EventBridge monitor entrypoint (monitorLambda.ts)
      server/                 # Express async DataStore (SQLite + DynamoDB), SSM secrets, scrypt/HMAC auth, monitoring
    tests/                    # Python unit tests & backend integration suites (Phases 1-6C)
  infrastructure/             # AWS SAM template (ap-south-1) & IaC validation script (not deployed)
  docs/                       # Architecture & AWS deployment runbook (`aws-deployment.md`)
  Dockerfile                  # Production Node 22 + Python 3.12 + Lambda Web Adapter container image
  amplify.yml                 # AWS Amplify Hosting build spec (`dist/`)
  server.ts                   # Full-stack Express + Vite server (configurable PORT, defaults to 3000)
```

## Local Development Setup

### Prerequisites
- Node.js 22+
- Python 3.11+

### Commands

```bash
npm install
npm run test:python    # Run Python risk engine unit tests
npm run lint           # TypeScript typecheck
npm run build          # Build production frontend bundle (dist/)
npm run dev            # Start full-stack Express + Vite server on port 3000
node infrastructure/validate.mjs   # Validate AWS SAM template, DynamoDB schemas, IAM & container bundle
```

## Environment Variables & Cloud Readiness

See `.env.example` for all implemented configuration variables, separated into:

1. **Frontend Build-Time Variables (`VITE_*`)**: Bundled into the Vite browser build (`dist/`). Never place secrets here.
   - `VITE_API_BASE_URL`: Leave empty in local development to use relative `/api/...` paths. Set in AWS Amplify Hosting when pointing to API Gateway HTTP API (`automatically avoids duplicate /api segments`).
   - `VITE_MAP_TILE_URL`, `VITE_MAP_TILE_ATTRIBUTION`: Leaflet tile configuration.
2. **Backend Runtime Configuration (Non-Secret)**:
   - `NODE_ENV`, `PORT` (`3000` locally; `8080` in Lambda Web Adapter container), `APP_URL`, `APP_BASE_URL`, `ALLOWED_ORIGINS` (explicit CORS origins), `DATA_STORE` (`sqlite` locally or `dynamodb` in AWS), `AWS_DYNAMODB_*_TABLE` (7 tables), `DISABLE_LOCAL_MONITOR_SCHEDULER`, weather/geocoding/routing URLs, `EMAIL_FROM`.
3. **Backend Runtime Secrets (Server-Side Only)**:
   - `SESSION_SECRET`, `OTP_HMAC_SECRET`: **Required in `NODE_ENV=production`** (via `.env` or SSM Parameter Store `SSM_*_PARAM` pointers).
   - `RESEND_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_ROUTES_API_KEY`, `ORS_API_KEY`.

## Deployment Status

- **Implemented locally**: SQLite local development database (`./data/kohra_saathi.sqlite`), DynamoDB AWS SDK v3 repository adapter (`DATA_STORE=dynamodb`), custom `scrypt`/HMAC auth with Resend OTPs, Gemini Travel Advisor, Python risk engine, SSM runtime secret loader (`backend/src/server/secrets.ts`), and scheduled monitoring handler (`backend/src/handlers/monitorLambda.ts`).
- **Infrastructure prepared**: `/Dockerfile`, `/.dockerignore`, `/amplify.yml`, `/infrastructure/template.yaml` (7 DynamoDB tables with PITR disabled by default, optional EventBridge schedule disabled by default, HTTP API, least-privilege IAM), and `/docs/aws-deployment.md`.
- **Validated locally**: Automated TypeScript, frontend build, Python risk engine, backend integration/security/repository tests, and `node infrastructure/validate.mjs`. Run `docker build` and `sam validate` on a machine with Docker and SAM CLI installed before deploying.
- **Deployed to AWS**: **None — no live AWS resources have been provisioned or deployed.**
