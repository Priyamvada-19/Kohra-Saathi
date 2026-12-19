
# Stage 1: Production dependencies
FROM node:22-bookworm-slim AS prod-deps

WORKDIR /var/task

COPY package.json package-lock.json ./

RUN npm ci --omit=dev --no-audit --no-fund


# Stage 2: Build Node.js backend bundles
FROM node:22-bookworm-slim AS builder

WORKDIR /var/task

COPY package.json package-lock.json ./

RUN npm ci --include=dev --no-audit --no-fund

COPY server.ts ./server.ts
COPY backend ./backend

RUN mkdir -p dist-server \
    && npx esbuild server.ts \
       --bundle \
       --platform=node \
       --target=node22 \
       --format=esm \
       --packages=external \
       --outfile=dist-server/server.mjs \
    && npx esbuild backend/src/handlers/monitorLambda.ts \
       --bundle \
       --platform=node \
       --target=node22 \
       --format=esm \
       --packages=external \
       --outfile=dist-server/monitorLambda.mjs


# Stage 3: Production Lambda runtime
FROM python:3.12-slim-bookworm AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       ca-certificates \
       libstdc++6 \
       libgcc-s1 \
       libatomic1 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /usr/local/bin/node /usr/local/bin/node

COPY --from=public.ecr.aws/awsguru/aws-lambda-adapter:0.9.1 \
    /lambda-adapter /opt/extensions/lambda-adapter

WORKDIR /var/task

ENV NODE_ENV=production \
    PORT=8080 \
    AWS_LWA_PORT=8080 \
    AWS_LWA_READINESS_CHECK_PATH=/api/health \
    AWS_LWA_READINESS_CHECK_PORT=8080 \
    AWS_LWA_INVOKE_MODE=buffered \
    DISABLE_LOCAL_MONITOR_SCHEDULER=true \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONPATH=/var/task

COPY --from=prod-deps /var/task/package.json ./package.json
COPY --from=prod-deps /var/task/node_modules ./node_modules
COPY --from=builder /var/task/dist-server ./dist-server

COPY backend/src/risk_engine ./backend/src/risk_engine

EXPOSE 8080

USER nobody:nogroup

CMD ["node", "dist-server/server.mjs"]
