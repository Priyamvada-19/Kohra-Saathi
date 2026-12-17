import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  Compass,
  Eye,
  EyeOff,
  Languages,
  Loader2,
  Lock,
  Mail,
  RefreshCw,
  Route,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import corridorMountainPassImg from '../assets/images/corridor_mountain_pass_1797483830639.jpg';
import heroFogHighwayImg from '../assets/images/hero_foggy_highway_1797483830319.jpg';
import { LanguageSelector } from '../components/LanguageSelector';
import { isSupportedLanguage } from '../i18n/languages';
import { api, setAuthToken } from '../services/api';
import type { AuthModeInfo, UserProfile } from '../types/kohra';

export type AuthView =
  | 'login'
  | 'register'
  | 'verify'
  | 'forgot'
  | 'reset'
  | 'reset-otp'
  | 'reset-password'
  | 'reset-success';

interface AuthPageProps {
  initialView?: AuthView;
  authMode: AuthModeInfo | null;
  onBackLanding: () => void;
  onAuthenticated: (user: UserProfile) => void;
}

function maskEmailAddress(rawEmail: string): string {
  const clean = rawEmail.trim();
  const atIdx = clean.indexOf('@');
  if (atIdx <= 1) return clean;
  const local = clean.slice(0, atIdx);
  const domain = clean.slice(atIdx + 1);
  const first = local[0];
  const last = local.length > 2 ? local[local.length - 1] : '';
  return `${first}***${last}@${domain}`;
}

