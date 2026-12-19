# KOHRA SAATHI — AWS Deployment Runbook (`ap-south-1` / Mumbai)

> **Deployment Status Summary**
> - **Implemented locally**: Full React + Express + Python risk engine, async `DataStore` (`SQLite` + `DynamoDB`), custom `scrypt`/HMAC auth, Resend OTP & password reset, Gemini Travel Advisor, 10 locales, runtime SSM secret loader (`backend/src/server/secrets.ts`), and scheduled monitor shim (`backend/src/handlers/monitorLambda.ts`).
> - **Infrastructure prepared**: `/Dockerfile`, `/.dockerignore`, `/infrastructure/template.yaml` (`ap-south-1`), `/infrastructure/validate.mjs`, and `/amplify.yml`.
> - **Validated locally**: TypeScript check, Vite build, Python risk engine tests, Phase 1–6C backend suites, `esbuild` backend bundle check, and structural SAM/IAM/secret validation via `infrastructure/validate.mjs`. Live `docker build` and `sam validate` must be run on a workstation with Docker and SAM CLI installed.
> - **Deployed to AWS**: **NONE — NOT DEPLOYED.** No live AWS resources, ECR images, DynamoDB tables, SSM parameters, Lambda functions, API Gateways, Amplify apps, or AWS Budgets have been provisioned or deployed.

---

## 1. Target AWS Architecture

```text
[ Browser (10 Languages, Leaflet Map) ]
   |                                 \
   | Static SPA HTTPS                 | API HTTPS (VITE_API_BASE_URL + Bearer JWT)
   v                                  v
[ AWS Amplify Hosting ]       [ Amazon API Gateway HTTP API ($default) ]
  (`npm run build` -> dist/)          |  (CORS allowlist, throttling, access logs, NO Cognito)
                                      v
                              [ Container AWS Lambda: KohraApiFunction ]
                                - AWS Lambda Web Adapter v0.9.1 (:8080)
                                - Node.js 22 (`dist-server/server.mjs`)
                                - Python 3.12 (`backend/src/risk_engine/cli.py`)
                                  |           |               |
                                  |           |               +--> SSM Parameter Store (SecureString secrets)
                                  |           +------------------> Resend / Open-Meteo / OSRM / Gemini
                                  v
                              [ 7 Amazon DynamoDB Tables (PAY_PER_REQUEST, SSE, PITR off by default) ]
                                  ^
                                  |  (Optional, disabled by default)
[ EventBridge Schedule ] ---> [ Container AWS Lambda: KohraMonitorFunction ]
  (`rate(30 minutes)`)          (`dist-server/monitorLambda.mjs`, LWA pass-through `/_internal/monitor`)
```

### Design Invariants Preserved
- **Local Development Unchanged**: `npm run dev` continues using SQLite (`./data/kohra_saathi.sqlite`) on port `3000` with zero AWS dependency.
- **Custom Auth Preserved**: Custom `scrypt` password hashing, HMAC-SHA256 session JWTs, and Resend 6-digit email OTP verification/reset are preserved cleanly—Amazon Cognito is **not** used.
- **Deterministic Risk Engine Unchanged**: `python3 -m backend.src.risk_engine.cli` executes inside the exact same Lambda container image alongside Node.js 22.

---

## 2. Inventory of AWS Resources Defined in `infrastructure/template.yaml` *(NOT DEPLOYED)*

