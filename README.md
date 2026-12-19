# KOHRA SAATHI (कोहरा साथी)

### हर सफ़र, थोड़ा और सुरक्षित। · Every journey, a little safer.

**An explainable AI-powered winter journey risk intelligence platform for Indian road travel.**

> Fog should be part of the forecast—not a surprise on the road. KOHRA SAATHI helps travellers understand changing journey conditions, see where risk may be higher, and compare departure times before they leave.

![KOHRA SAATHI — winter road journey](src/assets/images/hero_foggy_highway_1797483830319.jpg)

**Built by:** ProsperX
**Hackathon:** WeMakeDevs AWS Winter Hacks 2026  

---

## The problem

Winter travel across India can become difficult when fog, poor visibility, changing weather and local road hazards combine. A general weather report may describe conditions for a city, but a traveller needs to know how conditions could change along the route and around the time they expect to reach each stretch.

KOHRA SAATHI brings route, forecast and hazard information into one journey-focused view. It is designed to make the available evidence easier to understand—not to promise that a journey is safe.

## What KOHRA SAATHI does

A traveller enters an origin, destination, travel mode and departure time. The platform then:

1. **Builds a route** and divides it into geographic checkpoints.
2. **Looks up weather information** for route segments and estimates when the traveller may reach each one.
3. **Calculates an explainable risk assessment** with a deterministic Python engine.
4. **Shows where conditions may be more concerning** through a route map, segment timeline and factor breakdown.
5. **Compares alternative departure times** using the forecast relevant to each shifted arrival time.
6. **Explains the result** through a Gemini-powered travel advisor that is grounded in the assessment rather than allowed to change its scores.

## Key features

| Capability | What it means for travellers |
|---|---|
| **India-focused location search** | Search for supported cities, towns, villages, districts and PIN codes. Coverage depends on the selected geocoding provider. |
| **Route segmentation** | View a journey as checkpoints with distance and estimated arrival times, instead of one city-level forecast. |
| **Segment-aligned weather** | See available hourly weather and visibility forecast information associated with route segments, including source and freshness context. |
| **Explainable risk assessment** | Understand the contributing factors behind a segment and overall risk result. |
| **Fog Confidence Index** | See confidence in the available information separately from the severity of the assessed risk. |
| **Interactive route map** | Explore route geometry, segment risk markers and reported hazards. |
| **What-if departure simulator** | Compare the planned departure with alternative times and inspect how conditions may differ along the route. |
| **Gemini Travel Advisor** | Get plain-language explanations and practical context based on structured assessment results. The advisor does not set or override risk scores. |
| **10-language interface** | Use English, Hindi, Odia, Bengali, Tamil, Telugu, Marathi, Gujarati, Kannada or Malayalam. |
| **Account security and saved journeys** | Custom authentication, email OTP verification, password-reset OTPs, journey storage and configurable alerts. |

## How the risk engine works

KOHRA SAATHI uses a deterministic, weighted model. The five factor values are normalised to a 0–100 scale and combined as follows:

\[
R = 0.35V + 0.20W + 0.20H + 0.10T + 0.15L
\]

| Factor | Weight | What it represents |
|---|---:|---|
| **Visibility (V)** | 35% | Available visibility information for the route segment. |
| **Weather (W)** | 20% | Relevant weather conditions that may affect the journey. |
| **Reported hazards (H)** | 20% | Available hazard reports associated with the route. |
| **Time and environment (T)** | 10% | Time-related and environmental context. |
| **Historical/local indicators (L)** | 15% | Available local or historical indicators. |

### Risk bands

| Score | Assessment |
|---:|---|
| 0–24 | Low |
| 25–44 | Moderate |
| 45–69 | High |
| 70–100 | Very High |

### Risk and confidence are different

A high risk score describes the assessed severity of the available conditions. The **Fog Confidence Index** describes how much confidence the system can place in the information used to make that assessment. It considers:

