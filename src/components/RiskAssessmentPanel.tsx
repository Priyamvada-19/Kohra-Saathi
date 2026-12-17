import { useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, Clock, Info, MapPin } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { JourneyAssessment } from '../types/kohra';
import { formatDuration, formatIST, formatNumber, formatVisibility, getRiskPalette } from '../utils/riskStyles';

interface RiskAssessmentPanelProps {
  assessment: JourneyAssessment;
  routeProvider?: string;
  isFallback?: boolean;
  providerNotice?: string;
  distanceKm?: number;
  durationMin?: number;
  onSelectSegment?: (idx: number) => void;
}

export function RiskAssessmentPanel({
  assessment,
  routeProvider,
  isFallback,
  providerNotice,
  distanceKm,
  durationMin,
  onSelectSegment,
}: RiskAssessmentPanelProps) {
  const { t, i18n } = useTranslation();
  const [openCards, setOpenCards] = useState<Record<string, boolean>>({});
  const toggleDisclosure = (key: string) =>
    setOpenCards((prev) => ({ ...prev, [key]: !prev[key] }));

  const palette = getRiskPalette(assessment.risk_category);
  const firstConf = assessment.segments[0]?.confidence;
  const highestSummary = assessment.highest_risk_segment_summary;
  const representativeSeg =
    (highestSummary
      ? assessment.segments.find((s) => s.segment_index === highestSummary.segment_index)
      : undefined) || assessment.segments[0];
  const fallbackActive = Boolean(isFallback || routeProvider?.toLowerCase().includes('fallback'));
  const unavailableText = t('common.unavailable');
  const translatedRiskCat = t(`risk.categories.${assessment.risk_category}`, {
    defaultValue: palette.label,
  });

  // Derive visibility value strictly from highest-risk segment or first segment with data (never fabricated)
  const visValues = assessment.segments
    .map((s) => s.factors?.visibility?.inputs_used?.visibility_m)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  const lowestVisM = visValues.length > 0 ? Math.min(...visValues) : null;
  const displayVisM = highestSummary?.forecast_visibility_m ?? lowestVisM;

  const factorEntries = [
    { key: 'visibility', label: t('risk.factors.visibility'), weight: '35%' },
    { key: 'weather', label: t('risk.factors.weather'), weight: '20%' },
    { key: 'reported_hazard', label: t('risk.factors.reported_hazard'), weight: '20%' },
    { key: 'time_environment', label: t('risk.factors.time_environment'), weight: '10%' },
    { key: 'local_historical', label: t('risk.factors.local_historical'), weight: '15%' },
  ];

  return (
    <section className="ks-card ks-animate-in" style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Top Provenance & Route Summary */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          paddingBottom: 14,
          borderBottom: '1px solid var(--ks-border)',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 8,
            fontSize: 12.5,
            color: 'var(--ks-ink-muted)',
          }}
        >
          <span style={{ fontWeight: 700, color: 'var(--ks-ink)' }}>{assessment.data_status}</span>
          <span aria-hidden="true">·</span>
          <span className="ks-mono" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Clock size={13} style={{ color: 'var(--ks-teal-deep)' }} />
            {t('risk.updatedLabel', { time: formatIST(assessment.last_updated_iso, i18n.language, unavailableText) })}
          </span>
          {routeProvider && (
            <>
              <span aria-hidden="true">·</span>
              <span style={{ fontWeight: 600, color: fallbackActive ? 'var(--ks-amber-deep)' : 'var(--ks-ink)' }}>
                {routeProvider}
                {fallbackActive && !routeProvider.toLowerCase().includes('fallback')
                  ? ` ${t('risk.fallbackTag')}`
                  : ''}
              </span>
            </>
          )}
        </div>

        {(distanceKm !== undefined || durationMin !== undefined) && (
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 18,
              backgroundColor: 'var(--ks-bg-page)',
              border: '1px solid var(--ks-border)',
              borderRadius: 10,
              padding: '8px 14px',
              fontSize: 12.5,
            }}
          >
            {distanceKm !== undefined && (
              <div>
                <div style={{ fontSize: 11, color: 'var(--ks-ink-soft)' }}>{t('risk.routeDistance')}</div>
                <div className="ks-mono" style={{ fontWeight: 700, color: 'var(--ks-ink)' }}>
                  {formatNumber(distanceKm, i18n.language, 1)} {t('common.km')}
                </div>
              </div>
            )}
            {durationMin !== undefined && (
              <div>
                <div style={{ fontSize: 11, color: 'var(--ks-ink-soft)' }}>{t('risk.estTravelTime')}</div>
                <div className="ks-mono" style={{ fontWeight: 700, color: 'var(--ks-ink)' }}>
                  {formatDuration(durationMin, i18n.language)}
                </div>
              </div>
            )}
            <div>
              <div style={{ fontSize: 11, color: 'var(--ks-ink-soft)' }}>{t('risk.segmentsValid')}</div>
              <div className="ks-mono" style={{ fontWeight: 700, color: 'var(--ks-ink)' }}>
                {formatNumber(assessment.total_segment_count - assessment.incomplete_segment_count, i18n.language)}/
                {formatNumber(assessment.total_segment_count, i18n.language)} {t('risk.validSuffix')}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 4 Plain-Language Metric Cards with SVG Gauges & Expandable Disclosures */}
      <div className="ks-risk-grid">
        {/* Card 1: Overall Journey Risk */}
        <article className="ks-metric-card ks-metric-card--highlight">
          <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ks-ink-soft)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            {t('risk.overallTitle')}
          </div>
          <div className="ks-gauge-row">
            {assessment.risk_score !== null && (
              <svg className="ks-gauge-svg" viewBox="0 0 54 54" aria-hidden="true">
                <circle className="ks-gauge-track" cx="27" cy="27" r="22" />
                <circle
                  className="ks-gauge-fill"
                  cx="27"
                  cy="27"
                  r="22"
                  stroke={palette.hex}
                  strokeDasharray="138.23"
                  strokeDashoffset={138.23 * (1 - Math.min(100, Math.max(0, assessment.risk_score)) / 100)}
                />
              </svg>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div className={`ks-metric-value ${palette.textClass}`}>
                {assessment.risk_score !== null
                  ? `${formatNumber(assessment.risk_score, i18n.language)}/100`
                  : t('risk.categories.Incomplete')}
              </div>
              <span
                className={`${palette.bgSoftClass} ${palette.borderClass} ${palette.textClass}`}
                style={{
                  alignSelf: 'flex-start',
                  borderWidth: 1,
                  borderStyle: 'solid',
                  borderRadius: 7,
                  padding: '2px 9px',
                  fontSize: 11.5,
                  fontWeight: 700,
                }}
              >
                {translatedRiskCat}
              </span>
            </div>
          </div>
          <p className="ks-help-text">{t('risk.overallFriendly')}</p>
          <button
            type="button"
            className="ks-disclosure-btn"
            aria-expanded={Boolean(openCards.overall)}
            onClick={() => toggleDisclosure('overall')}
          >
            {t('risk.whatDoesThisMean')}
            {openCards.overall ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {openCards.overall && <div className="ks-disclosure-box">{t('risk.meaningOverall')}</div>}
        </article>

        {/* Card 2: Fog Confidence Index */}
        <article className="ks-metric-card ks-metric-card--highlight">
          <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ks-ink-soft)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            {t('risk.confidenceTitle')}
          </div>
          <div className="ks-gauge-row">
            <svg className="ks-gauge-svg" viewBox="0 0 54 54" aria-hidden="true">
              <circle className="ks-gauge-track" cx="27" cy="27" r="22" />
              <circle
                className="ks-gauge-fill"
                cx="27"
                cy="27"
                r="22"
                stroke="#173B32"
                strokeDasharray="138.23"
                strokeDashoffset={138.23 * (1 - Math.min(100, Math.max(0, assessment.confidence_score)) / 100)}
              />
            </svg>
            <div className="ks-metric-value" style={{ color: 'var(--ks-forest)' }}>
              {formatNumber(assessment.confidence_score, i18n.language)}/100
            </div>
          </div>
          <p className="ks-help-text">{t('risk.confidenceFriendly')}</p>
          <button
            type="button"
            className="ks-disclosure-btn"
            aria-expanded={Boolean(openCards.confidence)}
            onClick={() => toggleDisclosure('confidence')}
          >
            {t('risk.whatDoesThisMean')}
            {openCards.confidence ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {openCards.confidence && <div className="ks-disclosure-box">{t('risk.meaningConfidence')}</div>}
        </article>

        {/* Card 3: Forecast Visibility */}
        <article className="ks-metric-card">
          <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--ks-ink-soft)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            {t('risk.visibilityTitle')}
          </div>
          <div className="ks-metric-value" style={{ color: 'var(--ks-ink)' }}>
            {formatVisibility(displayVisM, i18n.language, unavailableText)}
          </div>
          <p className="ks-help-text">{t('risk.visibilityFriendly')}</p>
          <button
            type="button"
            className="ks-disclosure-btn"
            aria-expanded={Boolean(openCards.visibility)}
            onClick={() => toggleDisclosure('visibility')}
          >
            {t('risk.whatDoesThisMean')}
            {openCards.visibility ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {openCards.visibility && <div className="ks-disclosure-box">{t('risk.meaningVisibility')}</div>}
        </article>

        {/* Card 4: Highest-Risk Segment */}
        <article className="ks-metric-card">
          <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--ks-ink-soft)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            {t('risk.highestSegmentTitle')}
          </div>
          <div style={{ fontSize: 17, fontWeight: 800, color: 'var(--ks-ink)', lineHeight: 1.25 }}>
            {highestSummary ? highestSummary.label : unavailableText}
          </div>
          <p className="ks-help-text">{t('risk.highestSegmentFriendly')}</p>
          <button
            type="button"
            className="ks-disclosure-btn"
            aria-expanded={Boolean(openCards.highest)}
            onClick={() => toggleDisclosure('highest')}
          >
            {t('risk.whatDoesThisMean')}
            {openCards.highest ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {openCards.highest && <div className="ks-disclosure-box">{t('risk.meaningHighestSegment')}</div>}
        </article>
      </div>

      {/* Incomplete Warning */}
      {assessment.assessment_status === 'incomplete' && (
        <div className="ks-alert-banner ks-alert-banner--warning">
          <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 1 }} />
          <div>
            <div style={{ fontWeight: 800 }}>{t('risk.incompleteTitle')}</div>
            <div style={{ marginTop: 2 }}>
              {t('risk.incompleteBody', {
                missing: assessment.incomplete_segment_count,
                total: assessment.total_segment_count,
              })}
            </div>
          </div>
        </div>
      )}

      {/* Highest-Risk Segment Details & Primary Drivers */}
      {highestSummary && (
        <div className="ks-card--subtle" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
            }}
          >
            <div>
              <div style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--ks-amber-deep)' }}>
                {t('risk.highestSegmentTitle')}
              </div>
              <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--ks-ink)', marginTop: 2 }}>
                {highestSummary.label}{' '}
                <span className="ks-mono" style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--ks-ink-muted)' }}>
                  · {t('common.km')} {formatNumber(highestSummary.distance_from_start_km, i18n.language)} ·{' '}
                  {t('timeline.etaLabel', {
                    time: formatIST(highestSummary.estimated_arrival_iso, i18n.language, unavailableText),
                  })}
                </span>
              </div>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
              <div style={{ textAlign: 'right' }}>
                <div
                  className={`ks-mono ${getRiskPalette(highestSummary.risk_category).textClass}`}
                  style={{ fontSize: 14, fontWeight: 800 }}
                >
                  {highestSummary.risk_score !== null
                    ? `${formatNumber(highestSummary.risk_score, i18n.language)}/100 · ${t(
                        `risk.categories.${highestSummary.risk_category}`,
                        { defaultValue: highestSummary.risk_category },
                      )}`
                    : t('risk.categories.Incomplete')}
                </div>
                <div className="ks-mono" style={{ fontSize: 11.5, color: 'var(--ks-ink-muted)' }}>
                  {t('risk.visibilityTitle')}:{' '}
                  {formatVisibility(highestSummary.forecast_visibility_m, i18n.language, unavailableText)}
                  {highestSummary.weather_description ? ` · ${highestSummary.weather_description}` : ''}
                </div>
              </div>

              {onSelectSegment && (
                <button
                  type="button"
                  onClick={() => onSelectSegment(highestSummary.segment_index)}
                  className="ks-btn ks-btn--outline ks-btn--sm"
                >
                  <MapPin size={14} style={{ color: 'var(--ks-teal-deep)' }} />
                  {t('risk.focusOnMap')}
                </button>
              )}
            </div>
          </div>

          {highestSummary.primary_drivers && highestSummary.primary_drivers.length > 0 && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
                gap: 10,
                paddingTop: 10,
                borderTop: '1px solid var(--ks-border)',
              }}
            >
              {highestSummary.primary_drivers.slice(0, 2).map((drv, idx) => (
                <div
                  key={drv.name || `driver-${idx}`}
                  style={{
                    backgroundColor: '#FFFFFF',
                    border: '1px solid var(--ks-border)',
                    borderRadius: 10,
                    padding: '10px 12px',
                    fontSize: 12.5,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, color: 'var(--ks-ink)' }}>
                    <span>{drv.name}</span>
                    <span className="ks-mono" style={{ color: 'var(--ks-amber-deep)' }}>
                      {formatNumber(drv.score, i18n.language)}/100
                    </span>
                  </div>
                  <p style={{ margin: '5px 0 4px', color: 'var(--ks-ink-muted)', lineHeight: 1.45 }}>
                    {drv.explanation}
                  </p>
                  <div style={{ fontSize: 11, color: 'var(--ks-teal-deep)', fontWeight: 600 }}>
                    {t('risk.sourcePrefix')} {drv.source}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 5-Factor Breakdown Grid */}
      <div>
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            marginBottom: 10,
          }}
        >
          <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: 'var(--ks-ink)' }}>
            {t('risk.modelBreakdown')}
          </h3>
          <span className="ks-mono" style={{ fontSize: 11.5, color: 'var(--ks-ink-soft)' }}>
            R = 0.35V + 0.20W + 0.20H + 0.10T + 0.15L
          </span>
        </div>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
            gap: 10,
          }}
        >
          {factorEntries.map((item) => {
            const val = assessment.summary_factors?.[item.key];
            const src = representativeSeg?.factors?.[item.key]?.source;
            return (
              <div
                key={item.key}
                style={{
                  backgroundColor: 'var(--ks-bg-page)',
                  border: '1px solid var(--ks-border)',
                  borderRadius: 10,
                  padding: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: 6,
                }}
              >
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--ks-ink-muted)' }}>
                    <span style={{ fontWeight: 600 }}>{item.label}</span>
                    <span className="ks-mono" style={{ color: 'var(--ks-teal-deep)', fontWeight: 700 }}>
                      {item.weight}
                    </span>
                  </div>
                  <div className="ks-mono" style={{ marginTop: 6, fontSize: 19, fontWeight: 800, color: 'var(--ks-ink)' }}>
                    {val !== null && val !== undefined
                      ? `${formatNumber(val, i18n.language)}/100`
                      : t('common.notApplicable')}
                  </div>
                  <div className="ks-progress-track" style={{ marginTop: 7 }}>
                    <div
                      className="ks-progress-fill"
                      style={{
                        width: `${Math.min(100, Math.max(0, val ?? 0))}%`,
                        backgroundColor: 'var(--ks-saffron)',
                      }}
                    />
                  </div>
                </div>
                {src && (
                  <div
                    style={{
                      fontSize: 10.5,
                      color: 'var(--ks-ink-soft)',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                    title={src}
                  >
                    {src}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Independent Fog Confidence Dimensions */}
      {firstConf && (
        <div style={{ paddingTop: 14, borderTop: '1px solid var(--ks-border)', display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8, fontSize: 12.5 }}>
            <span style={{ fontWeight: 700, color: 'var(--ks-ink)' }}>{t('risk.confidenceDimensions')}</span>
            {firstConf.summary && <span style={{ color: 'var(--ks-teal-deep)', fontWeight: 600 }}>{firstConf.summary}</span>}
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))',
              gap: 8,
              fontSize: 12,
            }}
          >
            <div style={{ backgroundColor: 'var(--ks-bg-page)', borderRadius: 8, padding: '7px 10px' }}>
              <span style={{ color: 'var(--ks-ink-muted)' }}>{t('risk.dimFreshness')}: </span>
              <strong className="ks-mono">{formatNumber(firstConf.freshness_score, i18n.language)}</strong>
            </div>
            <div style={{ backgroundColor: 'var(--ks-bg-page)', borderRadius: 8, padding: '7px 10px' }}>
              <span style={{ color: 'var(--ks-ink-muted)' }}>{t('risk.dimReliability')}: </span>
              <strong className="ks-mono">{formatNumber(firstConf.source_reliability_score, i18n.language)}</strong>
            </div>
            <div style={{ backgroundColor: 'var(--ks-bg-page)', borderRadius: 8, padding: '7px 10px' }}>
              <span style={{ color: 'var(--ks-ink-muted)' }}>{t('risk.dimCompleteness')}: </span>
              <strong className="ks-mono">{formatNumber(firstConf.completeness_score, i18n.language)}%</strong>
            </div>
            <div style={{ backgroundColor: 'var(--ks-bg-page)', borderRadius: 8, padding: '7px 10px' }}>
              <span style={{ color: 'var(--ks-ink-muted)' }}>{t('risk.dimSpatial')}: </span>
              <strong className="ks-mono">{formatNumber(firstConf.spatial_coverage_score, i18n.language)}</strong>
            </div>
            <div style={{ backgroundColor: 'var(--ks-bg-page)', borderRadius: 8, padding: '7px 10px' }}>
              <span style={{ color: 'var(--ks-ink-muted)' }}>{t('risk.dimAgreement')}: </span>
              <strong className="ks-mono">{formatNumber(firstConf.source_agreement_score, i18n.language)}</strong>
            </div>
          </div>

          {assessment.confidence_reasons && assessment.confidence_reasons.length > 0 && (
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 11.5, color: 'var(--ks-ink-muted)', lineHeight: 1.5 }}>
              {assessment.confidence_reasons.map((reason, idx) => (
                <li key={`conf-reason-${idx}`}>{reason}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="ks-alert-banner ks-alert-banner--info" style={{ fontSize: 11.5 }}>
        <Info size={16} style={{ flexShrink: 0, marginTop: 1 }} />
        <div>
          <div>{assessment.model_disclaimer}</div>
          <div style={{ marginTop: 3, opacity: 0.9 }}>
            {t('risk.forecastDisclaimer')}
            {providerNotice ? ` ${providerNotice}` : ''}
          </div>
        </div>
      </div>
    </section>
  );
}
