# KOHRA SAATHI (कोहरा साथी)
### Don't Let Fog Decide Your Journey.

**हर सफ़र, थोड़ा और सुरक्षित। | Every journey, a little safer.**

An explainable, AI-powered winter journey risk intelligence platform designed to help travellers understand what they might encounter along an Indian road journey — before they leave.

![KOHRA SAATHI — winter road journey](src/assets/images/hero_foggy_highway_1797483830319.jpg)

[GitHub Repository](https://github.com/Priyamvada-19/Kohra-Saathi) · WeMakeDevs AWS Winter Hacks 2026 · Built by **ProsperX**

---

## The idea: A weather forecast isn't a journey forecast.

Imagine driving from one city to another on a winter morning.

Your weather application tells you the conditions at your destination. But what about the highway in between? What happens when visibility changes, weather conditions deteriorate, or a potential hazard appears along the route?

A city-level weather forecast cannot fully answer those questions.

**KOHRA SAATHI was built around a different question:**

*What could a traveller encounter along each stretch of their journey, and how might changing departure times affect those conditions?*

Instead of treating a journey as two locations, KOHRA SAATHI treats it as a sequence of changing environmental conditions.

## What the platform does

A traveller enters an origin, destination, travel mode and departure time.

KOHRA SAATHI then:

1. Calculates a drivable route and divides it into geographic checkpoints.
2. Estimates the traveller's arrival time at individual route segments.
3. Associates available hourly weather and visibility forecasts with those locations and arrival times.
4. Evaluates each segment using a deterministic Python risk engine.
5. Presents risk factors, confidence information, an interactive map and a journey timeline.
6. Compares alternative departure times using the corresponding shifted forecasts.
7. Uses Google Gemini to turn structured assessment results into understandable travel guidance.

The result is not another weather dashboard. It is a journey-oriented decision-support experience.

## Features that make KOHRA SAATHI different

| Feature | Engineering behind it |
|---|---|
| **Route-aware assessment** | Breaks routes into geographic checkpoints rather than relying on a single city-level forecast. |
| **Explainable risk engine** | Calculates weighted risk scores using five explicitly defined factors. |
| **Fog Confidence Index** | Separates the severity of assessed conditions from the reliability and completeness of the underlying information. |
| **What-If Departure Simulator** | Recalculates segment arrival times and compares the forecasts relevant to alternative departure windows. |
| **Interactive route intelligence** | Visualises route geometry, segment-level risk and reported hazards. |
| **Gemini Travel Advisor** | Explains structured assessment results without changing deterministic risk scores. |
| **Multilingual interface** | Supports English and nine Indian languages. |
| **Secure account management** | Includes password hashing, session authentication, email OTP verification and password-reset flows. |
| **Saved journeys and alerts** | Supports journey history, configurable risk thresholds and monitoring workflows. |

## The engineering behind the risk score

One of the core design decisions was to avoid making a generative AI model responsible for calculating the actual risk score.

KOHRA SAATHI uses a deterministic, weighted Python risk engine.

The assessment combines five normalised factors:

\[
R = 0.35V + 0.20W + 0.20H + 0.10T + 0.15L
\]

| Factor | Weight | Assessment dimension |
|---|---:|---|
| V | 35% | Visibility |
| W | 20% | Weather conditions |
| H | 20% | Reported hazards |
| T | 10% | Time and environmental context |
| L | 15% | Historical and local indicators |

### Risk classification

| Score | Classification |
|---:|---|
| 0–24 | Low |
| 25–44 | Moderate |
| 45–69 | High |
| 70–100 | Very High |

### Why the Fog Confidence Index matters

A risk score without information about the quality of its inputs can create misleading confidence.

That's why KOHRA SAATHI maintains a separate Fog Confidence Index, evaluating information quality through:

- Data freshness
- Source reliability
- Data completeness
- Geographic coverage
- Agreement between available sources

A high risk score and high confidence are not the same thing.

**An important design invariant: missing information is never silently interpreted as zero risk.** When essential inputs are unavailable, the engine can return an explicitly incomplete assessment instead of manufacturing a reassuring score.

## The What-If Departure Simulator

A planned departure time is not necessarily the only possible departure time.

The simulator compares the original journey against alternative departure windows. It recalculates segment arrival times and evaluates the forecast relevant to those new arrival times.

This distinction matters: the application does not simply reuse the original route scores for another departure time.

When information is insufficient to make a meaningful comparison, the simulator can identify that limitation rather than presenting an unsupported recommendation.

## AI with boundaries: The Gemini Travel Advisor

Generative AI is useful for making complex information understandable. It should not be allowed to invent measurements or override an independently calculated assessment.

KOHRA SAATHI uses Google Gemini to interpret structured journey assessment results and produce practical explanations.

The responsibilities are deliberately separated:

- **Python risk engine:** Calculates risk and confidence.
- **Node.js backend:** Coordinates integrations, data access and application logic.
- **Gemini:** Explains the results in accessible language.

This separation makes the system easier to reason about, debug and test.

## System architecture

```mermaid
flowchart TD
    A[Traveller] --> B[React + TypeScript Frontend]
    B --> C[Node.js + Express API]

    C --> D[Route and Geocoding Integrations]
    C --> E[Open-Meteo Weather Forecasts]
    C --> F[Python Deterministic Risk Engine]
    C --> G[Gemini Travel Advisor]
    C --> H[Authentication and OTP Services]

    H --> I[Resend Email Provider]
    C --> J[SQLite Local Data Store]
    C --> K[DynamoDB Repository Adapter]

    L[Amazon API Gateway HTTP API] --> M[Containerized AWS Lambda]
    M --> C

    M --> N[AWS Systems Manager Parameter Store]
    M --> K

    O[Amazon EventBridge - Optional] --> P[Monitoring Lambda]
    P --> K
```

The architecture diagram represents the local application and its intended AWS deployment design. The AWS resources shown have not yet been provisioned.

## Technology stack

| Layer | Technology |
|---|---|
| Frontend | React, TypeScript, Vite |
| UI and visualisation | Custom CSS, Leaflet, i18next |
| Backend | Node.js, Express.js, TypeScript |
| Risk computation | Python |
| AI integration | Google Gemini API |
| Weather data | Open-Meteo |
| Routing | OSRM with configurable provider integrations |
| Mapping and geocoding | Leaflet, OpenStreetMap, Nominatim |
| Authentication | Scrypt password hashing, HMAC-based session authentication |
| Email delivery | Resend |
| Local persistence | SQLite |
| Cloud database integration | Amazon DynamoDB, AWS SDK for JavaScript v3 |

## AWS architecture and cloud-readiness

KOHRA SAATHI was designed with a serverless AWS deployment architecture while keeping local development independent of AWS.

The repository includes:

| AWS component | Intended responsibility |
|---|---|
| AWS SAM | Infrastructure as Code and deployment orchestration |
| AWS Lambda | Containerised API and monitoring functions |
| AWS Lambda Web Adapter | Runs the existing Express application in the Lambda container environment |
| Amazon API Gateway HTTP API | Exposes the backend API |
| Amazon DynamoDB | Cloud persistence across seven application tables |
| AWS Systems Manager Parameter Store | Secure server-side secret retrieval |
| Amazon CloudWatch | Application and API logging |
| Amazon EventBridge | Optional scheduled journey monitoring |
| AWS Amplify Hosting | Frontend hosting build configuration |

### Engineering decisions

- Node.js 22 and Python 3.12 are packaged together in a multi-stage container.
- The existing Express application is retained through AWS Lambda Web Adapter rather than rewritten into individual Lambda handlers.
- A repository abstraction supports SQLite for local development and DynamoDB for the intended cloud environment.
- IAM roles are scoped to the resources required by each function.
- DynamoDB uses on-demand billing configuration.
- Optional scheduled monitoring is disabled by default.
- Sensitive API credentials are designed to remain server-side and can be retrieved through SSM Parameter Store SecureString parameters.

### Deployment status — transparent disclosure

| Stage | Status |
|---|---|
| Full-stack application | Implemented locally |
| Python risk engine | Implemented locally |
| SQLite persistence | Implemented locally |
| DynamoDB repository adapter | Implemented locally |
| AWS SAM infrastructure | Prepared |
| Docker Lambda container | Prepared and locally built |
| SAM template validation | Passed locally |
| Live AWS deployment | **Not yet deployed** |

The AWS resources described above are deployment targets, not live hosted infrastructure. This distinction is intentional.

## Run KOHRA SAATHI locally

### Prerequisites

- Node.js 22 or later
- Python 3.11 or later
- npm

### 1. Clone the repository

```bash
git clone https://github.com/Priyamvada-19/Kohra-Saathi.git
cd Kohra-Saathi
```

### 2. Install dependencies

```bash
npm install
```

### 3. Configure environment variables

Copy the example environment file:

**Windows PowerShell**

```powershell
Copy-Item .env.example .env
```

**macOS / Linux**

```bash
cp .env.example .env
```

Configure optional backend credentials in `.env` when testing Gemini and Resend integrations.

Never commit `.env` or expose server-side credentials through `VITE_*` variables.

### 4. Start the application

```bash
npm run dev
```

Open:

```text
http://localhost:3000
```

### 5. Development and validation commands

```bash
npm run lint
npm run build
npm run test:python
node infrastructure/validate.mjs
```

Additional AWS preparation checks, when Docker and AWS SAM CLI are installed:

```bash
docker build -t kohra-saathi:local .

sam validate --lint \
  --template-file infrastructure/template.yaml \
  --region ap-south-1
```

## Quality and testing

The repository contains dedicated tests covering different engineering areas:

- Python risk-engine calculations.
- API integration.
- Departure simulation.
- Email OTP and password-reset flows.
- Multilingual authentication.
- Authentication and configuration hardening.
- SQLite and DynamoDB repository behaviour.
- AWS infrastructure validation.

The test suites are intended to verify both the application behaviour and important architectural assumptions. Run the commands above against the current checkout to reproduce the results.

## Project structure

```text
Kohra-Saathi/
├── src/
│   ├── components/       # Route map, simulator, risk panels, advisor
│   ├── pages/             # Landing, authentication and dashboard
│   ├── i18n/              # 10 language configurations
│   ├── services/          # Frontend API integration
│   └── assets/            # Images and visual assets
│
├── backend/
│   ├── src/
│   │   ├── risk_engine/   # Deterministic Python risk engine
│   │   ├── handlers/      # Monitoring Lambda handler
│   │   └── server/        # Auth, database and integrations
│   └── tests/             # Backend and risk-engine tests
│
├── infrastructure/        # AWS SAM template and validator
├── docs/                  # Architecture and AWS deployment runbook
├── Dockerfile             # Lambda container packaging
├── amplify.yml            # AWS Amplify build specification
├── .env.example           # Environment configuration template
├── server.ts              # Express application entry point
└── README.md
```

## Responsible use and limitations

KOHRA SAATHI is a journey decision-support platform, not an emergency service or a guarantee of safe travel.

- Forecast visibility is not a live roadside visibility measurement.
- Weather and route coverage depend on external data providers.
- User-reported hazards may be unverified.
- A risk score is not an accident probability.
- Missing, stale or incomplete information can reduce assessment confidence.

Travellers should continue to follow official advisories, road signs and local authorities and exercise their own judgement.

## Why we built it

The most interesting engineering challenges aren't always about building something that uses the newest technology. Sometimes they are about making existing information more useful, more explainable and more responsible.

KOHRA SAATHI started with a simple observation: travellers need more than a weather report for their destination. They need context about the journey in between.

We built this project to explore how deterministic computation, real-world data, AI-assisted explanations and cloud-native architecture can work together to address that problem.

**Because a journey should be remembered for its destination, not for the risks nobody warned you about.**

---

**KOHRA SAATHI (कोहरा साथी)**  
*Don't Let Fog Decide Your Journey.*

Built by **ProsperX** for WeMakeDevs AWS Winter Hacks 2026.


Youtube:- https://youtu.be/9LEjwsuKs14