| Logical Resource | AWS Resource Type | Status | Notes |
| --- | --- | --- | --- |
| `UsersTable` | `AWS::DynamoDB::Table` | **Not Deployed** | PK `userId (S)`, GSI `EmailIndex` (`email`) |
| `EmailLookupTable` | `AWS::DynamoDB::Table` | **Not Deployed** | PK `email (S)` for transactional email uniqueness |
| `OtpsTable` | `AWS::DynamoDB::Table` | **Not Deployed** | PK `scopeKey (S)`, SK `sk (S)`, TTL `ttlEpoch` |
| `JourneysTable` | `AWS::DynamoDB::Table` | **Not Deployed** | PK `userId (S)`, SK `journeyId (S)`, sparse GSI `MonitoredJourneysIndex` |
| `AssessmentsTable` | `AWS::DynamoDB::Table` | **Not Deployed** | PK `userJourneyKey (S)`, SK `sk (S)` |
| `AlertsTable` | `AWS::DynamoDB::Table` | **Not Deployed** | PK `userId (S)`, SK `sk (S)` |
| `HazardsTable` | `AWS::DynamoDB::Table` | **Not Deployed** | PK `regionScope (S)`, SK `sk (S)`, GSI `UserHazardsIndex`, TTL `ttlEpoch` |
| `KohraHttpApi` | `AWS::Serverless::HttpApi` | **Not Deployed** | `$default` stage, explicit CORS, throttling (`50 rps / 100 burst`), access logs |
| `KohraApiFunction` | `AWS::Serverless::Function` | **Not Deployed** | Container Lambda (`512 MB`, `29s`, reserved concurrency `10`) |
| `KohraMonitorFunction` | `AWS::Serverless::Function` | **Not Deployed** | Container Lambda (`512 MB`, `120s`, reserved concurrency `1`), schedule **disabled by default** |
| `KohraApiExecutionRole` | `AWS::IAM::Role` | **Not Deployed** | Scoped CRUD/Query to 7 tables + Read on 4 SSM params |
| `KohraMonitorExecutionRole` | `AWS::IAM::Role` | **Not Deployed** | Scoped read/write to 4 tables needed for monitoring; zero secret reads |
| `HttpApiAccessLogGroup` / Lambda LogGroups | `AWS::Logs::LogGroup` | **Not Deployed** | Explicit retention (default `7` days) |
| `KohraMonthlyBudget` | `AWS::Budgets::Budget` | **Not Deployed** | Conditional (`BudgetAlertEmail` parameter non-empty) |

---

## 3. Prerequisites (Operator Workstation)

Before deploying to your AWS account (`ap-south-1`):
1. **AWS CLI v2** configured with credentials targeting `ap-south-1`.
2. **AWS SAM CLI** (`sam --version`).
3. **Docker** (`docker --version`) for building the Node.js 22 + Python 3.12 container image locally or via `sam build`.
4. **Verified Resend Domain**: Verify your sender domain in Resend so `EMAIL_FROM` (e.g., `KOHRA SAATHI <no-reply@yourdomain.in>`) can deliver verification and password-reset OTPs to end users.

---

## 4. Step 1 — Create Secrets in SSM Parameter Store (`ap-south-1`)

Secrets are **never** stored in CloudFormation parameters, Lambda template defaults, or Git. Create them out-of-band as `SecureString` parameters in `ap-south-1`:

```bash
export AWS_REGION=ap-south-1

# Generate strong random 64-char hex keys locally and store in SSM SecureString:
aws ssm put-parameter --region "$AWS_REGION" \
  --name "/kohra-saathi/prod/SESSION_SECRET" \
  --type "SecureString" \
  --value "$(openssl rand -hex 32)"

aws ssm put-parameter --region "$AWS_REGION" \
  --name "/kohra-saathi/prod/OTP_HMAC_SECRET" \
  --type "SecureString" \
  --value "$(openssl rand -hex 32)"

aws ssm put-parameter --region "$AWS_REGION" \
  --name "/kohra-saathi/prod/RESEND_API_KEY" \
  --type "SecureString" \
  --value "<YOUR_RESEND_API_KEY>"

aws ssm put-parameter --region "$AWS_REGION" \
  --name "/kohra-saathi/prod/GEMINI_API_KEY" \
  --type "SecureString" \
  --value "<YOUR_GEMINI_API_KEY>"
```

At container startup, `backend/src/server/secrets.ts` calls `ssm:GetParameters` with `WithDecryption: true` once per cold start and populates `process.env` in memory without logging secret values.

---

## 5. Step 2 — Local Validation & Container Build Check

Verify the IaC template, Dockerfile, and runtime tests locally before touching AWS:

```powershell
# PowerShell local verification commands
npm run lint
npm run build
npm run test:python
npx tsx backend/tests/test_phase6a_hardening.mjs
npx tsx backend/tests/test_phase6b_repositories.mjs
npx tsx backend/tests/test_phase6c_infra.mjs
node infrastructure/validate.mjs

# Run on a workstation with Docker and AWS SAM CLI installed:
docker build -t kohra-saathi:local .
sam validate --template-file infrastructure/template.yaml --region ap-south-1
```

*(Note: `docker`, `sam`, and `aws` are optional on the build-prep workstation; `infrastructure/validate.mjs` reports skipped external CLI checks explicitly if missing. Point-in-time recovery defaults to `'false'` for cost control—set `EnablePointInTimeRecovery=true` only when you want automated continuous backups.)*

---

## 6. Step 3 — Build & Deploy Backend Stack with AWS SAM (`ap-south-1`)

