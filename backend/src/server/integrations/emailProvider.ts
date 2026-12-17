export interface SendOtpEmailParams {
  to: string;
  fullName: string;
  code: string;
  expiresMinutes: number;
  baseUrl?: string;
}

export interface EmailDeliveryResult {
  messageId?: string;
  provider: string;
}

/**
 * Provider adapter interface so Resend can later be swapped cleanly for Amazon SES
 * without changing registration, verification, or rate-limiting logic.
 */
export interface EmailProviderAdapter {
  readonly name: string;
  isConfigured(): boolean;
  sendVerificationOtp(params: SendOtpEmailParams): Promise<EmailDeliveryResult>;
  sendPasswordResetOtp(params: SendOtpEmailParams): Promise<EmailDeliveryResult>;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildVerificationEmailContent(params: SendOtpEmailParams): {
  subject: string;
  html: string;
  text: string;
} {
  const safeName = escapeHtml(params.fullName || 'Traveler');
  const safeCode = escapeHtml(params.code);
  const safeBaseUrl = params.baseUrl && /^https?:\/\//i.test(params.baseUrl) ? params.baseUrl : '';

  const subject = 'Verify Your KOHRA SAATHI Account';

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${subject}</title>
</head>
<body style="margin:0;padding:0;background-color:#F7F5F0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#101A24;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F7F5F0;padding:28px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border:1px solid #E2DDD2;border-radius:14px;overflow:hidden;">
          <tr>
            <td style="background-color:#101A24;padding:24px 28px;border-bottom:3px solid #E9A23B;">
              <div style="font-size:20px;font-weight:800;letter-spacing:0.04em;color:#F7F5F0;">
                KOHRA SAATHI <span style="color:#E9A23B;font-weight:700;">कोहरा साथी</span>
              </div>
              <div style="margin-top:4px;font-size:12px;color:#AEBBC3;">
                Fog Ahead? Know Before You Go. · Winter Journey Risk Intelligence
              </div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <p style="margin:0 0 12px;font-size:16px;font-weight:700;color:#101A24;">
                Namaste ${safeName},
              </p>
              <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#334150;">
                Welcome to KOHRA SAATHI. Please use the 6-digit one-time verification code below to confirm your email address and activate your account:
              </p>
              <div style="margin:20px 0;padding:18px 20px;background-color:#F7F5F0;border:1px solid #E2DDD2;border-radius:10px;text-align:center;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#52616E;margin-bottom:8px;">
                  One-Time Verification Code
                </div>
                <div style="font-family:'JetBrains Mono',Consolas,monospace;font-size:34px;font-weight:800;letter-spacing:0.22em;color:#101A24;">
                  ${safeCode}
                </div>
              </div>
              <p style="margin:0 0 14px;font-size:13.5px;line-height:1.55;color:#334150;">
                <strong>Expiry:</strong> This code expires in <strong>${params.expiresMinutes} minutes</strong> and can only be used once.
              </p>
              <div style="margin:18px 0 0;padding:12px 14px;background-color:#FFF7EA;border:1px solid #F0D29C;border-radius:8px;font-size:12.5px;line-height:1.5;color:#6E470B;">
                <strong>Security notice:</strong> Never share this verification code with anyone. KOHRA SAATHI support will never ask you for this code. If you did not request this account, you can safely ignore this email.
              </div>
              ${
                safeBaseUrl
                  ? `<p style="margin:18px 0 0;font-size:12px;color:#52616E;">Application portal: <a href="${escapeHtml(safeBaseUrl)}" style="color:#0E6B64;">${escapeHtml(safeBaseUrl)}</a></p>`
                  : ''
              }
            </td>
          </tr>
          <tr>
            <td style="padding:16px 28px;background-color:#F7F5F0;border-top:1px solid #E2DDD2;font-size:11.5px;color:#52616E;">
              KOHRA SAATHI · Weather &amp; Fog Journey Intelligence across India
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    'KOHRA SAATHI (कोहरा साथी) — Fog Ahead? Know Before You Go.',
    '',
    `Namaste ${params.fullName || 'Traveler'},`,
    '',
    'Welcome to KOHRA SAATHI. Your 6-digit email verification code is:',
    '',
    `    ${params.code}`,
    '',
    `This code expires in ${params.expiresMinutes} minutes and can only be used once.`,
    '',
    'Security warning: Do not share this code with anyone. If you did not create a KOHRA SAATHI account, please ignore this email.',
  ].join('\n');

