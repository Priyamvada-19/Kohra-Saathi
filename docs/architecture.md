# KOHRA SAATHI — Configuration, Database & AWS Architecture Guide

## Dual-Mode Runtime Architecture (Local SQLite + AWS Production Ready)

```text
[ React + TypeScript SPA (Vite build -> dist/) ]
                     |
                     | HTTPS (relative /api/* locally, or VITE_API_BASE_URL in Amplify prod)
                     | Authorization: Bearer <HMAC Session JWT>
                     v
[ Express Backend (`server.ts`, PORT = Number(process.env.PORT) || 3000; 8080 in Lambda Web Adapter) ]
     |               |                |
     |               |                +---> [ Open-Meteo Forecast & Geocoding APIs ]
     |               |                +---> [ OSM Nominatim (India PIN/locality fallback) ]
     |               |                +---> [ Routing Provider (Google Routes / ORS / OSRM) ]
     |               |                +---> [ Resend API (Signup & Password Reset OTP Emails) ]
     |               |                +---> [ Google Gemini API (`gemini-3.5-flash-lite`) ]
     |               |                +---> [ AWS SSM Parameter Store (SecureString at AWS cold start) ]
     |               v
     |        [ Python Deterministic Risk Engine (`backend/src/risk_engine/cli.py`) ]
     v
[ Async DataStore (`backend/src/server/db/`) ]
     |--- DATA_STORE=sqlite (local dev default -> `./data/kohra_saathi.sqlite`)
     +--- DATA_STORE=dynamodb (AWS prod -> 7 Amazon DynamoDB tables in ap-south-1)
```

> **Status Breakdown**
> - **Implemented locally**: Express backend (`server.ts`), async `DataStore` (`backend/src/server/db/`) with SQLite default + DynamoDB AWS SDK v3 adapter, custom `scrypt`/HMAC auth, Resend OTPs, Gemini Travel Advisor, Python 3 risk engine, SSM loader (`secrets.ts`), and EventBridge monitor worker (`monitorLambda.ts`).
> - **Infrastructure prepared**: `Dockerfile` (Node 22 + Python 3.12 + `libstdc++6` + Lambda Web Adapter `0.9.1`), `.dockerignore`, `amplify.yml`, and `infrastructure/template.yaml` (7 DynamoDB tables, PITR **disabled by default**, EventBridge schedule **disabled by default**).
> - **Validated locally**: TypeScript check, Vite build, Python tests, backend repository/auth/OTP/hardening suites, and `infrastructure/validate.mjs` (external `docker`/`sam`/`aws` CLIs are skipped when absent locally).
> - **Deployed to AWS**: **None — NOT deployed.**
>
> **Known Compatibility Notes**:
> - `backend/src/server/db.ts` retains a lazy `db` Proxy solely for legacy local SQLite test scripts; zero SQLite files are created at import time, and direct proxy access throws when `DATA_STORE=dynamodb`.
> - `server.ts` IP-based rate limiters (`apiLimiter`, `authLimiter`, `otpRequestLimiter`) are per-process in-memory sliding windows (cross-instance throttling is enforced by API Gateway HTTP API), whereas all OTP cooldowns, hourly email caps, max attempts, and unknown-email reset throttles are persisted in `OtpsTable`.
> - `backend/src/handlers/lambda_handler.py` is a superseded legacy Cognito/SNS stub unused by `template.yaml` or `Dockerfile`.
> - `backend/src/server/monitoring.ts` retains a conditional `AWS_SNS_TOPIC_ARN` channel check that safely resolves to `'in_app'` when unset.

---

## Environment Variable Separation

### 1. Frontend Build-Time (`VITE_*` — Public, Never Secrets)
- `VITE_API_BASE_URL`: Optional API origin prefix (e.g., `https://<api-id>.execute-api.ap-south-1.amazonaws.com`). Empty in local dev so requests go to `/api/...`. Normalized by `buildApiUrl()` in `src/services/api.ts` so `/api` is never duplicated.
- `VITE_MAP_TILE_URL`, `VITE_MAP_TILE_ATTRIBUTION`: Leaflet tile configuration in `src/components/RouteMap.tsx`.