```bash
sam validate --template-file infrastructure/template.yaml --region ap-south-1
sam build --template-file infrastructure/template.yaml

sam deploy \
  --region ap-south-1 \
  --stack-name kohra-saathi-prod \
  --capabilities CAPABILITY_NAMED_IAM \
  --resolve-image-repos \
  --parameter-overrides \
    EnvironmentName=prod \
    FrontendAllowedOrigins="https://main.<your-amplify-app-id>.amplifyapp.com" \
    AppBaseUrl="https://main.<your-amplify-app-id>.amplifyapp.com" \
    EmailFrom="KOHRA SAATHI <no-reply@yourdomain.in>" \
    MonitoringScheduleEnabled=false \
    LogRetentionDays=7 \
    BudgetMonthlyLimitUsd=10 \
    BudgetAlertEmail="<ops-email@yourdomain.in>"
```

Record the `ApiEndpoint` output value (for example `https://abc123def.execute-api.ap-south-1.amazonaws.com`).

> After deploying the Amplify frontend and receiving its permanent Amplify domain (or custom domain), update `FrontendAllowedOrigins` and `AppBaseUrl` if needed and re-run `sam deploy` so API Gateway CORS and Express `ALLOWED_ORIGINS` match cleanly.

---

## 7. Step 4 — Deploy Frontend on AWS Amplify Hosting

1. Connect your Git repository in the **AWS Amplify Console** (`ap-south-1`).
2. Amplify automatically reads `/amplify.yml` (`npm install`/`npm ci` + `npm run build`, publishing `dist/`).
3. Under **App settings -> Environment variables**, add **only public `VITE_*` variables**:
   - `VITE_API_BASE_URL` = `https://<api-id>.execute-api.ap-south-1.amazonaws.com`
   - `VITE_MAP_TILE_URL` = `https://tile.openstreetmap.org/{z}/{x}/{y}.png` *(optional)*
4. Under **Rewrites and redirects**, configure the standard SPA fallback rule:
   - Source address: `/<*>` -> Target address: `/index.html` -> Type: `200 (Rewrite)` (ensure no `/api/*` paths are routed here, since frontend calls `VITE_API_BASE_URL/api/...` directly).

---

## 8. Cost Safeguards & Optional AWS Budget

This architecture is designed to remain near **$0/month at idle** and avoid runaway charges:
- **Zero VPC / NAT Gateway / Always-On Compute**: Lambda, HTTP API, Amplify, and DynamoDB all scale to zero without NAT gateways, ECS tasks, or RDS instances.
- **DynamoDB On-Demand (`PAY_PER_REQUEST`)**: Zero idle RCUs/WCUs; OTP and Hazard items auto-expire via `ttlEpoch`.
- **Lambda Concurrency & API Throttling**: `ApiReservedConcurrency=10`, `MonitorReservedConcurrency=1`, and HTTP API throttling (`50 req/s`, `100 burst`).
- **CloudWatch Log Retention**: Explicit `7`-day retention default on API Gateway access logs and Lambda log groups.
- **EventBridge Monitoring**: `MonitoringScheduleEnabled` defaults to `'false'`. Enable only when desired (`MonitoringScheduleEnabled=true`).
- **Budget Alerts**: Supplying `BudgetAlertEmail` enables `KohraMonthlyBudget` in `template.yaml`, or create an account-level `$5–$10` USD budget via AWS CLI:

```bash
aws budgets create-budget \
  --account-id "$(aws sts get-caller-identity --query Account --output text)" \
  --budget '{"BudgetName":"kohra-saathi-monthly-5usd","BudgetLimit":{"Amount":"5","Unit":"USD"},"TimeUnit":"MONTHLY","BudgetType":"COST"}' \
  --notifications-with-subscribers '[{"Notification":{"NotificationType":"ACTUAL","ComparisonOperator":"GREATER_THAN","Threshold":80,"ThresholdType":"PERCENTAGE"},"Subscribers":[{"SubscriptionType":"EMAIL","Address":"<ops-email@yourdomain.in>"}]}]'
```

---

## 9. Post-Deployment Verification & Teardown

### Verify Health Endpoint
```bash
curl -sS "https://<api-id>.execute-api.ap-south-1.amazonaws.com/api/health"
```
Verify `status: "ok"`, `integrations.awsDynamoConfigured: true`, `integrations.emailConfigured: true`, and `integrations.geminiConfigured: true`.

### Clean Teardown
```bash
sam delete --stack-name kohra-saathi-prod --region ap-south-1
aws ssm delete-parameters --region ap-south-1 --names \
  /kohra-saathi/prod/SESSION_SECRET \
  /kohra-saathi/prod/OTP_HMAC_SECRET \
  /kohra-saathi/prod/RESEND_API_KEY \
  /kohra-saathi/prod/GEMINI_API_KEY
```