  return { subject, html, text };
}

export function buildPasswordResetEmailContent(params: SendOtpEmailParams): {
  subject: string;
  html: string;
  text: string;
} {
  const safeName = escapeHtml(params.fullName || 'Traveler');
  const safeCode = escapeHtml(params.code);
  const safeBaseUrl = params.baseUrl && /^https?:\/\//i.test(params.baseUrl) ? params.baseUrl : '';
  const subject = 'Reset Your KOHRA SAATHI Password';

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${subject}</title>
</head>
<body style="margin:0;padding:0;background-color:#F7F5F0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#101A24;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F7F5F0;padding:28px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border:1px solid #E2DDD2;border-radius:14px;overflow:hidden;">
          <tr>
            <td style="background-color:#101A24;padding:24px 28px;border-bottom:3px solid #E9A23B;">
              <div style="font-size:20px;font-weight:800;letter-spacing:0.04em;color:#F7F5F0;">
                KOHRA SAATHI <span style="color:#E9A23B;font-weight:700;">कोहरा साथी</span>
              </div>
              <div style="margin-top:4px;font-size:12px;color:#AEBBC3;">
                Fog Ahead? Know Before You Go. · Winter Journey Risk Intelligence
              </div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <p style="margin:0 0 12px;font-size:16px;font-weight:700;color:#101A24;">
                Namaste ${safeName},
              </p>
              <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#334150;">
                We received a request to reset the password for your KOHRA SAATHI account. Enter the 6-digit one-time reset code below to choose a new password:
              </p>
              <div style="margin:20px 0;padding:18px 20px;background-color:#F7F5F0;border:1px solid #E2DDD2;border-radius:10px;text-align:center;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#52616E;margin-bottom:8px;">
                  One-Time Password Reset Code
                </div>
                <div style="font-family:'JetBrains Mono',Consolas,monospace;font-size:34px;font-weight:800;letter-spacing:0.22em;color:#101A24;">
                  ${safeCode}
                </div>
              </div>
              <p style="margin:0 0 14px;font-size:13.5px;line-height:1.55;color:#334150;">
                <strong>Expiry:</strong> This password reset code expires in <strong>${params.expiresMinutes} minutes</strong> and can only be used once.
              </p>
              <div style="margin:18px 0 0;padding:12px 14px;background-color:#FFF7EA;border:1px solid #F0D29C;border-radius:8px;font-size:12.5px;line-height:1.55;color:#6E470B;">
                <strong>Security notice:</strong> Never share this reset code with anyone. KOHRA SAATHI support will never ask you for your password or this code. If you did not request a password reset, please ignore this email—your current password will remain unchanged.
              </div>
              ${
                safeBaseUrl
                  ? `<p style="margin:18px 0 0;font-size:12px;color:#52616E;">Application portal: <a href="${escapeHtml(safeBaseUrl)}" style="color:#0E6B64;">${escapeHtml(safeBaseUrl)}</a></p>`
                  : ''
              }
            </td>
          </tr>
          <tr>
            <td style="padding:16px 28px;background-color:#F7F5F0;border-top:1px solid #E2DDD2;font-size:11.5px;color:#52616E;">
              KOHRA SAATHI · Weather &amp; Fog Journey Intelligence across India
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    'KOHRA SAATHI (कोहरा साथी) — Fog Ahead? Know Before You Go.',
    '',
    `Namaste ${params.fullName || 'Traveler'},`,
    '',
    'We received a request to reset the password for your KOHRA SAATHI account. Your 6-digit password reset code is:',
    '',
    `    ${params.code}`,
    '',
    `This code expires in ${params.expiresMinutes} minutes and can only be used once.`,
    '',
    'Security warning: Never share this code with anyone. If you did not request a password reset, please ignore this email—your current password will remain unchanged.',
  ].join('\n');

  return { subject, html, text };
}

