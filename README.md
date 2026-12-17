# KOHRA SAATHI (कोहरा साथी)

**"Fog Ahead? Know Before You Go."**

Kohra Saathi is a full-stack winter journey risk intelligence and travel safety platform built for road travel across all Indian states and union territories.

## Key Capabilities

- **Pan-India Location Search**: Search cities, towns, villages, districts, and PIN codes anywhere in India via OpenStreetMap Nominatim.
- **Real Routing & Segment Sampling**: Calculates drivable routes and samples intermediate route checkpoints via configurable routing providers (Google Routes API, OpenRouteService, or OSRM).
- **Real Weather & Visibility Forecasts**: Retrieves segment-aligned hourly forecasts and model analysis from Open-Meteo with explicit source, data-type, and retrieval timestamps.
- **Deterministic Python Risk Engine**: Computes `R = 0.35V + 0.20W + 0.20H + 0.10T + 0.15L` alongside an independent 5-dimension **Fog Confidence Index**. Missing essential data never receives zero risk and returns an explicit `Incomplete` assessment.
- **Interactive Route & Hazard Map**: Leaflet + OpenStreetMap-compatible map displaying route geometry, segment risk markers, and user-reported road hazards.
- **What-If Departure Simulator**: Compares Early Morning, Mid-Morning, Afternoon, and Late Night departure windows against actual hourly forecasts.
- **Gemini AI Travel Advisor**: Server-side `@google/genai` integration translating deterministic risk-engine outputs into practical guidance without overriding scores or fabricating telemetry.
- **Smart Alerts & Monitoring**: Configurable risk thresholds, deduplicated alerts, and scheduled background/EventBridge evaluation.

## Project Structure

```text
kohra-saathi/
  src/                        # React + TypeScript frontend
    components/               # LocationAutocomplete, RouteMap, RiskAssessmentPanel, Timeline, Simulator, Advisor
    pages/                    # LandingPage, AuthPage, DashboardApp
    services/                 # In-memory Bearer API client
    types/                    # Shared TypeScript interfaces
    utils/                    # Risk color palette & IST formatters
  backend/
    src/
      risk_engine/            # Deterministic Python risk & confidence engine (models.py, engine.py, cli.py)
      handlers/               # AWS Lambda entrypoint (lambda_handler.py)
      server/                 # Express server DB, scrypt auth, integrations, monitoring
    tests/                    # Python unit tests & backend integration checks
  infrastructure/             # AWS SAM template (Cognito, API Gateway, Lambda, DynamoDB, SNS, EventBridge)
  docs/                       # AWS architecture & API quota documentation
  server.ts                   # Full-stack Express + Vite server (port 3000)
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
npm run build          # Build production frontend bundle
npm run dev            # Start full-stack Express + Vite server on port 3000
```

### Environment Variables

See `.env.example` for all supported variables. In local development without AWS Cognito credentials (`AWS_COGNITO_USER_POOL_ID` / `AWS_COGNITO_CLIENT_ID`), the app runs in a clearly labeled **Local Development Authentication Mode** backed by SQLite (`node:sqlite`) and `scrypt` password hashing.

## AWS Deployment Instructions

> Note: Infrastructure templates are included in `infrastructure/template.yaml`; AWS resources are not automatically provisioned until you deploy with AWS SAM CLI.

1. **Deploy Backend & Cognito Stack**:
   ```bash
   sam build -t infrastructure/template.yaml
   sam deploy --guided
   ```
2. **Configure Secrets**: Store `GEMINI_API_KEY` and any `GOOGLE_ROUTES_API_KEY` / `MAPPLS_API_KEY` in AWS Secrets Manager or Lambda environment configuration.
3. **Host Frontend on AWS Amplify**: Connect the repository to AWS Amplify Hosting (`npm run build`, output directory `dist`) and point API calls to the deployed `ApiEndpoint` output from SAM.

For full architectural details and external provider quotas, see `docs/architecture.md`.
