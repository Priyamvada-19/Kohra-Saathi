import { getLanguageMeta } from '../i18n/languages';

export function getRiskPalette(category: string | null | undefined) {
  switch (category) {
    case 'Low':
      return {
        hex: '#1D684A',
        textClass: 'ks-risk-low',
        borderClass: 'ks-risk-border-low',
        bgSoftClass: 'ks-risk-bg-low',
        label: 'Low Risk',
      };
    case 'Moderate':
      return {
        hex: '#D99A43',
        textClass: 'ks-risk-mod',
        borderClass: 'ks-risk-border-mod',
        bgSoftClass: 'ks-risk-bg-mod',
        label: 'Moderate Risk',
      };
    case 'High':
      return {
        hex: '#CC6324',
        textClass: 'ks-risk-high',
        borderClass: 'ks-risk-border-high',
        bgSoftClass: 'ks-risk-bg-high',
        label: 'High Risk',
      };
    case 'Very High':
      return {
        hex: '#C43737',
        textClass: 'ks-risk-vhigh',
        borderClass: 'ks-risk-border-vhigh',
        bgSoftClass: 'ks-risk-bg-vhigh',
        label: 'Very High Risk',
      };
    default:
      return {
        hex: '#8A9A94',
        textClass: 'ks-risk-inc',
        borderClass: 'ks-risk-border-inc',
        bgSoftClass: 'ks-risk-bg-inc',
        label: 'Incomplete',
      };
  }
}

export function formatNumber(value: number | null | undefined, locale = 'en', decimals?: number): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const bcp47 = getLanguageMeta(locale).bcp47;
  try {
    return new Intl.NumberFormat(bcp47, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(value);
  } catch {
    return decimals !== undefined ? value.toFixed(decimals) : String(value);
  }
}

export function formatDuration(minutes: number, locale = 'en'): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return '—';
  const hrs = Math.floor(minutes / 60);
  const mins = Math.round(minutes % 60);
  if (hrs === 0) return `${formatNumber(mins, locale, 0)}m`;
  return `${formatNumber(hrs, locale, 0)}h ${formatNumber(mins, locale, 0)}m`;
}

export function formatVisibility(meters: number | null | undefined, locale = 'en', unavailableText = 'Unavailable'): string {
  if (meters === null || meters === undefined || !Number.isFinite(meters)) return unavailableText;
  if (meters < 1000) return `${formatNumber(Math.round(meters), locale, 0)} m`;
  return `${formatNumber(Number((meters / 1000).toFixed(1)), locale, 1)} km`;
}

export function formatIST(iso: string | null | undefined, locale = 'en', unavailableText = 'Unavailable'): string {
  if (!iso) return unavailableText;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return unavailableText;
  const bcp47 = getLanguageMeta(locale).bcp47;
  try {
    return (
      new Intl.DateTimeFormat(bcp47, {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      }).format(d) + ' IST'
    );
  } catch {
    return (
      d.toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      }) + ' IST'
    );
  }
}

export function formatTravelMode(mode: string): string {
  switch (mode) {
    case 'car':
      return 'Car / SUV';
    case 'bus':
      return 'Bus / Coach';
    case 'two_wheeler':
      return 'Two-Wheeler';
    default:
      return 'Other Road Travel';
  }
}