- Data freshness
- Source reliability
- Data completeness
- Geographic coverage
- Agreement between available sources

A route can have a concerning assessment with limited confidence, or a lower assessment supported by stronger information. The interface keeps these ideas separate so that missing or uncertain data is not mistaken for reassurance.

**Missing data is not treated as zero risk.** When essential inputs are unavailable, the engine returns an explicitly incomplete assessment rather than manufacturing a score.

## What-if departure simulation

The simulator compares the planned departure with alternative departure times. It recalculates segment arrival times and uses the forecast relevant to those shifted arrival times. It does not simply reuse the original segment scores.

When the available data is incomplete or confidence is insufficient, the system can mark a comparison as not comparable instead of presenting an unsupported recommendation.

## AI is used for explanation—not to invent measurements

The Gemini-powered Travel Advisor receives structured journey assessment information and helps explain it in accessible language. The deterministic risk engine remains responsible for the scores and factor calculations. The AI advisor cannot override those scores or create roadside observations that the data providers have not supplied.

## Technology stack

| Layer | Technologies |
|---|---|
| Frontend | React, TypeScript, Vite, custom CSS, i18next / react-i18next |
| Maps | Leaflet and OpenStreetMap-compatible map tiles |
| Backend API | Node.js, TypeScript and Express |
| Risk engine | Python 3.12-compatible, standard-library-based deterministic engine |
| Local data store | SQLite |
| AWS data adapter | DynamoDB using AWS SDK for JavaScript v3 |
| Weather and geocoding | Open-Meteo and configured geocoding providers |
| Routing | Configurable routing integration, with provider selection and fallback behaviour |
| AI explanations | Google Gemini via `@google/genai` |
| Email | Resend for email OTP and password-reset delivery |
| AWS deployment preparation | AWS SAM, containerized AWS Lambda, API Gateway HTTP API, DynamoDB, Systems Manager Parameter Store, CloudWatch and optional EventBridge scheduling |

## Architecture at a glance

```mermaid
flowchart TD
    A[Traveller] --> B[React + TypeScript web app]
    B --> C[Express API]
    C --> D[Route and weather integrations]
    C --> E[Python risk engine]
    C --> F[Gemini Travel Advisor]
    C --> G[SQLite local store]
    C --> H[DynamoDB adapter for AWS]
    C --> I[Resend email provider]
    J[AWS API Gateway] --> K[Containerized Lambda]
    K --> C
    L[AWS Systems Manager Parameter Store] --> K
    M[Optional EventBridge schedule] --> N[Monitoring Lambda]
    N --> H
```

The diagram shows the intended application and AWS deployment design. It does not imply that the AWS resources have already been provisioned.

## Run locally

### Prerequisites

- Node.js 22 or later
- Python 3.12 recommended for parity with the container runtime
- npm

### 1. Clone the repository

```bash
git clone --branch phase-6/aws-deployment-preparation https://github.com/Priyamvada-19/Kohra-Saathi.git
cd Kohra-Saathi
```

### 2. Install dependencies

```bash
npm install
```

### 3. Configure environment variables

Copy the example file and edit `.env` locally:

**Windows Command Prompt**
```cmd
copy .env.example .env
```

**macOS / Linux**
```bash
cp .env.example .env
```

Review `.env.example` for the supported configuration. Add backend credentials only to the local server environment. Never place private API keys in `VITE_*` variables or commit `.env` files.

For local development, use the SQLite data store. Configure the Gemini and Resend credentials only if you want to test those integrations.

### 4. Start the application

```bash
npm run dev
```

Open the local address printed in the terminal (the default development port is configured by the server, normally `3000`).

## Useful development commands

```bash
npm run lint          # TypeScript type-check
npm run build         # Build the frontend into dist/
npm run test:python   # Run Python risk-engine unit tests
node infrastructure/validate.mjs  # Run custom infrastructure checks
```