### 2. Backend Runtime Config (Non-Secret)
- `NODE_ENV`: `"development"` or `"production"`.
- `PORT`: Listening port (`Number(process.env.PORT) || 3000`; `8080` in AWS Lambda Web Adapter container).
- `APP_URL`, `APP_BASE_URL`: Canonical application URLs used for CORS allowlisting and email template links.
- `ALLOWED_ORIGINS`: Comma-separated list of explicitly allowed cross-origin browser origins (e.g., deployed Amplify origin). Unknown cross-origin requests are rejected (`403`) without wildcard CORS.
- `DATA_STORE`: `"sqlite"` (default locally) or `"dynamodb"` (strictly requires all 7 `AWS_DYNAMODB_*_TABLE` variables; refuses silent fallback to SQLite).
- `AWS_REGION`, `AWS_DYNAMODB_USERS_TABLE`, `AWS_DYNAMODB_EMAIL_LOOKUP_TABLE`, `AWS_DYNAMODB_OTPS_TABLE`, `AWS_DYNAMODB_JOURNEYS_TABLE`, `AWS_DYNAMODB_ASSESSMENTS_TABLE`, `AWS_DYNAMODB_ALERTS_TABLE`, `AWS_DYNAMODB_HAZARDS_TABLE`.
- `DISABLE_LOCAL_MONITOR_SCHEDULER`: Set to `"true"` in containers; also auto-skipped whenever `AWS_LAMBDA_FUNCTION_NAME` is present.
- `WEATHER_API_BASE_URL`, `GEOCODING_API_URL`, `NOMINATIM_USER_AGENT`, `ROUTING_PROVIDER`, `OSRM_BASE_URL`, `EMAIL_FROM`.

### 3. Backend Runtime Secrets (Server-Side Only — `.env` locally or SSM `SecureString` in AWS)
- Direct env vars (`SESSION_SECRET`, `OTP_HMAC_SECRET`, `RESEND_API_KEY`, `GEMINI_API_KEY`) for local `.env`, **required in `NODE_ENV=production`**.
- Optional SSM Parameter Store pointers (`SSM_SESSION_SECRET_PARAM`, `SSM_OTP_HMAC_SECRET_PARAM`, `SSM_RESEND_API_KEY_PARAM`, `SSM_GEMINI_API_KEY_PARAM`) loaded securely at startup via `loadSsmSecretsIfConfigured()` (`backend/src/server/secrets.ts`) before auth/DB validation.
- Optional commercial routing keys: `GOOGLE_ROUTES_API_KEY`, `ORS_API_KEY`.

---

## External API Dependencies & Operational Notes

1. **Open-Meteo Weather & Forecast API**
   - Used for segment hourly `temperature_2m`, `relative_humidity_2m`, `dew_point_2m`, `visibility`, `precipitation`, `wind_speed_10m`, `cloud_cover`, and `weather_code`.
   - **Data Notice**: Open-Meteo `visibility` is a meteorological model forecast estimate, not a live roadside visibility sensor.
2. **Open-Meteo Geocoding & OSM Nominatim (India)**
   - Uses Open-Meteo Geocoding (`countryCode=IN`) first, falling back to OSM Nominatim (`countrycodes=in`) for 6-digit Indian PIN codes or localities absent from GeoNames.
   - Nominatim requires a valid `NOMINATIM_USER_AGENT` and enforces <= 1 req/second.
3. **Routing Providers (`backend/src/server/integrations/routing.ts`)**
   - Supports **Google Routes API** (`GOOGLE_ROUTES_API_KEY`), **OpenRouteService** (`ORS_API_KEY`), and **OSRM** (`OSRM_BASE_URL`).
   - Public `https://router.project-osrm.org` is a development fallback only; configure a dedicated routing provider for production.
4. **Resend (`backend/src/server/integrations/emailProvider.ts`)**
   - Delivers signup verification and password-reset 6-digit OTPs server-side via `RESEND_API_KEY` and `EMAIL_FROM`. A verified sending domain in Resend is required before delivering to arbitrary external users.
5. **Google Gemini API (`backend/src/server/integrations/geminiAdvisor.ts`)**
   - Executed strictly server-side using `GEMINI_API_KEY` (`ai.interactions.create`, model `gemini-3.5-flash-lite`). Never exposed to browser clients.

For step-by-step AWS `ap-south-1` deployment instructions (SAM + ECR + DynamoDB + SSM + Amplify Hosting), see `docs/aws-deployment.md`.
