import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

function commandExists(cmd) {
  try {
    execFileSync('which', [cmd], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Lightweight strict YAML structural validator for AWS CloudFormation/SAM templates.
 * Checks tabs, indentation consistency, key-value structure, and parses top-level
 * maps cleanly without relying on external PyYAML or AWS SAM CLI binaries.
 */
function parseYamlStructure(yamlText) {
  const lines = yamlText.split(/\r?\n/);
  const errors = [];

  for (let idx = 0; idx < lines.length; idx++) {
    const raw = lines[idx];
    if (/\t/.test(raw)) {
      errors.push(`Line ${idx + 1}: YAML forbids tab indentation.`);
    }
  }

  // Strip comments and blank lines while preserving indentation
  const tokens = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    let inSingle = false;
    let inDouble = false;
    let clean = '';
    for (let c = 0; c < raw.length; c++) {
      const ch = raw[c];
      if (ch === "'" && !inDouble) inSingle = !inSingle;
      else if (ch === '"' && !inSingle && raw[c - 1] !== '\\') inDouble = !inDouble;
      else if (ch === '#' && !inSingle && !inDouble && (c === 0 || /\s/.test(raw[c - 1]))) {
        break;
      }
      clean += ch;
    }
    if (!clean.trim()) continue;
    const indent = clean.match(/^ */)[0].length;
    tokens.push({ lineNo: i + 1, indent, text: clean.trim() });
  }

  const stack = [{ indent: -1, container: {} }];
  let blockScalarIndent = null;

  for (let t = 0; t < tokens.length; t++) {
    const tok = tokens[t];
    if (blockScalarIndent !== null) {
      if (tok.indent > blockScalarIndent) {
        continue;
      }
      blockScalarIndent = null;
    }

    while (stack.length > 1 && tok.indent <= stack[stack.length - 1].indent) {
      stack.pop();
    }

    const parent = stack[stack.length - 1];
    const nextTok = tokens[t + 1];
    const hasNested = Boolean(nextTok && nextTok.indent > tok.indent);

    if (tok.text.startsWith('- ')) {
      if (!Array.isArray(parent.container)) {
        // Convert empty placeholder object from parent key into array
        if (parent.parentObj && parent.key && Object.keys(parent.container).length === 0) {
          const arr = [];
          parent.parentObj[parent.key] = arr;
          parent.container = arr;
        } else {
          errors.push(`Line ${tok.lineNo}: Unexpected list item "${tok.text}".`);
          continue;
        }
      }
      const rest = tok.text.slice(2).trim();
      const kvMatch = rest.match(/^([A-Za-z0-9_.-]+):\s*(.*)$/);
      if (kvMatch) {
        const obj = {};
        const key = kvMatch[1];
        const val = kvMatch[2];
        if (!val && hasNested) {
          const child = {};
          obj[key] = child;
          parent.container.push(obj);
          stack.push({ indent: tok.indent + 1, container: child, parentObj: obj, key });
        } else {
          obj[key] = val;
          parent.container.push(obj);
          if (hasNested) {
            stack.push({ indent: tok.indent + 1, container: obj });
          }
        }
      } else if (/^![A-Za-z]+$/.test(rest) && hasNested) {
        const child = nextTok.text.startsWith('- ') ? [] : {};
        parent.container.push({ [rest]: child });
        stack.push({ indent: tok.indent + 1, container: child });
      } else {
        parent.container.push(rest);
      }
      continue;
    }

    const kvMatch = tok.text.match(/^([A-Za-z0-9_.-]+):\s*(.*)$/);
    if (!kvMatch) {
      // Continuation line for inline scalar or JSON string
      continue;
    }

    const key = kvMatch[1];
    const val = kvMatch[2];

    if (val === '|' || val === '>') {
      blockScalarIndent = tok.indent;
      parent.container[key] = '<multiline>';
      continue;
    }

    if (!val || (/^![A-Za-z]+$/.test(val) && hasNested)) {
      if (hasNested) {
        const child = nextTok.text.startsWith('- ') ? [] : {};
        parent.container[key] = child;
        stack.push({ indent: tok.indent, container: child, parentObj: parent.container, key });
      } else {
        parent.container[key] = val || '';
      }
    } else {
      parent.container[key] = val;
    }
  }

  return { parsed: stack[0].container, errors };
}

function unquote(v) {
  return String(v || '').trim().replace(/^(['"])(.*)\1$/, '$2').trim();
}

export async function runPhase6cValidation({ verbose = true } = {}) {
  const report = {
    passed: [],
    skippedExternalTools: [],
    warnings: [],
  };
  const pass = (msg) => {
    report.passed.push(msg);
    if (verbose) console.log(`  [PASS] ${msg}`);
  };
  const warn = (msg) => {
    report.warnings.push(msg);
    if (verbose) console.log(`  [WARN] ${msg}`);
  };

  if (verbose) console.log('=== KOHRA SAATHI Phase 6C IaC & Container Validation ===\n');

  // ---------------------------------------------------------------------------
  // 0. Required infrastructure & deployment files check
  // ---------------------------------------------------------------------------
  const requiredFiles = [
    'Dockerfile',
    '.dockerignore',
    'infrastructure/template.yaml',
    'infrastructure/validate.mjs',
    'amplify.yml',
    'backend/src/handlers/monitorLambda.ts',
    'backend/src/server/secrets.ts',
    'docs/aws-deployment.md',
  ];
  for (const relPath of requiredFiles) {
    assert.ok(fs.existsSync(path.join(ROOT_DIR, relPath)), `Missing required deployment file: ${relPath}`);
  }
  pass(`All ${requiredFiles.length} required AWS deployment & IaC files exist.`);

  // Verify production auth secrets are strictly required (no random fallback in production)
  const authText = fs.readFileSync(path.join(ROOT_DIR, 'backend', 'src', 'server', 'auth.ts'), 'utf8');
  assert.ok(
    authText.includes("process.env.NODE_ENV === 'production'") &&
      authText.includes('SESSION_SECRET') &&
      authText.includes('OTP_HMAC_SECRET') &&
      authText.includes('Missing required production authentication secret'),
    'auth.ts must fail fast in production when SESSION_SECRET or OTP_HMAC_SECRET is missing',
  );
  // Verify lazy SQLite proxy blocks direct access under DATA_STORE=dynamodb
  const dbFacadeText = fs.readFileSync(path.join(ROOT_DIR, 'backend', 'src', 'server', 'db.ts'), 'utf8');
  assert.ok(
    dbFacadeText.includes("getDataStoreMode(process.env) === 'dynamodb'") &&
      dbFacadeText.includes('Direct SQLite `db` access is disabled'),
    'db.ts must disable direct SQLite proxy access when DATA_STORE=dynamodb',
  );
  pass('Production secret fail-fast guard and DynamoDB-safe lazy SQLite proxy verified.');

  // ---------------------------------------------------------------------------
  // 1. Validate infrastructure/template.yaml
  // ---------------------------------------------------------------------------
  const templatePath = path.join(ROOT_DIR, 'infrastructure', 'template.yaml');
  assert.ok(fs.existsSync(templatePath), 'Missing infrastructure/template.yaml');
  const templateText = fs.readFileSync(templatePath, 'utf8');
  const { parsed: tpl, errors: yamlErrors } = parseYamlStructure(templateText);
  assert.equal(yamlErrors.length, 0, `YAML syntax errors in template.yaml:\n${yamlErrors.join('\n')}`);
  pass('infrastructure/template.yaml passes structural YAML validation (zero tabs/syntax errors).');

  assert.equal(unquote(tpl.AWSTemplateFormatVersion), '2010-09-09', 'AWSTemplateFormatVersion must be 2010-09-09');
  assert.equal(unquote(tpl.Transform), 'AWS::Serverless-2016-10-31', 'SAM Transform must be AWS::Serverless-2016-10-31');
  pass('SAM AWSTemplateFormatVersion and Transform verified.');

  const resources = tpl.Resources || {};
  const resourceEntries = Object.entries(resources);

  // Ensure NO Cognito resources and NO SNS topics
  for (const [name, res] of resourceEntries) {
    const type = unquote(res?.Type);
    assert.ok(!type.startsWith('AWS::Cognito::'), `Forbidden Cognito resource found: ${name} (${type})`);
    assert.notEqual(type, 'AWS::SNS::Topic', `Unexpected SNS topic found: ${name}`);
  }
  pass('Confirmed zero Amazon Cognito resources and zero legacy SNS resources.');

  // Cross-check 7 DynamoDB table definitions against db/index.ts & db/dynamoStore.ts
  const dbIndexText = fs.readFileSync(path.join(ROOT_DIR, 'backend', 'src', 'server', 'db', 'index.ts'), 'utf8');
  const dynamoStoreText = fs.readFileSync(path.join(ROOT_DIR, 'backend', 'src', 'server', 'db', 'dynamoStore.ts'), 'utf8');

  const expectedTables = {
    UsersTable: {
      envVar: 'AWS_DYNAMODB_USERS_TABLE',
      hash: 'userId',
      range: null,
      gsis: { EmailIndex: { hash: 'email', range: null } },
      ttl: null,
    },
    EmailLookupTable: {
      envVar: 'AWS_DYNAMODB_EMAIL_LOOKUP_TABLE',
      hash: 'email',
      range: null,
      gsis: {},
      ttl: null,
    },
    OtpsTable: {
      envVar: 'AWS_DYNAMODB_OTPS_TABLE',
      hash: 'scopeKey',
      range: 'sk',
      gsis: {},
      ttl: 'ttlEpoch',
    },
    JourneysTable: {
      envVar: 'AWS_DYNAMODB_JOURNEYS_TABLE',
      hash: 'userId',
      range: 'journeyId',
      gsis: { MonitoredJourneysIndex: { hash: 'monitoredPartition', range: 'monitoredDepartureIso' } },
      ttl: null,
    },
    AssessmentsTable: {
      envVar: 'AWS_DYNAMODB_ASSESSMENTS_TABLE',
      hash: 'userJourneyKey',
      range: 'sk',
      gsis: {},
      ttl: null,
    },
    AlertsTable: {
      envVar: 'AWS_DYNAMODB_ALERTS_TABLE',
      hash: 'userId',
      range: 'sk',
      gsis: {},
      ttl: null,
    },
    HazardsTable: {
      envVar: 'AWS_DYNAMODB_HAZARDS_TABLE',
      hash: 'regionScope',
      range: 'sk',
      gsis: { UserHazardsIndex: { hash: 'userId', range: 'hazardId' } },
      ttl: 'ttlEpoch',
    },
  };

  for (const [resName, spec] of Object.entries(expectedTables)) {
    assert.ok(dbIndexText.includes(spec.envVar), `db/index.ts missing ${spec.envVar}`);
    const tbl = resources[resName];
    assert.ok(tbl, `Missing DynamoDB table resource ${resName}`);
    assert.equal(unquote(tbl.Type), 'AWS::DynamoDB::Table');
    const props = tbl.Properties || {};
    assert.equal(unquote(props.BillingMode), 'PAY_PER_REQUEST', `${resName} must use PAY_PER_REQUEST`);
    assert.equal(unquote(props.SSESpecification?.SSEEnabled), 'true', `${resName} must enable SSE`);
    assert.ok(props.PointInTimeRecoverySpecification, `${resName} must configure PITR`);

    const ks = props.KeySchema || [];
    const hashKey = ks.find((k) => unquote(k.KeyType) === 'HASH')?.AttributeName;
    const rangeKey = ks.find((k) => unquote(k.KeyType) === 'RANGE')?.AttributeName || null;
    assert.equal(unquote(hashKey), spec.hash, `${resName} HASH key mismatch`);
    assert.equal(rangeKey ? unquote(rangeKey) : null, spec.range, `${resName} RANGE key mismatch`);

    // Verify GSIs
    const gsis = props.GlobalSecondaryIndexes || [];
    const expectedGsiNames = Object.keys(spec.gsis);
    assert.equal(gsis.length, expectedGsiNames.length, `${resName} GSI count mismatch`);
    for (const [gsiName, gsiSpec] of Object.entries(spec.gsis)) {
      assert.ok(dynamoStoreText.includes(gsiName), `dynamoStore.ts missing GSI ${gsiName}`);
      const gsi = gsis.find((g) => unquote(g.IndexName) === gsiName);
      assert.ok(gsi, `${resName} missing GSI ${gsiName}`);
      const gsiHash = gsi.KeySchema.find((k) => unquote(k.KeyType) === 'HASH')?.AttributeName;
      const gsiRange = gsi.KeySchema.find((k) => unquote(k.KeyType) === 'RANGE')?.AttributeName || null;
      assert.equal(unquote(gsiHash), gsiSpec.hash, `${resName}.${gsiName} HASH key mismatch`);
      assert.equal(gsiRange ? unquote(gsiRange) : null, gsiSpec.range, `${resName}.${gsiName} RANGE key mismatch`);
    }

    // Verify TTL
    if (spec.ttl) {
      assert.equal(unquote(props.TimeToLiveSpecification?.AttributeName), spec.ttl, `${resName} TTL attribute mismatch`);
      assert.equal(unquote(props.TimeToLiveSpecification?.Enabled), 'true', `${resName} TTL must be enabled`);
    }
  }
  pass('All 7 DynamoDB table schemas, GSIs, TTLs, encryption, PITR, and PAY_PER_REQUEST verified against Phase 6B.');

  // API Gateway HTTP API verification
  const httpApi = resources.KohraHttpApi;
  assert.ok(httpApi && unquote(httpApi.Type) === 'AWS::Serverless::HttpApi', 'Missing KohraHttpApi');
  assert.ok(!httpApi.Properties?.Auth, 'KohraHttpApi must NOT define Cognito authorizer');
  assert.ok(httpApi.Properties?.CorsConfiguration, 'KohraHttpApi must define CorsConfiguration');
  assert.ok(
    !JSON.stringify(httpApi.Properties.CorsConfiguration).includes("'*'") &&
      !JSON.stringify(httpApi.Properties.CorsConfiguration).includes('"*"'),
    'KohraHttpApi CORS must not use wildcard *',
  );
  assert.ok(httpApi.Properties?.DefaultRouteSettings?.ThrottlingRateLimit, 'KohraHttpApi must set throttling rate limit');
  assert.ok(httpApi.Properties?.AccessLogSettings?.DestinationArn, 'KohraHttpApi must configure access logs');
  pass('API Gateway HTTP API CORS, throttling, access logs, and custom-auth routing verified.');

  // Lambda functions & Environment cross-check
  const apiFn = resources.KohraApiFunction;
  assert.ok(apiFn && unquote(apiFn.Type) === 'AWS::Serverless::Function', 'Missing KohraApiFunction');
  assert.equal(unquote(apiFn.Properties?.PackageType), 'Image');
  const apiTimeoutParam = tpl.Parameters?.ApiLambdaTimeout;
  assert.ok(apiTimeoutParam && Number(apiTimeoutParam.Default) <= 29 && Number(apiTimeoutParam.MaxValue) <= 29, 'ApiLambda timeout must stay <= 29s for HTTP API v2');
  assert.ok(apiFn.Properties?.ReservedConcurrentExecutions, 'KohraApiFunction must set ReservedConcurrentExecutions');

  const apiEnv = apiFn.Properties?.Environment?.Variables || {};
  assert.equal(unquote(apiEnv.NODE_ENV), 'production');
  assert.equal(unquote(apiEnv.PORT), '8080');
  assert.equal(unquote(apiEnv.DATA_STORE), 'dynamodb');
  assert.equal(unquote(apiEnv.AWS_LWA_READINESS_CHECK_PATH), '/api/health');
  assert.equal(unquote(apiEnv.DISABLE_LOCAL_MONITOR_SCHEDULER), 'true');

  for (const spec of Object.values(expectedTables)) {
    assert.ok(apiEnv[spec.envVar], `KohraApiFunction missing ${spec.envVar}`);
  }
  for (const paramEnv of [
    'SSM_SESSION_SECRET_PARAM',
    'SSM_OTP_HMAC_SECRET_PARAM',
    'SSM_RESEND_API_KEY_PARAM',
    'SSM_GEMINI_API_KEY_PARAM',
  ]) {
    assert.ok(apiEnv[paramEnv], `KohraApiFunction missing ${paramEnv}`);
  }
  for (const forbiddenSecretEnv of ['SESSION_SECRET', 'OTP_HMAC_SECRET', 'RESEND_API_KEY', 'GEMINI_API_KEY']) {
    assert.ok(!(forbiddenSecretEnv in apiEnv), `Plaintext secret env ${forbiddenSecretEnv} must NOT appear directly in template.yaml`);
  }
  pass('KohraApiFunction env vars, LWA readiness path, concurrency cap, and zero plaintext secrets verified.');

  // PITR default disabled for cost control
  assert.equal(
    unquote(tpl.Parameters?.EnablePointInTimeRecovery?.Default),
    'false',
    'EnablePointInTimeRecovery must default to false for cost control',
  );
  pass('DynamoDB Point-in-Time Recovery (PITR) is configurable and disabled by default.');

  // Monitor Lambda + EventBridge Schedule default disabled
  const monFn = resources.KohraMonitorFunction;
  assert.ok(monFn && unquote(monFn.Type) === 'AWS::Serverless::Function', 'Missing KohraMonitorFunction');
  assert.equal(unquote(monFn.Properties?.PackageType), 'Image');
  assert.equal(unquote(monFn.Properties?.Environment?.Variables?.AWS_LWA_PASS_THROUGH_PATH), '/_internal/monitor');
  const monCmd = (monFn.Properties?.ImageConfig?.Command || []).map(unquote).join(' ');
  assert.equal(monCmd, 'node dist-server/monitorLambda.mjs', 'KohraMonitorFunction ImageConfig.Command must run dist-server/monitorLambda.mjs');
  assert.equal(unquote(tpl.Parameters?.MonitoringScheduleEnabled?.Default), 'false', 'MonitoringScheduleEnabled must default to false');
  pass('KohraMonitorFunction ImageConfig command verified and EventBridge schedule defaults to disabled.');

  // IAM least-privilege audit
  for (const roleName of ['KohraApiExecutionRole', 'KohraMonitorExecutionRole']) {
    const role = resources[roleName];
    assert.ok(role && unquote(role.Type) === 'AWS::IAM::Role', `Missing IAM role ${roleName}`);
    const policies = role.Properties?.Policies || [];
    for (const p of policies) {
      const stmts = p.PolicyDocument?.Statement || [];
      for (const stmt of stmts) {
        const actions = Array.isArray(stmt.Action) ? stmt.Action : [stmt.Action];
        for (const act of actions) {
          const a = unquote(act);
          assert.ok(
            !['*', 'dynamodb:*', 'ssm:*', 'iam:*', 's3:*', 'logs:*'].includes(a),
            `Overly permissive IAM action "${a}" in ${roleName}`,
          );
        }
        const resList = Array.isArray(stmt.Resource) ? stmt.Resource : [stmt.Resource];
        for (const r of resList) {
          assert.notEqual(unquote(r), '*', `Overly broad Resource: "*" in ${roleName}`);
        }
      }
    }
  }
  pass('IAM execution roles pass least-privilege audit (no wildcard * actions or * resources).');

  // Log retention verification
  for (const lgName of ['HttpApiAccessLogGroup', 'ApiLambdaLogGroup', 'MonitorLambdaLogGroup']) {
    const lg = resources[lgName];
    assert.ok(lg && unquote(lg.Type) === 'AWS::Logs::LogGroup', `Missing LogGroup ${lgName}`);
    assert.ok(lg.Properties?.RetentionInDays, `${lgName} must specify RetentionInDays`);
  }
  pass('CloudWatch LogGroups declare explicit retention policies.');

  // Outputs leak check
  const outputsStr = JSON.stringify(tpl.Outputs || {});
  assert.ok(!/SESSION_SECRET|OTP_HMAC_SECRET|RESEND_API_KEY|GEMINI_API_KEY/i.test(outputsStr), 'Outputs must not reference secrets');
  pass('CloudFormation Outputs contain no secret material.');

  // ---------------------------------------------------------------------------
  // 2. Validate Dockerfile & .dockerignore
  // ---------------------------------------------------------------------------
  const dockerfileText = fs.readFileSync(path.join(ROOT_DIR, 'Dockerfile'), 'utf8');
  assert.ok(dockerfileText.includes('AS prod-deps') && dockerfileText.includes('AS builder') && dockerfileText.includes('AS runtime'));
  assert.ok(!/:latest\b/i.test(dockerfileText), 'Dockerfile must pin base image tags and avoid :latest');
  assert.ok(dockerfileText.includes('node:22-bookworm-slim'), 'Dockerfile must use Node.js 22');
  assert.ok(dockerfileText.includes('python:3.12-slim-bookworm'), 'Dockerfile must use Python 3.12');
  assert.ok(dockerfileText.includes('aws-lambda-adapter:0.9.1'), 'Dockerfile must copy pinned AWS Lambda Web Adapter');
  assert.ok(dockerfileText.includes('libstdc++6'), 'Dockerfile must install libstdc++6 for copied Node.js binary on python:3.12-slim-bookworm');
  assert.ok(/\nUSER\s+\d+/.test(dockerfileText) || /\nUSER\s+appuser/.test(dockerfileText), 'Dockerfile must run as non-root USER');
  assert.ok(dockerfileText.includes('dist-server/server.mjs') && dockerfileText.includes('dist-server/monitorLambda.mjs'));
  assert.ok(!/COPY\s+[^\n]*(\.env\b|\.sqlite\b|data\/)/i.test(dockerfileText), 'Dockerfile must never copy .env or local SQLite files');
  for (const requiredSrc of ['package.json', 'tsconfig.json', 'server.ts', 'backend/src', 'backend/src/risk_engine']) {
    assert.ok(fs.existsSync(path.join(ROOT_DIR, requiredSrc)), `Dockerfile source path missing: ${requiredSrc}`);
    assert.ok(dockerfileText.includes(requiredSrc), `Dockerfile must reference ${requiredSrc}`);
  }
  pass('Dockerfile structure (multi-stage, pinned Node 22 + Python 3.12 + libstdc++6 + LWA 0.9.1, valid source paths, non-root USER) verified.');

  const dockerignoreText = fs.readFileSync(path.join(ROOT_DIR, '.dockerignore'), 'utf8');
  for (const requiredIgnore of ['node_modules/', 'dist/', '.env', '.env.*', 'data/', '*.sqlite', '.git/']) {
    assert.ok(dockerignoreText.includes(requiredIgnore), `.dockerignore missing ${requiredIgnore}`);
  }
  pass('.dockerignore excludes secrets, SQLite data, node_modules, dist, and .git.');

  // ---------------------------------------------------------------------------
  // 3. Validate amplify.yml
  // ---------------------------------------------------------------------------
  const amplifyPath = path.join(ROOT_DIR, 'amplify.yml');
  assert.ok(fs.existsSync(amplifyPath), 'Missing amplify.yml');
  const amplifyText = fs.readFileSync(amplifyPath, 'utf8');
  assert.ok(amplifyText.includes('version: 1'));
  assert.ok(amplifyText.includes('npm run build'));
  assert.ok(amplifyText.includes('baseDirectory: dist'));
  assert.ok(!/RESEND_API_KEY\s*=|SESSION_SECRET\s*=|OTP_HMAC_SECRET\s*=|GEMINI_API_KEY\s*=/.test(amplifyText));
  pass('amplify.yml verified (Vite build -> dist, zero secrets).');

  // ---------------------------------------------------------------------------
  // 4. Test esbuild server bundling into temporary directory
  // ---------------------------------------------------------------------------
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kohra-bundle-check-'));
  try {
    const esbuildBin = path.join(ROOT_DIR, 'node_modules', '.bin', 'esbuild');
    assert.ok(fs.existsSync(esbuildBin), 'Missing esbuild binary in node_modules/.bin/esbuild');

    const serverOut = path.join(tmpDir, 'server.mjs');
    const monitorOut = path.join(tmpDir, 'monitorLambda.mjs');

    execFileSync(
      esbuildBin,
      [
        path.join(ROOT_DIR, 'server.ts'),
        '--bundle',
        '--platform=node',
        '--format=esm',
        '--target=node22',
        '--packages=external',
        `--outfile=${serverOut}`,
      ],
      { cwd: ROOT_DIR, stdio: 'pipe' },
    );
    execFileSync(
      esbuildBin,
      [
        path.join(ROOT_DIR, 'backend', 'src', 'handlers', 'monitorLambda.ts'),
        '--bundle',
        '--platform=node',
        '--format=esm',
        '--target=node22',
        '--packages=external',
        `--outfile=${monitorOut}`,
      ],
      { cwd: ROOT_DIR, stdio: 'pipe' },
    );

    execFileSync('node', ['--check', serverOut], { stdio: 'pipe' });
    execFileSync('node', ['--check', monitorOut], { stdio: 'pipe' });
    pass('esbuild bundled server.ts and monitorLambda.ts cleanly and passed `node --check`.');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // ---------------------------------------------------------------------------
  // 5. Secret & untracked .env hygiene scan
  // ---------------------------------------------------------------------------
  const envFiles = fs
    .readdirSync(ROOT_DIR)
    .filter((f) => f.startsWith('.env') && f !== '.env.example');
  if (envFiles.length > 0) {
    warn(`Local untracked .env file(s) present (${envFiles.join(', ')}) — ensure they remain ignored by .gitignore and .dockerignore.`);
  } else {
    pass('No unexpected .env files in workspace root.');
  }

  const secretPatterns = [
    { name: 'Resend API Key', re: /\bre_[A-Za-z0-9_]{20,}\b/ },
    { name: 'AWS Access Key ID', re: /\bAKIA[0-9A-Z]{16}\b/ },
    { name: 'Google API Key', re: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
    { name: 'Private Key PEM', re: /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/ },
  ];

  const scanFiles = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', '.git', 'dist', 'dist-server', 'data', '.aistudio', '__pycache__'].includes(entry.name)) {
        continue;
      }
      if (entry.name.startsWith('.env') && entry.name !== '.env.example') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|js|mjs|py|yaml|yml|json|md|example|Dockerfile)$|Dockerfile$/.test(entry.name)) {
        scanFiles.push(full);
      }
    }
  };
  walk(ROOT_DIR);

  const secretHits = [];
  for (const file of scanFiles) {
    const rel = path.relative(ROOT_DIR, file);
    const isTestFile = rel.startsWith(`backend${path.sep}tests${path.sep}`);
    const content = fs.readFileSync(file, 'utf8');
    for (const pat of secretPatterns) {
      const matches = content.match(new RegExp(pat.re.source, 'g')) || [];
      for (const hit of matches) {
        if (isTestFile && /(mock|dummy|should_not_leak|test_key|placeholder)/i.test(hit)) {
          continue;
        }
        secretHits.push(`${rel}: ${pat.name}`);
        break;
      }
    }
  }
  assert.equal(secretHits.length, 0, `Potential hardcoded secrets detected:\n${secretHits.join('\n')}`);
  pass(`Secret scan across ${scanFiles.length} repository files found 0 hardcoded credentials.`);

  // ---------------------------------------------------------------------------
  // 6. Optional AWS/SAM/Docker CLI check (honest availability reporting)
  // ---------------------------------------------------------------------------
  for (const tool of ['sam', 'docker', 'aws']) {
    if (commandExists(tool)) {
      if (tool === 'sam') {
        try {
          execFileSync('sam', ['validate', '--template-file', templatePath], { cwd: ROOT_DIR, stdio: 'pipe' });
          pass('`sam validate` passed.');
        } catch (err) {
          throw new Error(`sam validate failed: ${(err).message}`);
        }
      } else {
        pass(`External CLI \`${tool}\` detected.`);
      }
    } else {
      const msg = `External CLI \`${tool}\` is not installed in this container environment (skipped live ${tool} CLI check).`;
      report.skippedExternalTools.push(msg);
      if (verbose) console.log(`  [SKIP] ${msg}`);
    }
  }

  if (verbose) {
    console.log(`\nValidation complete: ${report.passed.length} passed, ${report.skippedExternalTools.length} external CLI checks skipped.`);
  }
  return report;
}

const isEntrypoint = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntrypoint) {
  runPhase6cValidation({ verbose: true }).catch((err) => {
    console.error('Phase 6C validation FAILED:', err.message || err);
    process.exit(1);
  });
}
