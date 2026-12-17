# KOHRA SAATHI — AWS Architecture & External API Guide

## System Architecture Diagram

```
[ React + TypeScript SPA (AWS Amplify Hosting) ]
                     |
                     | HTTPS + Bearer JWT (Cognito / Local Dev)
                     v
[ Amazon API Gateway HTTP API ]  <----  [ Amazon Cognito User Pool ]
                     |
                     v
[ AWS Lambda / Node + Python Risk Engine ]
     |               |                |
     |               |                +---> [ Open-Meteo Forecast API ]
     |               |                +---> [ Routing API (Google Routes / Mappls / OSRM) ]
     |               |                +---> [ OSM Nominatim India Geocoding ]
     |               |                +---> [ Google Gemini API (Server-side Advisor) ]
     v               v
[ Amazon DynamoDB ]  [ Amazon SNS ]  <--- [ Amazon EventBridge (30m Schedule) ]
```

## External API Dependencies, Quotas & Licensing

1. **Open-Meteo Weather & Forecast API**
   - Used for segment hourly `temperature_2m`, `relative_humidity_2m`, `dew_point_2m`, `visibility`, `precipitation`, `wind_speed_10m`, `cloud_cover`, and `weather_code`.
   - Non-commercial open tier supports standard rate limits; commercial deployments require an Open-Meteo Commercial API key.
   - **Data Notice**: Open-Meteo `visibility` is a meteorological model forecast estimate, not a live roadside visibility sensor.

2. **OpenStreetMap Nominatim (India Geocoding)**
   - Used with `countrycodes=in` to support cities, towns, villages, districts, and PIN codes across all Indian states and UTs.
   - Subject to OSM Nominatim Usage Policy (max 1 request/second, valid `User-Agent`, cached results). For high-volume production traffic, configure a commercial geocoder (Google Places/Geocoding or Mappls).

3. **Routing Providers**
   - Production-recommended: **Google Routes API** (`GOOGLE_ROUTES_API_KEY`) or **Mappls Routing API** (`MAPPLS_API_KEY`), or a privately hosted **OSRM** (`OSRM_BASE_URL`).
   - Development fallback: Public OSRM demonstration server (`https://router.project-osrm.org`), clearly flagged in responses as development-only.

4. **Google Gemini API (`@google/genai`)**
   - Executed strictly server-side using `GEMINI_API_KEY` (`ai.interactions.create`, model `gemini-4-hydrogen`). Never exposed to browser clients.

## Least-Privilege IAM Guidance

- Lambda execution role is scoped exclusively to `JourneysTable` (`dynamodb:GetItem`, `PutItem`, `Query`, `UpdateItem`, `DeleteItem` restricted to `userId` partition key), `AlertsTable`, and `sns:Publish` on `AlertsSnsTopic`.
- `GEMINI_API_KEY` and third-party routing keys should be stored in **AWS Secrets Manager** or SSM Parameter Store (`SecureString`) and injected into Lambda/server environment variables at runtime.