function formatSecondsMMSS(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export function AuthPage({
  initialView = 'login',
  onBackLanding,
  onAuthenticated,
}: AuthPageProps) {
  const { t, i18n } = useTranslation();
  const [view, setView] = useState<AuthView>(initialView === 'reset' ? 'reset-otp' : initialView);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [privacyConsent, setPrivacyConsent] = useState(false);
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [deliveryFailed, setDeliveryFailed] = useState(false);
  const [attemptsRemaining, setAttemptsRemaining] = useState<number | null>(null);
  const [expirySeconds, setExpirySeconds] = useState<number>(600);
  const [resendCooldown, setResendCooldown] = useState<number>(0);

  const pwChecks = {
    length: password.length >= 8,
    upper: /[A-Z]/.test(password),
    lower: /[a-z]/.test(password),
    digit: /[0-9]/.test(password),
  };
  const passwordsMatch = Boolean(password && confirmPassword && password === confirmPassword);

  useEffect(() => {
    if (view !== 'verify' && view !== 'reset-otp' && view !== 'reset-password') return;
    const timer = window.setInterval(() => {
      setExpirySeconds((prev) => (prev > 0 ? prev - 1 : 0));
      setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [view]);

  const handleOtpInputChange = (val: string) => {
    const digitsOnly = val.replace(/\D+/g, '').slice(0, 6);
    setCode(digitsOnly);
  };

  const handleOtpPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text');
    const digits = pasted.replace(/\D+/g, '').slice(0, 6);
    if (digits) {
      e.preventDefault();
      setCode(digits);
    }
  };

  const switchView = (nextView: AuthView) => {
    setError(null);
    setSuccessMsg(null);
    setDeliveryFailed(false);
    setAttemptsRemaining(null);
    setShowPassword(false);
    setShowConfirmPassword(false);
    setView(nextView);
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setSuccessMsg(null);
    setDeliveryFailed(false);
    try {
      const res = await api.login({ email, password });
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err: any) {
      if (err?.data?.requiresVerification) {
        setView('verify');
        setCode('');
        setAttemptsRemaining(null);
        setExpirySeconds(600);
        setResendCooldown(0);
        setError(err.message);
      } else {
        setError(err.message || 'Sign in failed.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setSuccessMsg(null);
    setDeliveryFailed(false);
    setAttemptsRemaining(null);
    try {
      const preferredLanguage = isSupportedLanguage(i18n.language) ? i18n.language : 'en';
      const res = await api.register({
        fullName,
        email,
        password,
        confirmPassword,
        phone: phone.trim() || undefined,
        privacyConsent,
        preferredLanguage,
      });
      setCode('');
      setExpirySeconds(res.expiresInSeconds ?? 600);
      setResendCooldown(res.resendCooldownSeconds ?? 60);
      setSuccessMsg(res.message);
      setView('verify');
    } catch (err: any) {
      if (err?.data?.pendingVerification) {
        setCode('');
        setDeliveryFailed(true);
        setExpirySeconds(0);
        setResendCooldown(0);
        setError(err.message || t('auth.deliveryFailedNote'));
        setView('verify');
      } else {
        setError(err.message || 'Registration failed.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await api.verifyEmail({ email, code });
      setSuccessMsg(t('auth.verifySuccess'));
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err: any) {
      setError(err.message || 'Verification failed.');
      if (typeof err?.data?.attemptsRemaining === 'number') {
        setAttemptsRemaining(err.data.attemptsRemaining);
      }
      if (err?.data?.expired) {
        setExpirySeconds(0);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    if (resendCooldown > 0 || resending) return;
    setResending(true);
    setError(null);
    setSuccessMsg(null);
    setDeliveryFailed(false);
    try {
      const res = await api.resendVerification(email);
      setCode('');
      setAttemptsRemaining(null);
      setExpirySeconds(res.expiresInSeconds ?? 600);
      setResendCooldown(res.resendCooldownSeconds ?? 60);
      setSuccessMsg(res.message);
    } catch (err: any) {
      if (typeof err?.data?.retryAfterSeconds === 'number') {
        setResendCooldown(err.data.retryAfterSeconds);
      }
      if (err?.data?.code === 'EMAIL_DELIVERY_FAILED') {
        setDeliveryFailed(true);
      }
      setError(err.message || 'Could not resend verification code.');
    } finally {
      setResending(false);
    }
  };

  const handleForgot = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setSuccessMsg(null);
    setDeliveryFailed(false);
    setAttemptsRemaining(null);
    try {
      const res = await api.forgotPassword(email);
      setCode('');
      setPassword('');
      setConfirmPassword('');
      setExpirySeconds(res.expiresInSeconds ?? 600);
      setResendCooldown(res.resendCooldownSeconds ?? 60);
      setSuccessMsg(res.message);
      setView('reset-otp');
    } catch (err: any) {
      if (typeof err?.data?.retryAfterSeconds === 'number') {
        setResendCooldown(err.data.retryAfterSeconds);
      }
      if (err?.data?.code === 'EMAIL_DELIVERY_FAILED') {
        setDeliveryFailed(true);
      }
      setError(err.message || 'Could not send reset code.');
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyResetOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setSuccessMsg(null);
    try {
      await api.verifyResetCode({ email, code });
      setAttemptsRemaining(null);
      setPassword('');
      setConfirmPassword('');
      setShowPassword(false);
      setShowConfirmPassword(false);
      setView('reset-password');
    } catch (err: any) {
      setError(err.message || 'Invalid or expired reset code.');
      if (typeof err?.data?.attemptsRemaining === 'number') {
        setAttemptsRemaining(err.data.attemptsRemaining);
      }
      if (err?.data?.expired) {
        setExpirySeconds(0);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleResendPasswordReset = async () => {
    if (resendCooldown > 0 || resending) return;
    setResending(true);
    setError(null);
    setSuccessMsg(null);
    setDeliveryFailed(false);
    try {
      const res = await api.resendPasswordReset(email);
      setCode('');
      setAttemptsRemaining(null);
      setExpirySeconds(res.expiresInSeconds ?? 600);
      setResendCooldown(res.resendCooldownSeconds ?? 60);
      setSuccessMsg(res.message);
    } catch (err: any) {
      if (typeof err?.data?.retryAfterSeconds === 'number') {
        setResendCooldown(err.data.retryAfterSeconds);
      }
      if (err?.data?.code === 'EMAIL_DELIVERY_FAILED') {
        setDeliveryFailed(true);
      }
      setError(err.message || 'Could not resend password reset code.');
    } finally {
      setResending(false);
    }
  };

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setSuccessMsg(null);
    try {
      await api.resetPassword({ email, code, newPassword: password, confirmPassword });
      setPassword('');
      setConfirmPassword('');
      setCode('');
      setShowPassword(false);
      setShowConfirmPassword(false);
      setAttemptsRemaining(null);
      setView('reset-success');
    } catch (err: any) {
      setError(err.message || 'Password reset failed.');
      if (typeof err?.data?.attemptsRemaining === 'number') {
        setAttemptsRemaining(err.data.attemptsRemaining);
      }
      if (err?.data?.expired) {
        setExpirySeconds(0);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="ks-auth-page">
      {/* Blurred Indian winter highway photograph backdrop with Forest Green gradient */}
      <div className="ks-auth-bg-media" aria-hidden="true">
        <img src={heroFogHighwayImg} alt="" className="ks-auth-bg-img" />
        <div className="ks-auth-bg-overlay" />
      </div>

      <div className="ks-auth-topbar">
        <button
          type="button"
          onClick={onBackLanding}
          className="ks-btn ks-btn--outline-dark ks-btn--sm"
        >
          <ArrowLeft size={15} />
          {t('auth.backHome')}
        </button>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <LanguageSelector variant="dark" compact />
        </div>
      </div>

      <div className="ks-auth-split">
        {/* Left Atmospheric Brand Story & Framed Indian Corridor Preview */}
        <aside className="ks-auth-story ks-animate-in">
          <div>
            <div
              style={{
                fontSize: 12,
                fontWeight: 700,
                letterSpacing: '0.1em',
                textTransform: 'uppercase',
                color: 'var(--ks-saffron)',
                marginBottom: 8,
              }}
            >
              {t('auth.storyEyebrow')}
            </div>
            <h2
              className="ks-display"
              style={{
                margin: 0,
                fontSize: 'clamp(26px, 3vw, 36px)',
                fontWeight: 700,
                lineHeight: 1.15,
                color: 'var(--ks-white)',
              }}
            >
              {t('auth.storyHeadline')}
            </h2>
            <p style={{ margin: '12px 0 0', fontSize: 15, lineHeight: 1.65, color: 'rgba(243, 235, 221, 0.86)' }}>
              {t('auth.storyBody')}
            </p>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14, color: 'var(--ks-ivory)' }}>
              <Route size={17} style={{ color: 'var(--ks-saffron)', flexShrink: 0 }} />
              <span>{t('auth.storyPoint1')}</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14, color: 'var(--ks-ivory)' }}>
              <ShieldCheck size={17} style={{ color: 'var(--ks-saffron)', flexShrink: 0 }} />
              <span>{t('auth.storyPoint2')}</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14, color: 'var(--ks-ivory)' }}>
              <Languages size={17} style={{ color: 'var(--ks-saffron)', flexShrink: 0 }} />
              <span>{t('auth.storyPoint3')}</span>
            </div>
          </div>

          <div className="ks-auth-story-frame">
            <img
              src={corridorMountainPassImg}
              alt="Misty Himalayan highway pass across northern India"
              loading="lazy"
            />
            <div className="ks-auth-story-scrim" />
            <div className="ks-auth-story-caption">
              <div style={{ fontWeight: 700, color: 'var(--ks-saffron)' }}>{t('auth.storyCaption')}</div>
              <div style={{ fontSize: 11.5, color: 'var(--ks-mist-sage)', marginTop: 2 }}>{t('brand.coverage')}</div>
            </div>
          </div>
        </aside>

        {/* Right Frosted Glassmorphism Auth Card */}
        <div className="ks-auth-card ks-animate-in">
          <div style={{ display: 'flex', alignItems: 'center', gap: 11, marginBottom: 16 }}>
            <div className="ks-brand-mark">
              <Compass size={19} />
            </div>
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 700, letterSpacing: '0.04em', color: 'var(--ks-deep-green)' }}>
                {t('brand.name')} ·{' '}
                <span className="ks-hindi-serif" style={{ color: 'var(--ks-saffron-deep)' }}>
                  {t('brand.hindiName')}
                </span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--ks-ink-muted)' }}>{t('brand.tagline')}</div>
            </div>
          </div>

          <h1
            className="ks-display"
            style={{ margin: '0 0 18px', fontSize: 24, fontWeight: 700, color: 'var(--ks-deep-green)' }}
          >
            {view === 'login' && t('auth.signInTitle')}
            {view === 'register' && t('auth.signUpTitle')}
            {view === 'verify' && t('auth.verifyTitle')}
            {view === 'forgot' && t('auth.forgotTitle')}
            {(view === 'reset-otp' || view === 'reset') && t('auth.resetOtpTitle')}
            {view === 'reset-password' && t('auth.resetNewPwTitle')}
            {view === 'reset-success' && t('auth.resetSuccessTitle')}
          </h1>

          {error && (
            <div className="ks-alert-banner ks-alert-banner--error" style={{ marginBottom: 14 }}>
              <ShieldAlert size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <div>{error}</div>
                {(view === 'verify' || view === 'reset-otp' || view === 'reset-password') &&
                  attemptsRemaining !== null &&
                  attemptsRemaining > 0 && (
                    <div style={{ marginTop: 4, fontWeight: 700 }}>
                      {t('auth.attemptsRemaining', { count: attemptsRemaining })}
                    </div>
                  )}
              </div>
            </div>
          )}

          {deliveryFailed && view === 'verify' && (
            <div className="ks-alert-banner ks-alert-banner--warning" style={{ marginBottom: 14 }}>
              <Mail size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              <span>{t('auth.deliveryFailedNote')}</span>
            </div>
          )}

          {successMsg && view !== 'reset-success' && (
            <div className="ks-alert-banner ks-alert-banner--success" style={{ marginBottom: 14 }}>
              <CheckCircle2 size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              <span>{successMsg}</span>
            </div>
          )}

          {view === 'login' && (
            <form onSubmit={handleLogin} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div className="ks-field">
                <label htmlFor="login-email" className="ks-label">
                  {t('auth.email')}
                </label>
                <input
                  id="login-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={t('auth.emailPlaceholder')}
                  className="ks-input"
                />
              </div>
              <div className="ks-field">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <label htmlFor="login-pw" className="ks-label">
                    {t('auth.password')}
                  </label>
                  <button
                    type="button"
                    onClick={() => switchView('forgot')}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: 'var(--ks-forest)',
                      fontSize: 12.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                      padding: 0,
                    }}
                  >
                    {t('auth.forgotLink')}
                  </button>
                </div>
                <div className="ks-pw-wrap">
                  <input
                    id="login-pw"
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="ks-input"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                    className="ks-pw-toggle"
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>
              <button type="submit" disabled={loading} className="ks-btn ks-btn--primary" style={{ width: '100%' }}>
                {loading ? <Loader2 size={16} className="ks-spin" /> : <Lock size={16} />}
                {t('auth.signInBtn')}
              </button>
              <p style={{ margin: 0, textAlign: 'center', fontSize: 13, color: 'var(--ks-ink-muted)' }}>
                {t('auth.noAccount')}{' '}
                <button
                  type="button"
                  onClick={() => switchView('register')}
                  style={{ background: 'none', border: 'none', color: 'var(--ks-forest)', fontWeight: 700, cursor: 'pointer', padding: 0 }}
                >
                  {t('auth.createAccountLink')}
                </button>
              </p>
            </form>
          )}

          {view === 'register' && (
            <form onSubmit={handleRegister} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="ks-field">
                <label htmlFor="reg-name" className="ks-label">
                  {t('auth.fullName')}
                </label>
                <input
                  id="reg-name"
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder={t('auth.fullNamePlaceholder')}
                  className="ks-input"
                />
              </div>
              <div className="ks-field">
                <label htmlFor="reg-email" className="ks-label">
                  {t('auth.email')}
                </label>
                <input
                  id="reg-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={t('auth.emailPlaceholder')}
                  className="ks-input"
                />
              </div>
              <div className="ks-field">
                <label htmlFor="reg-phone" className="ks-label">
                  {t('auth.phone')}
                </label>
                <input
                  id="reg-phone"
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder={t('auth.phonePlaceholder')}
                  className="ks-input"
                />
              </div>
              <div className="ks-field">
                <label htmlFor="reg-pw" className="ks-label">
                  {t('auth.password')}
                </label>
                <div className="ks-pw-wrap">
                  <input
                    id="reg-pw"
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="ks-input"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                    className="ks-pw-toggle"
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, fontSize: 12 }}>
                  <span style={{ color: pwChecks.length ? 'var(--ks-green-deep)' : 'var(--ks-ink-muted)', fontWeight: pwChecks.length ? 700 : 500 }}>
                    · {t('auth.pwRuleLen')}
                  </span>
                  <span style={{ color: pwChecks.upper ? 'var(--ks-green-deep)' : 'var(--ks-ink-muted)', fontWeight: pwChecks.upper ? 700 : 500 }}>
                    · {t('auth.pwRuleUpper')}
                  </span>
                  <span style={{ color: pwChecks.lower ? 'var(--ks-green-deep)' : 'var(--ks-ink-muted)', fontWeight: pwChecks.lower ? 700 : 500 }}>
                    · {t('auth.pwRuleLower')}
                  </span>
                  <span style={{ color: pwChecks.digit ? 'var(--ks-green-deep)' : 'var(--ks-ink-muted)', fontWeight: pwChecks.digit ? 700 : 500 }}>
                    · {t('auth.pwRuleDigit')}
                  </span>
                </div>
              </div>
              <div className="ks-field">
                <label htmlFor="reg-confirm" className="ks-label">
                  {t('auth.confirmPassword')}
                </label>
                <div className="ks-pw-wrap">
                  <input
                    id="reg-confirm"
                    type={showConfirmPassword ? 'text' : 'password'}
                    required
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="ks-input"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword((prev) => !prev)}
                    aria-label={showConfirmPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                    className="ks-pw-toggle"
                  >
                    {showConfirmPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>
              <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, fontSize: 12.5, color: 'var(--ks-ink-muted)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={privacyConsent}
                  onChange={(e) => setPrivacyConsent(e.target.checked)}
                  style={{ marginTop: 3, accentColor: 'var(--ks-forest)' }}
                />
                <span>{t('auth.privacyConsent')}</span>
              </label>
              <button type="submit" disabled={loading} className="ks-btn ks-btn--primary" style={{ width: '100%' }}>
                {loading && <Loader2 size={16} className="ks-spin" />}
                {t('auth.signUpBtn')}
              </button>
              <p style={{ margin: 0, textAlign: 'center', fontSize: 13, color: 'var(--ks-ink-muted)' }}>
                {t('auth.hasAccount')}{' '}
                <button
                  type="button"
                  onClick={() => switchView('login')}
                  style={{ background: 'none', border: 'none', color: 'var(--ks-forest)', fontWeight: 700, cursor: 'pointer', padding: 0 }}
                >
                  {t('auth.signInLink')}
                </button>
              </p>
            </form>
          )}

          {view === 'verify' && (
            <form onSubmit={handleVerify} style={{ display: 'flex', flexDirection: 'column', gap: 15 }}>
              <div className="ks-alert-banner ks-alert-banner--info">
                <Mail size={17} style={{ flexShrink: 0, marginTop: 2 }} />
                <span>
                  {email.trim()
                    ? t('auth.verifySubtitle', { email: maskEmailAddress(email) })
                    : t('auth.verifySubtitleFallback')}
                </span>
              </div>

              {!email.trim() && (
                <div className="ks-field">
                  <label htmlFor="ver-email" className="ks-label">
                    {t('auth.email')}
                  </label>
                  <input
                    id="ver-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="ks-input"
                  />
                </div>
              )}

              <div className="ks-field">
                <label htmlFor="ver-code" className="ks-label">
                  {t('auth.otpLabel')}
                </label>
                <input
                  id="ver-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  required
                  value={code}
                  onChange={(e) => handleOtpInputChange(e.target.value)}
                  onPaste={handleOtpPaste}
                  placeholder="••••••"
                  className="ks-otp-input"
                />
                <p className="ks-help-text">{t('auth.otpHint')}</p>
              </div>

              <div className="ks-otp-timers">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Clock size={14} />
                  {expirySeconds > 0
                    ? t('auth.expiresIn', { time: formatSecondsMMSS(expirySeconds) })
                    : t('auth.codeExpiredNote')}
                </span>
              </div>

              <button
                type="submit"
                disabled={loading || code.length !== 6}
                className="ks-btn ks-btn--primary"
                style={{ width: '100%' }}
              >
                {loading && <Loader2 size={16} className="ks-spin" />}
                {loading ? t('auth.verifyingBtn') : t('auth.verifyBtn')}
              </button>

              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <button
                  type="button"
                  onClick={handleResend}
                  disabled={resendCooldown > 0 || resending}
                  className="ks-btn ks-btn--outline ks-btn--sm"
                >
                  {resending ? <Loader2 size={14} className="ks-spin" /> : <RefreshCw size={14} />}
                  {resendCooldown > 0
                    ? t('auth.resendCooldown', { seconds: resendCooldown })
                    : t('auth.resendBtn')}
                </button>

                <button
                  type="button"
                  onClick={() => switchView('login')}
                  className="ks-btn ks-btn--ghost ks-btn--sm"
                >
                  {t('auth.backToSignIn')}
                </button>
              </div>
            </form>
          )}

          {/* Screen 1: Forgot Password */}
          {view === 'forgot' && (
            <form onSubmit={handleForgot} style={{ display: 'flex', flexDirection: 'column', gap: 15 }}>
              <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.55, color: 'var(--ks-ink-muted)' }}>
                {t('auth.forgotSubtitle')}
              </p>
              <div className="ks-field">
                <label htmlFor="fg-email" className="ks-label">
                  {t('auth.email')}
                </label>
                <input
                  id="fg-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={t('auth.emailPlaceholder')}
                  className="ks-input"
                />
              </div>
              <button type="submit" disabled={loading} className="ks-btn ks-btn--primary" style={{ width: '100%' }}>
                {loading ? <Loader2 size={16} className="ks-spin" /> : <Mail size={16} />}
                {t('auth.sendResetBtn')}
              </button>
              <button
                type="button"
                onClick={() => switchView('login')}
                className="ks-btn ks-btn--ghost"
              >
                {t('auth.backToSignIn')}
              </button>
            </form>
          )}

          {/* Screen 2: Check Your Email (Password Reset OTP) */}
          {(view === 'reset-otp' || view === 'reset') && (
            <form onSubmit={handleVerifyResetOtp} style={{ display: 'flex', flexDirection: 'column', gap: 15 }}>
              <div className="ks-alert-banner ks-alert-banner--info">
                <Mail size={17} style={{ flexShrink: 0, marginTop: 2 }} />
                <span>{t('auth.resetOtpSubtitle', { email: maskEmailAddress(email) })}</span>
              </div>

              <div className="ks-field">
                <label htmlFor="rs-code" className="ks-label">
                  {t('auth.resetCodeLabel')}
                </label>
                <input
                  id="rs-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  required
                  value={code}
                  onChange={(e) => handleOtpInputChange(e.target.value)}
                  onPaste={handleOtpPaste}
                  placeholder="••••••"
                  className="ks-otp-input"
                />
                <p className="ks-help-text">{t('auth.resetOtpHint')}</p>
              </div>

              <div className="ks-otp-timers">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Clock size={14} />
                  {expirySeconds > 0
                    ? t('auth.expiresIn', { time: formatSecondsMMSS(expirySeconds) })
                    : t('auth.codeExpiredNote')}
                </span>
              </div>

              <button
                type="submit"
                disabled={loading || code.length !== 6}
                className="ks-btn ks-btn--primary"
                style={{ width: '100%' }}
              >
                {loading && <Loader2 size={16} className="ks-spin" />}
                {t('auth.verifyResetCodeBtn')}
              </button>

              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <button
                  type="button"
                  onClick={handleResendPasswordReset}
                  disabled={resendCooldown > 0 || resending}
                  className="ks-btn ks-btn--outline ks-btn--sm"
                >
                  {resending ? <Loader2 size={14} className="ks-spin" /> : <RefreshCw size={14} />}
                  {resendCooldown > 0
                    ? t('auth.resendCooldown', { seconds: resendCooldown })
                    : t('auth.resendBtn')}
                </button>

                <button
                  type="button"
                  onClick={() => switchView('forgot')}
                  className="ks-btn ks-btn--ghost ks-btn--sm"
                >
                  {t('auth.changeEmailOrRetry')}
                </button>
              </div>
            </form>
          )}

          {/* Screen 3: Create New Password */}
          {view === 'reset-password' && (
            <form onSubmit={handleReset} style={{ display: 'flex', flexDirection: 'column', gap: 15 }}>
              <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.55, color: 'var(--ks-ink-muted)' }}>
                {t('auth.resetNewPwSubtitle')}
              </p>

              <div className="ks-field">
                <label htmlFor="rs-pw" className="ks-label">
                  {t('auth.newPassword')}
                </label>
                <div className="ks-pw-wrap">
                  <input
                    id="rs-pw"
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="ks-input"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                    className="ks-pw-toggle"
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, fontSize: 12 }}>
                  <span style={{ color: pwChecks.length ? 'var(--ks-green-deep)' : 'var(--ks-ink-muted)', fontWeight: pwChecks.length ? 700 : 500 }}>
                    · {t('auth.pwRuleLen')}
                  </span>
                  <span style={{ color: pwChecks.upper ? 'var(--ks-green-deep)' : 'var(--ks-ink-muted)', fontWeight: pwChecks.upper ? 700 : 500 }}>
                    · {t('auth.pwRuleUpper')}
                  </span>
                  <span style={{ color: pwChecks.lower ? 'var(--ks-green-deep)' : 'var(--ks-ink-muted)', fontWeight: pwChecks.lower ? 700 : 500 }}>
                    · {t('auth.pwRuleLower')}
                  </span>
                  <span style={{ color: pwChecks.digit ? 'var(--ks-green-deep)' : 'var(--ks-ink-muted)', fontWeight: pwChecks.digit ? 700 : 500 }}>
                    · {t('auth.pwRuleDigit')}
                  </span>
                </div>
              </div>

              <div className="ks-field">
                <label htmlFor="rs-confirm" className="ks-label">
                  {t('auth.confirmPassword')}
                </label>
                <div className="ks-pw-wrap">
                  <input
                    id="rs-confirm"
                    type={showConfirmPassword ? 'text' : 'password'}
                    required
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="ks-input"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword((prev) => !prev)}
                    aria-label={showConfirmPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                    className="ks-pw-toggle"
                  >
                    {showConfirmPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
                {confirmPassword.length > 0 && (
                  <div
                    style={{
                      fontSize: 12,
                      fontWeight: 700,
                      color: passwordsMatch ? 'var(--ks-green-deep)' : 'var(--ks-terracotta)',
                    }}
                  >
                    {passwordsMatch ? t('auth.passwordsMatch') : t('auth.passwordsMismatch')}
                  </div>
                )}
              </div>

              <button type="submit" disabled={loading} className="ks-btn ks-btn--primary" style={{ width: '100%' }}>
                {loading ? <Loader2 size={16} className="ks-spin" /> : <Lock size={16} />}
                {t('auth.resetBtn')}
              </button>

              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setSuccessMsg(null);
                  setView('reset-otp');
                }}
                className="ks-btn ks-btn--ghost ks-btn--sm"
              >
                {t('auth.resendBtn')} / {t('auth.resetCodeLabel')}
              </button>
            </form>
          )}

          {/* Screen 4: Reset Success */}
          {view === 'reset-success' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16, textAlign: 'center', paddingTop: 6 }}>
              <div
                style={{
                  width: 56,
                  height: 56,
                  borderRadius: '50%',
                  margin: '0 auto',
                  backgroundColor: '#EDF6F1',
                  color: 'var(--ks-green-deep)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <CheckCircle2 size={30} />
              </div>
              <p style={{ margin: 0, fontSize: 15.5, fontWeight: 700, color: 'var(--ks-deep-green)', lineHeight: 1.55 }}>
                {t('auth.resetSuccessBody')}
              </p>
              <button
                type="button"
                onClick={() => switchView('login')}
                className="ks-btn ks-btn--primary"
                style={{ width: '100%' }}
              >
                {t('auth.returnToSignIn')}
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="ks-auth-footer">{t('auth.footerSecurity')}</div>
    </div>
  );
}
