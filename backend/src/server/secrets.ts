import { GetParametersCommand, SSMClient } from '@aws-sdk/client-ssm';

export type SsmExecutor = Pick<SSMClient, 'send'>;

const SSM_SECRET_MAPPINGS: Array<{ paramEnvKey: string; targetEnvKey: string }> = [
  { paramEnvKey: 'SSM_SESSION_SECRET_PARAM', targetEnvKey: 'SESSION_SECRET' },
  { paramEnvKey: 'SSM_OTP_HMAC_SECRET_PARAM', targetEnvKey: 'OTP_HMAC_SECRET' },
  { paramEnvKey: 'SSM_RESEND_API_KEY_PARAM', targetEnvKey: 'RESEND_API_KEY' },
  { paramEnvKey: 'SSM_GEMINI_API_KEY_PARAM', targetEnvKey: 'GEMINI_API_KEY' },
];

function cleanParamValue(value: string | undefined): string {
  return (value || '').trim().replace(/^(['"])(.*)\1$/, '$2').trim();
}

export async function loadSsmSecretsIfConfigured(
  env: NodeJS.ProcessEnv = process.env,
  ssmClientOverride?: SsmExecutor,
): Promise<{ loadedKeys: string[] }> {
  const pending: Array<{ paramName: string; targetEnvKey: string }> = [];

  for (const mapping of SSM_SECRET_MAPPINGS) {
    const paramName = cleanParamValue(env[mapping.paramEnvKey]);
    const alreadySet = cleanParamValue(env[mapping.targetEnvKey]);
    if (paramName && !alreadySet) {
      pending.push({ paramName, targetEnvKey: mapping.targetEnvKey });
    }
  }

  if (pending.length === 0) {
    return { loadedKeys: [] };
  }

  const region = cleanParamValue(env.AWS_REGION) || 'ap-south-1';
  const client: SsmExecutor = ssmClientOverride ?? new SSMClient({ region });

  const uniqueNames = Array.from(new Set(pending.map((p) => p.paramName)));
  const resolvedValues = new Map<string, string>();

  // SSM GetParameters supports up to 10 names per request
  for (let i = 0; i < uniqueNames.length; i += 10) {
    const batch = uniqueNames.slice(i, i + 10);
    const resp = (await client.send(
      new GetParametersCommand({
        Names: batch,
        WithDecryption: true,
      }),
    )) as {
      Parameters?: Array<{ Name?: string; Value?: string }>;
      InvalidParameters?: string[];
    };

    if (Array.isArray(resp.InvalidParameters) && resp.InvalidParameters.length > 0) {
      throw new Error(
        `Unable to load required SSM Parameter Store parameter(s): ${resp.InvalidParameters.join(', ')}.`,
      );
    }

    for (const p of resp.Parameters || []) {
      if (p.Name && typeof p.Value === 'string') {
        resolvedValues.set(p.Name, p.Value);
      }
    }
  }

  const loadedKeys: string[] = [];
  for (const item of pending) {
    const secretVal = resolvedValues.get(item.paramName);
    if (!secretVal || !secretVal.trim()) {
      throw new Error(
        `SSM parameter "${item.paramName}" resolved to an empty value for ${item.targetEnvKey}.`,
      );
    }
    env[item.targetEnvKey] = secretVal.trim();
    loadedKeys.push(item.targetEnvKey);
  }

  return { loadedKeys };
}
