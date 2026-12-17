import { AlertCircle, Clock, Droplets, Eye, Thermometer, Wind } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { SegmentAssessment } from '../types/kohra';
import { formatIST, formatNumber, formatVisibility, getRiskPalette } from '../utils/riskStyles';
import { WeatherConditionIcon } from './WeatherConditionIcon';

interface JourneyTimelineProps {
  segments: SegmentAssessment[];
  selectedSegmentIndex: number | null;
  highestRiskSegmentIndex?: number | null;
  onSelectSegment: (idx: number) => void;
}

export function JourneyTimeline({
  segments,
  selectedSegmentIndex,
  highestRiskSegmentIndex = null,
  onSelectSegment,
}: JourneyTimelineProps) {
  const { t, i18n } = useTranslation();
  const activeSegment =
    segments.find((s) => s.segment_index === selectedSegmentIndex) || segments[0] || null;
  const unavailableText = t('common.unavailable');

  if (!segments.length) {
    return null;
  }

  return (
    <section className="ks-card ks-animate-in" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div>
          <h3 className="ks-display" style={{ margin: 0, fontSize: 19, fontWeight: 700, color: 'var(--ks-ink)' }}>
            {t('timeline.title')}
          </h3>
          <p className="ks-help-text" style={{ marginTop: 4 }}>
            {t('timeline.subtitle')}
          </p>
        </div>
        <span
          className="ks-mono"
          style={{
            fontSize: 12,
            fontWeight: 700,
            color: 'var(--ks-forest)',
            backgroundColor: 'var(--ks-mist-sage-soft)',
            border: '1px solid #C8D7D0',
            borderRadius: 8,
            padding: '4px 10px',
          }}
        >
          {t('timeline.checkpointsCount', { count: segments.length })}
        </span>
      </div>

      {/* Horizontal / Grid Checkpoint Cards */}
      <div className="ks-timeline-grid">
        {segments.map((seg) => {
          const palette = getRiskPalette(seg.risk_category);
          const isSelected = activeSegment?.segment_index === seg.segment_index;
          const isHighest = highestRiskSegmentIndex !== null && seg.segment_index === highestRiskSegmentIndex;
          const vis = seg.factors?.visibility?.inputs_used?.visibility_m;
          const catText = t(`risk.categories.${seg.risk_category}`, { defaultValue: seg.risk_category });

          return (
            <button
              key={seg.segment_index}
              type="button"
              onClick={() => onSelectSegment(seg.segment_index)}
              className={`ks-seg-card ${isSelected ? 'ks-seg-card--selected' : ''}`}
              style={
                !isSelected && isHighest
                  ? { borderColor: 'rgba(196, 55, 55, 0.55)' }
                  : undefined
              }
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span className="ks-mono" style={{ fontSize: 11.5, color: 'var(--ks-ink-muted)' }}>
                  {t('common.km')} {formatNumber(seg.distance_from_start_km, i18n.language)}
                </span>
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    color: isHighest ? '#C43737' : 'var(--ks-forest)',
                  }}
                >
                  {isHighest
                    ? t('timeline.peakRiskTag')
                    : seg.data_type === 'observed'
                      ? t('timeline.observedTag')
                      : t('timeline.forecastTag')}
                </span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginTop: 6 }}>
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: 14.5,
                      fontWeight: 800,
                      color: 'var(--ks-ink)',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                    title={seg.label}
                  >
                    {seg.label}
                  </div>
                  <div className={`ks-mono ${palette.textClass}`} style={{ fontSize: 13.5, fontWeight: 800, marginTop: 2 }}>
                    {seg.risk_score !== null
                      ? `${formatNumber(seg.risk_score, i18n.language)}/100 · ${catText}`
                      : t('risk.categories.Incomplete')}
                  </div>
                </div>
                <WeatherConditionIcon
                  description={seg.weather_description}
                  visibilityM={vis ?? null}
                  size={30}
                />
              </div>

              {seg.weather_description && (
                <div style={{ marginTop: 5, fontSize: 12, color: 'var(--ks-ink-muted)' }}>
                  {seg.weather_description}
                </div>
              )}

              <div
                style={{
                  marginTop: 9,
                  paddingTop: 8,
                  borderTop: '1px solid var(--ks-border)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: 11.5,
                  color: 'var(--ks-ink-soft)',
                }}
              >
                <span className="ks-mono">{formatVisibility(vis, i18n.language, unavailableText)}</span>
                <span className="ks-mono">
                  {t('risk.confidenceTitle')}: {formatNumber(seg.confidence.overall_confidence, i18n.language)}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Selected Segment Detail Inspector */}
      {activeSegment && (
        <div className="ks-card--subtle" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              paddingBottom: 12,
              borderBottom: '1px solid var(--ks-border)',
            }}
          >
            <div>
              <div className="ks-mono" style={{ fontSize: 11.5, color: 'var(--ks-ink-soft)' }}>
                {t('timeline.checkpointMeta', {
                  num: activeSegment.segment_index + 1,
                  km: formatNumber(activeSegment.distance_from_start_km, i18n.language),
                })}{' '}
                · {formatNumber(activeSegment.latitude, i18n.language, 4)}°N,{' '}
                {formatNumber(activeSegment.longitude, i18n.language, 4)}°E
                {highestRiskSegmentIndex === activeSegment.segment_index ? ` · ${t('timeline.peakRiskTag')}` : ''}
              </div>
              <h4 className="ks-display" style={{ margin: '4px 0 0', fontSize: 17.5, fontWeight: 700, color: 'var(--ks-ink)' }}>
                {activeSegment.label}
                {activeSegment.weather_description ? (
                  <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ks-forest)', marginLeft: 8, fontFamily: 'var(--font-sans)' }}>
                    · {activeSegment.weather_description}
                  </span>
                ) : null}
              </h4>
            </div>

            <div style={{ fontSize: 12, color: 'var(--ks-ink-muted)', textAlign: 'right' }}>
              <div className="ks-mono" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 700, color: 'var(--ks-ink)' }}>
                <Clock size={14} style={{ color: 'var(--ks-teal-deep)' }} />
                {t('timeline.etaLabel', {
                  time: formatIST(activeSegment.estimated_arrival_iso, i18n.language, unavailableText),
                })}
              </div>
              <div className="ks-mono" style={{ fontSize: 11, marginTop: 2 }}>
                {activeSegment.source_name} · {formatIST(activeSegment.source_timestamp_iso, i18n.language, unavailableText)}
              </div>
            </div>
          </div>

          {activeSegment.is_stale && (
            <div className="ks-alert-banner ks-alert-banner--warning">
              <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>{t('timeline.staleWarning', { minutes: activeSegment.confidence.age_minutes })}</span>
            </div>
          )}

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
              gap: 10,
            }}
          >
            <div style={{ backgroundColor: '#FFFFFF', border: '1px solid var(--ks-border)', borderRadius: 10, padding: 11 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--ks-ink-muted)' }}>
                <Eye size={14} style={{ color: 'var(--ks-teal-deep)' }} />
                {t('risk.visibilityTitle')}
              </div>
              <div className="ks-mono" style={{ marginTop: 4, fontSize: 15, fontWeight: 800, color: 'var(--ks-ink)' }}>
                {formatVisibility(activeSegment.factors?.visibility?.inputs_used?.visibility_m, i18n.language, unavailableText)}
              </div>
            </div>

            <div style={{ backgroundColor: '#FFFFFF', border: '1px solid var(--ks-border)', borderRadius: 10, padding: 11 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--ks-ink-muted)' }}>
                <Thermometer size={14} style={{ color: 'var(--ks-amber-deep)' }} />
                {t('timeline.tempDew')}
              </div>
              <div className="ks-mono" style={{ marginTop: 4, fontSize: 15, fontWeight: 800, color: 'var(--ks-ink)' }}>
                {activeSegment.factors?.weather?.inputs_used?.temperature_c ?? t('common.notApplicable')}°C /{' '}
                {activeSegment.factors?.weather?.inputs_used?.dew_point_c ?? t('common.notApplicable')}°C
              </div>
            </div>

            <div style={{ backgroundColor: '#FFFFFF', border: '1px solid var(--ks-border)', borderRadius: 10, padding: 11 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--ks-ink-muted)' }}>
                <Droplets size={14} style={{ color: 'var(--ks-teal-deep)' }} />
                {t('timeline.humidityPrecip')}
              </div>
              <div className="ks-mono" style={{ marginTop: 4, fontSize: 15, fontWeight: 800, color: 'var(--ks-ink)' }}>
                {activeSegment.factors?.weather?.inputs_used?.humidity_pct ?? t('common.notApplicable')}% ·{' '}
                {activeSegment.factors?.weather?.inputs_used?.precipitation_mm ?? 0} mm
              </div>
            </div>

            <div style={{ backgroundColor: '#FFFFFF', border: '1px solid var(--ks-border)', borderRadius: 10, padding: 11 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--ks-ink-muted)' }}>
                <Wind size={14} style={{ color: 'var(--ks-ink-soft)' }} />
                {t('dashboard.windSpeed')}
              </div>
              <div className="ks-mono" style={{ marginTop: 4, fontSize: 15, fontWeight: 800, color: 'var(--ks-ink)' }}>
                {activeSegment.factors?.weather?.inputs_used?.wind_speed_kmh ?? t('common.notApplicable')} km/h
              </div>
            </div>
          </div>

          {activeSegment.confidence.summary && (
            <div className="ks-alert-banner ks-alert-banner--info" style={{ fontSize: 12 }}>
              <div>
                <strong>
                  {t('timeline.segConfidence', { score: activeSegment.confidence.overall_confidence })}
                </strong>{' '}
                {activeSegment.confidence.summary}
              </div>
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 12.5, fontWeight: 800, color: 'var(--ks-ink)' }}>
              {t('timeline.factorDetails')}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 10 }}>
              {Object.entries(activeSegment.factors).map(([key, fac]) => (
                <div
                  key={key}
                  style={{
                    backgroundColor: '#FFFFFF',
                    border: '1px solid var(--ks-border)',
                    borderRadius: 10,
                    padding: 12,
                    fontSize: 12.5,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, color: 'var(--ks-ink)' }}>
                    <span>{fac.name}</span>
                    <span className="ks-mono" style={{ color: 'var(--ks-amber-deep)' }}>
                      {fac.score !== null ? `${formatNumber(fac.score, i18n.language)}/100` : unavailableText}
                    </span>
                  </div>
                  <p style={{ margin: '5px 0 4px', color: 'var(--ks-ink-muted)', lineHeight: 1.45 }}>
                    {fac.explanation}
                  </p>
                  {fac.source && (
                    <div style={{ fontSize: 11, color: 'var(--ks-teal-deep)', fontWeight: 600 }}>
                      {t('risk.sourcePrefix')} {fac.source}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