function isValidSenderHeader(rawFrom: string): boolean {
  if (!rawFrom) return false;
  const angleMatch = rawFrom.match(/<([^>]+)>/);
  const addr = (angleMatch ? angleMatch[1] : rawFrom).trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(addr)) return false;
  const lower = addr.toLowerCase();
  if (lower.includes('my_') || lower.endsWith('@example.com') || lower.endsWith('@example.org') || lower.includes('yourdomain')) {
    return false;
  }
  return true;
}

export class ResendEmailProvider implements EmailProviderAdapter {
  public readonly name = 'resend';

  private getConfig() {
    const cleanEnv = (v?: string) => (v || '').trim().replace(/^(['"])(.*)\1$/, '$2').trim();
    const apiKey = cleanEnv(process.env.RESEND_API_KEY);
    const from = cleanEnv(process.env.EMAIL_FROM);
    const baseUrl = cleanEnv(process.env.APP_BASE_URL || process.env.APP_URL);
    const validKey = Boolean(apiKey && !apiKey.startsWith('MY_') && !apiKey.includes('example'));
    const validFrom = isValidSenderHeader(from);
    return { apiKey, from, baseUrl, validKey, validFrom, valid: validKey && validFrom };
  }

  isConfigured(): boolean {
    return this.getConfig().valid;
  }

  private async sendViaResend(params: {
    to: string;
    subject: string;
    html: string;
    text: string;
  }): Promise<EmailDeliveryResult> {
    const cfg = this.getConfig();
    if (!cfg.valid) {
      console.warn(
        `[email] Resend email service unavailable: RESEND_API_KEY=${cfg.validKey ? 'set' : 'missing_or_placeholder'}, EMAIL_FROM=${cfg.validFrom ? 'valid' : 'missing_or_invalid'}`,
      );
      throw new Error(
        'Email delivery is not configured on the server (missing valid RESEND_API_KEY or verified EMAIL_FROM).',
      );
    }

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: cfg.from,
        to: [params.to],
        subject: params.subject,
        html: params.html,
        text: params.text,
      }),
      signal: AbortSignal.timeout(15000),
    });

    const bodyText = await res.text();
    let parsed: any = {};
    try {
      parsed = bodyText ? JSON.parse(bodyText) : {};
    } catch {
      parsed = {};
    }

    if (!res.ok) {
      const detail = parsed?.message || parsed?.error?.message || `HTTP ${res.status}`;
      console.warn(`[email] Resend rejected delivery (status=${res.status}): ${detail}`);
      const isSenderIssue = /domain|verify|verified|sender|from/i.test(String(detail)) || res.status === 403;
      throw new Error(
        isSenderIssue
          ? 'Email provider rejected the sender address or domain. Please verify EMAIL_FROM in Resend and try again.'
          : 'Email could not be delivered right now. Please try again in a moment.',
      );
    }

    return {
      messageId: typeof parsed?.id === 'string' ? parsed.id : undefined,
      provider: this.name,
    };
  }

  async sendVerificationOtp(params: SendOtpEmailParams): Promise<EmailDeliveryResult> {
    const cfg = this.getConfig();
    const { subject, html, text } = buildVerificationEmailContent({
      ...params,
      baseUrl: params.baseUrl || cfg.baseUrl,
    });
    return this.sendViaResend({ to: params.to, subject, html, text });
  }

  async sendPasswordResetOtp(params: SendOtpEmailParams): Promise<EmailDeliveryResult> {
    const cfg = this.getConfig();
    const { subject, html, text } = buildPasswordResetEmailContent({
      ...params,
      baseUrl: params.baseUrl || cfg.baseUrl,
    });
    return this.sendViaResend({ to: params.to, subject, html, text });
  }
}