If Docker and AWS SAM CLI are installed:

```bash
docker build -t kohra-saathi:local .
sam validate --lint --template-file infrastructure/template.yaml --region ap-south-1
```

The Docker command builds the backend Lambda container. The Vite frontend is built separately for static hosting.

## AWS deployment readiness

The repository includes infrastructure and packaging intended for an AWS deployment in `ap-south-1`:

- **AWS Lambda container image:** Node.js 22 API and monitoring entry points, with Python 3.12 for the risk engine.
- **Amazon API Gateway HTTP API:** API routing, CORS configuration, throttling and access logging.
- **Amazon DynamoDB:** seven tables for users, email lookup, OTPs, journeys, assessments, alerts and hazards.
- **AWS Systems Manager Parameter Store:** server-side SecureString secret loading.
- **Amazon CloudWatch:** application and API access logs with configured retention.
- **Amazon EventBridge:** optional scheduled monitoring; disabled by default.
- **AWS Amplify Hosting:** frontend build configuration in `amplify.yml`.

The SAM template configures on-demand DynamoDB billing, encryption, TTL where applicable, least-privilege execution roles and Point-in-Time Recovery disabled by default. Review `docs/aws-deployment.md` before any deployment and configure real environment-specific values and secrets.

### Deployment status — read this carefully

| Status | Details |
|---|---|
| **Implemented locally** | Frontend, Express API, Python risk engine, SQLite development store, DynamoDB repository adapter, authentication, OTP flows, weather/routing integrations, simulator, Gemini explanations and multilingual UI. |
| **Infrastructure prepared** | SAM template, Dockerfile, `.dockerignore`, DynamoDB table definitions, Lambda configuration, SSM secret loading, monitoring handler and Amplify build specification. |
| **Validated locally** | The SAM template passed `sam validate --lint` in the development workflow. Other build and test commands are documented above; run them against the exact commit you evaluate. |
| **Deployed to AWS** | **Not deployed. No live AWS resources or public AWS-hosted API are claimed by this repository.** |

## Responsible use and limitations

KOHRA SAATHI is a decision-support tool, not an emergency service or a substitute for official travel advisories and on-road judgement.

- Weather-provider visibility is forecast or model information; it is **not a live roadside visibility measurement**.
- Route and weather coverage depend on the configured providers and their availability.
- User-reported hazards may be unverified and should not be treated as confirmed incidents.
- A risk score is **not an accident probability**, a guarantee of safety, or a command to travel or not travel.
- Incomplete or stale inputs can reduce assessment confidence; the platform is designed to disclose missing information rather than silently fill it with reassuring values.
- Travellers should follow official advisories, road signs and local authorities, and make their own judgement before and during a journey.

## Project structure

```text
kohra-saathi/
├── src/
│   ├── components/       # Route map, assessment, timeline, simulator, advisor
│   ├── i18n/              # Language setup and 10 locale dictionaries
│   ├── pages/             # Landing, authentication and dashboard pages
│   ├── services/          # Frontend API client
│   └── assets/            # Project imagery
├── backend/
│   ├── src/
│   │   ├── handlers/      # Scheduled monitoring Lambda entry point
│   │   ├── risk_engine/   # Python risk and confidence engine
│   │   └── server/        # Auth, stores, integrations and monitoring
│   └── tests/             # Python and backend test suites
├── infrastructure/       # AWS SAM template and custom validator
├── docs/                 # Architecture and AWS deployment guide
├── Dockerfile            # Node.js + Python Lambda container
├── amplify.yml           # Amplify frontend build specification
└── server.ts             # Express application entry point
```

## Acknowledgements

KOHRA SAATHI brings together open mapping and weather data ecosystems, cloud-native deployment tooling and AI-assisted explanations. Please review the relevant provider terms and attribution requirements when operating or deploying the application.

---

**KOHRA SAATHI — हर सफ़र, थोड़ा और सुरक्षित।**
