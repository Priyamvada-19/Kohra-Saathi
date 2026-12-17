import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, Info, Loader2, Play } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../services/api';
import type {
  IndiaPlace,
  SimulationComparison,
  SimulationResponse,
  TravelMode,
} from '../types/kohra';
import { formatDuration, formatIST, formatNumber, formatVisibility } from '../utils/riskStyles';

interface DepartureSimulatorProps {
  origin: IndiaPlace | null;
  destination: IndiaPlace | null;
  travelMode: TravelMode;
  baseDate: string; // YYYY-MM-DD (IST)
  baseTime: string; // HH:MM (IST)
  onSelectSegment?: (segmentIndex: number) => void;
  onSimulationComplete?: (simulation: SimulationResponse | null) => void;
}

interface AlternativeDraft {
  enabled: boolean;
  offsetHours: number | null;
  timeStr: string;
  dayOffset: 0 | 1;
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function parseIstDateTimeMs(dateStr: string, timeStr: string, dayOffset = 0): number | null {
  if (!dateStr || !timeStr) return null;
  const parsed = new Date(`${dateStr}T${timeStr}:00+05:30`);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.getTime() + dayOffset * 24 * 60 * 60 * 1000;
}

function getIstPartsFromMs(ms: number): { dateStr: string; timeStr: string } {
  const ist = new Date(ms + IST_OFFSET_MS);
  const year = ist.getUTCFullYear();
  const month = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const day = String(ist.getUTCDate()).padStart(2, '0');
  const hours = String(ist.getUTCHours()).padStart(2, '0');
  const mins = String(ist.getUTCMinutes()).padStart(2, '0');
  return {
    dateStr: `${year}-${month}-${day}`,
    timeStr: `${hours}:${mins}`,
  };
}

function computeShiftedDraft(
  baseDate: string,
  baseTime: string,
  offsetHours: number,
  enabled = true,
): AlternativeDraft {
  const baseMs = parseIstDateTimeMs(baseDate, baseTime, 0);
  if (baseMs === null) {
    return { enabled, offsetHours, timeStr: '08:00', dayOffset: 0 };
  }
  const shiftedMs = baseMs + offsetHours * 60 * 60 * 1000;
  const origParts = getIstPartsFromMs(baseMs);
  const shiftedParts = getIstPartsFromMs(shiftedMs);
  const dayOffset: 0 | 1 = shiftedParts.dateStr > origParts.dateStr ? 1 : 0;
  return {
    enabled,
    offsetHours,
    timeStr: shiftedParts.timeStr,
    dayOffset,
  };
}

function formatHourDiffLabel(origIso: string, targetIso: string, baselineLabel: string): string {
  const origMs = new Date(origIso).getTime();
  const targetMs = new Date(targetIso).getTime();
  if (!Number.isFinite(origMs) || !Number.isFinite(targetMs)) return '';
  const diffMin = Math.round((targetMs - origMs) / 60000);
  if (diffMin === 0) return baselineLabel;
  const sign = diffMin > 0 ? '+' : '-';
  const absMin = Math.abs(diffMin);
  const h = Math.floor(absMin / 60);
  const m = absMin % 60;
  if (m === 0) return `${sign}${h}h`;
  return `${sign}${h}h ${m}m`;
}

function getCategoryColorClass(category: string): string {
  switch (category) {
    case 'Low':
      return 'ks-sim-color-low';
    case 'Moderate':
      return 'ks-sim-color-mod';
    case 'High':
      return 'ks-sim-color-high';
    case 'Very High':
      return 'ks-sim-color-vhigh';
    default:
      return 'ks-sim-color-inc';
  }
}

function getCategoryBarColor(category: string): string {
  switch (category) {
    case 'Low':
      return '#1D684A';
    case 'Moderate':
      return '#D99A43';
    case 'High':
      return '#CC6324';
    case 'Very High':
      return '#C43737';
    default:
      return '#8A9A94';
  }
}

function getVisibilityBarColor(visM: number | null): string {
  if (visM === null || !Number.isFinite(visM)) return '#8A9A94';
  if (visM < 200) return '#C43737';
  if (visM < 500) return '#CC6324';
  if (visM < 1000) return '#D99A43';
  return '#2A6F5D';
}

export function DepartureSimulator({
  origin,
  destination,
  travelMode,
  baseDate,
  baseTime,
  onSelectSegment,
  onSimulationComplete,
}: DepartureSimulatorProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const unavailableText = t('simulator.unavailable');

  const effectiveDate = useMemo(() => baseDate || new Date().toISOString().slice(0, 10), [baseDate]);
  const effectiveTime = useMemo(() => baseTime || '06:00', [baseTime]);

  const [alt1, setAlt1] = useState<AlternativeDraft>(() =>
    computeShiftedDraft(effectiveDate, effectiveTime, 2, true),
  );
  const [alt2, setAlt2] = useState<AlternativeDraft>(() =>
    computeShiftedDraft(effectiveDate, effectiveTime, 4, true),
  );

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [simulation, setSimulation] = useState<SimulationResponse | null>(null);
  const [selectedAltWindowId, setSelectedAltWindowId] = useState<string>('alt_1');

  useEffect(() => {
    setAlt1((prev) =>
      prev.offsetHours !== null ? computeShiftedDraft(effectiveDate, effectiveTime, prev.offsetHours, prev.enabled) : prev,
    );
    setAlt2((prev) =>
      prev.offsetHours !== null ? computeShiftedDraft(effectiveDate, effectiveTime, prev.offsetHours, prev.enabled) : prev,
    );
  }, [effectiveDate, effectiveTime]);

  useEffect(() => {
    setSimulation(null);
    setError(null);
    onSimulationComplete?.(null);
  }, [origin?.latitude, origin?.longitude, destination?.latitude, destination?.longitude, travelMode, effectiveDate, effectiveTime]);

  const originalIso = useMemo(() => {
    const ms = parseIstDateTimeMs(effectiveDate, effectiveTime, 0);
    return ms !== null ? new Date(ms).toISOString() : null;
  }, [effectiveDate, effectiveTime]);

  const alt1Iso = useMemo(() => {
    const ms = parseIstDateTimeMs(effectiveDate, alt1.timeStr, alt1.dayOffset);
    return ms !== null ? new Date(ms).toISOString() : null;
  }, [effectiveDate, alt1.timeStr, alt1.dayOffset]);

  const alt2Iso = useMemo(() => {
    if (!alt2.enabled) return null;
    const ms = parseIstDateTimeMs(effectiveDate, alt2.timeStr, alt2.dayOffset);
    return ms !== null ? new Date(ms).toISOString() : null;
  }, [effectiveDate, alt2.enabled, alt2.timeStr, alt2.dayOffset]);

  const handleSimulate = async () => {
    if (!origin || !destination) {
      setError(t('planner.selectBothError'));
      return;
    }
    if (!originalIso || !alt1Iso) {
      setError(t('common.unavailable'));
      return;
    }

    const alt1DiffLabel = formatHourDiffLabel(originalIso, alt1Iso, t('simulator.baselineTag'));
    const windows: Array<{ id: string; isOriginal: boolean; label: string; departureIso: string }> = [
      {
        id: 'original',
        isOriginal: true,
        label: `${t('simulator.originalTag')} (${effectiveTime} IST)`,
        departureIso: originalIso,
      },
      {
        id: 'alt_1',
        isOriginal: false,
        label: `${t('simulator.alt1Tag')} (${alt1DiffLabel || alt1.timeStr + ' IST'})`,
        departureIso: alt1Iso,
      },
    ];

    if (alt2.enabled && alt2Iso) {
      const alt2DiffLabel = formatHourDiffLabel(originalIso, alt2Iso, t('simulator.baselineTag'));
      windows.push({
        id: 'alt_2',
        isOriginal: false,
        label: `${t('simulator.alt2Tag')} (${alt2DiffLabel || alt2.timeStr + ' IST'})`,
        departureIso: alt2Iso,
      });
    }

    setLoading(true);
    setError(null);
    try {
      const res = await api.simulateDepartures({
        originLat: origin.latitude,
        originLon: origin.longitude,
        originLabel: origin.shortName + (origin.state ? `, ${origin.state}` : ''),
        destLat: destination.latitude,
        destLon: destination.longitude,
        destinationLabel: destination.shortName + (destination.state ? `, ${destination.state}` : ''),
        travelMode,
        departureWindows: windows,
      });
      setSimulation(res);
      onSimulationComplete?.(res);
      const firstAlt = res.comparisons.find((c) => !c.isOriginal);
      if (firstAlt) {
        setSelectedAltWindowId(firstAlt.windowId);
      }
    } catch (err) {
      setError((err as Error).message || unavailableText);
    } finally {
      setLoading(false);
    }
  };

  const comparisons = simulation?.comparisons || [];
  const originalWindow = comparisons.find((c) => c.isOriginal) || null;
  const alternativeWindows = comparisons.filter((c) => !c.isOriginal);
  const activeAltWindow: SimulationComparison | null =
    alternativeWindows.find((w) => w.windowId === selectedAltWindowId) || alternativeWindows[0] || null;
  const recommendation = simulation?.recommendation;

  return (
    <section className="ks-sim-shell" aria-labelledby="ks-sim-heading">
      <div className="ks-sim-header">
        <div className="ks-sim-header-copy">
          <div className="ks-sim-eyebrow">{t('simulator.eyebrow')}</div>
          <h3 id="ks-sim-heading" className="ks-sim-title ks-display">
            {t('simulator.title')}
          </h3>
          <p className="ks-sim-subtitle">{t('simulator.subtitle')}</p>
        </div>
        <button
          type="button"
          onClick={handleSimulate}
          disabled={loading || !origin || !destination}
          className="ks-sim-run-btn"
        >
          {loading ? <Loader2 size={16} className="ks-sim-spin" /> : <Play size={16} />}
          {loading ? t('simulator.runningBtn') : t('simulator.runBtn')}
        </button>
      </div>

      {/* 3-Window Selector Controls */}
      <div className="ks-sim-selector-grid">
        <div className="ks-sim-selector-box ks-sim-selector-box--baseline">
          <div className="ks-sim-selector-top">
            <span className="ks-sim-tag ks-sim-tag--baseline">{t('simulator.originalTag')}</span>
            <span className="ks-sim-muted">{t('simulator.baselineTag')}</span>
          </div>
          <div className="ks-sim-input-row">
            <input
              type="time"
              aria-label={t('simulator.originalTag')}
              value={effectiveTime}
              readOnly
              className="ks-sim-time-input"
            />
          </div>
          <div className="ks-sim-ist-preview">
            <Clock size={13} />
            <span>{originalIso ? formatIST(originalIso, locale, unavailableText) : unavailableText}</span>
          </div>
          <div className="ks-sim-muted">{t('simulator.originalHelper', { date: effectiveDate })}</div>
        </div>

        {/* Alternative 1 */}
        <div className="ks-sim-selector-box">
          <div className="ks-sim-selector-top">
            <span className="ks-sim-tag ks-sim-tag--alt">{t('simulator.alt1Tag')}</span>
            <span className="ks-sim-muted">
              {originalIso && alt1Iso ? formatHourDiffLabel(originalIso, alt1Iso, t('simulator.baselineTag')) : ''}
            </span>
          </div>
          <div className="ks-sim-preset-row">
            {[1, 2, 3, 4].map((hrs) => (
              <button
                key={hrs}
                type="button"
                onClick={() => setAlt1(computeShiftedDraft(effectiveDate, effectiveTime, hrs, true))}
                className={`ks-sim-preset-btn ${alt1.offsetHours === hrs ? 'ks-sim-preset-btn--active' : ''}`}
              >
                +{hrs}h
              </button>
            ))}
          </div>
          <div className="ks-sim-input-row">
            <input
              type="time"
              aria-label={t('simulator.alt1Tag')}
              value={alt1.timeStr}
              onChange={(e) =>
                setAlt1((prev) => ({ ...prev, offsetHours: null, timeStr: e.target.value }))
              }
              className="ks-sim-time-input"
            />
            <select
              aria-label={t('simulator.sameDay')}
              value={alt1.dayOffset}
              onChange={(e) =>
                setAlt1((prev) => ({
                  ...prev,
                  offsetHours: null,
                  dayOffset: Number(e.target.value) === 1 ? 1 : 0,
                }))
              }
              className="ks-sim-day-select"
            >
              <option value={0}>{t('simulator.sameDay')}</option>
              <option value={1}>{t('simulator.nextDay')}</option>
            </select>
          </div>
          <div className="ks-sim-ist-preview">
            <Clock size={13} />
            <span>{alt1Iso ? formatIST(alt1Iso, locale, unavailableText) : unavailableText}</span>
          </div>
        </div>

        {/* Alternative 2 */}
        <div
          className={`ks-sim-selector-box ${!alt2.enabled ? 'ks-sim-selector-box--disabled' : ''}`}
        >
          <div className="ks-sim-selector-top">
            <span className="ks-sim-tag ks-sim-tag--alt">{t('simulator.alt2Tag')}</span>
            <button
              type="button"
              onClick={() => setAlt2((prev) => ({ ...prev, enabled: !prev.enabled }))}
              className="ks-sim-toggle-btn"
            >
              {alt2.enabled ? t('simulator.disable') : t('simulator.enable')}
            </button>
          </div>

          {alt2.enabled ? (
            <>
              <div className="ks-sim-preset-row">
                {[4, 6, 8, 12].map((hrs) => (
                  <button
                    key={hrs}
                    type="button"
                    onClick={() => setAlt2(computeShiftedDraft(effectiveDate, effectiveTime, hrs, true))}
                    className={`ks-sim-preset-btn ${alt2.offsetHours === hrs ? 'ks-sim-preset-btn--active' : ''}`}
                  >
                    +{hrs}h
                  </button>
                ))}
              </div>
              <div className="ks-sim-input-row">
                <input
                  type="time"
                  aria-label={t('simulator.alt2Tag')}
                  value={alt2.timeStr}
                  onChange={(e) =>
                    setAlt2((prev) => ({ ...prev, offsetHours: null, timeStr: e.target.value }))
                  }
                  className="ks-sim-time-input"
                />
                <select
                  aria-label={t('simulator.sameDay')}
                  value={alt2.dayOffset}
                  onChange={(e) =>
                    setAlt2((prev) => ({
                      ...prev,
                      offsetHours: null,
                      dayOffset: Number(e.target.value) === 1 ? 1 : 0,
                    }))
                  }
                  className="ks-sim-day-select"
                >
                  <option value={0}>{t('simulator.sameDay')}</option>
                  <option value={1}>{t('simulator.nextDay')}</option>
                </select>
              </div>
              <div className="ks-sim-ist-preview">
                <Clock size={13} />
                <span>{alt2Iso ? formatIST(alt2Iso, locale, unavailableText) : unavailableText}</span>
              </div>
            </>
          ) : (
            <div className="ks-sim-muted">{t('simulator.alt2DisabledNote')}</div>
          )}
        </div>
      </div>

      {error && <div className="ks-sim-error">{error}</div>}

      {simulation && comparisons.length > 0 && (
        <>
          <div className="ks-sim-provider-note">
            <span>
              {t('simulator.routeSummary', {
                distance: formatNumber(simulation.routeDistanceKm, locale, 1),
                duration: formatDuration(simulation.baseDurationMin, locale),
                provider: simulation.provider + (simulation.isFallback ? ` ${t('risk.fallbackTag')}` : ''),
              })}
            </span>
          </div>

          {recommendation && (
            <div className={`ks-sim-rec ks-sim-rec--${recommendation.status}`}>
              <div className="ks-sim-rec-head">
                {recommendation.status === 'alternative_lower_risk' ||
                recommendation.status === 'keep_original' ? (
                  <CheckCircle2 size={17} color="#1D684A" />
                ) : recommendation.status === 'insufficient_data' ? (
                  <AlertTriangle size={17} color="#C43737" />
                ) : (
                  <Info size={17} color="#965F14" />
                )}
                <span>{recommendation.headline}</span>
              </div>
              <p className="ks-sim-rec-body">{recommendation.explanation}</p>
              {recommendation.caveats && recommendation.caveats.length > 0 && (
                <ul className="ks-sim-caveats">
                  {recommendation.caveats.map((c, idx) => (
                    <li key={`cav-${idx}`}>{c}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Comparison Cards */}
          <div className="ks-sim-cards-grid">
            {comparisons.map((c) => {
              const comp = c.comparisonToOriginal;
              const verdict = comp?.verdict || (c.isOriginal ? 'baseline' : 'similar_risk');
              const isRec =
                recommendation?.recommendedWindowId === c.windowId &&
                recommendation.status === 'alternative_lower_risk';
              const riskDeltaText =
                !c.isOriginal && comp?.riskDelta !== null && comp?.riskDelta !== undefined
                  ? `${comp.riskDelta > 0 ? `+${comp.riskDelta}` : comp.riskDelta}`
                  : null;
              const translatedCat = t(`risk.categories.${c.riskCategory}`, { defaultValue: c.riskCategory });

              return (
                <article
                  key={c.windowId}
                  className={`ks-sim-card ${c.isOriginal ? 'ks-sim-card--baseline' : ''} ${isRec ? 'ks-sim-card--recommended' : ''}`}
                >
                  <div className="ks-sim-card-top">
                    <span className="ks-sim-card-title">{c.windowLabel}</span>
                    <span className={`ks-sim-verdict-pill ks-sim-verdict--${verdict}`}>
                      {comp?.verdictLabel || (c.isOriginal ? t('simulator.baselineTag') : '')}
                    </span>
                  </div>

                  <div className="ks-sim-score-row">
                    <div>
                      <div className={`ks-sim-score-num ${getCategoryColorClass(c.riskCategory)}`}>
                        {c.riskScore !== null
                          ? `${formatNumber(c.riskScore, locale)}/100`
                          : t('simulator.incomplete')}
                      </div>
                      <div className={`ks-sim-risk-cat ${getCategoryColorClass(c.riskCategory)}`}>
                        {translatedCat}
                      </div>
                    </div>
                    {riskDeltaText && (
                      <span
                        className={`ks-sim-delta-inline ${
                          (comp?.riskDelta ?? 0) <= -4
                            ? 'ks-sim-color-low'
                            : (comp?.riskDelta ?? 0) >= 4
                              ? 'ks-sim-color-vhigh'
                              : 'ks-sim-color-mod'
                        }`}
                      >
                        {riskDeltaText}
                      </span>
                    )}
                  </div>

                  <div className="ks-sim-kv-list">
                    <div className="ks-sim-kv">
                      <span>{t('simulator.departs')}</span>
                      <span className="ks-sim-kv-val">{formatIST(c.departureIso, locale, unavailableText)}</span>
                    </div>
                    <div className="ks-sim-kv">
                      <span>{t('simulator.estArrival')}</span>
                      <span className="ks-sim-kv-val">{formatIST(c.estimatedArrivalIso, locale, unavailableText)}</span>
                    </div>
                    <div className="ks-sim-kv">
                      <span>{t('simulator.colConfidence')}</span>
                      <span className="ks-sim-kv-val" style={{ color: 'var(--ks-forest)' }}>
                        {formatNumber(c.confidenceScore, locale)}/100
                      </span>
                    </div>
                    <div className="ks-sim-kv">
                      <span>{t('simulator.colHighestSeg')}</span>
                      <span className="ks-sim-kv-val">
                        {c.highestRiskSegment
                          ? `${c.highestRiskSegment.label} (${
                              c.highestRiskSegment.riskScore !== null
                                ? `${formatNumber(c.highestRiskSegment.riskScore, locale)}/100`
                                : t('simulator.incomplete')
                            })`
                          : unavailableText}
                      </span>
                    </div>
                    <div className="ks-sim-kv">
                      <span>{t('simulator.minVisibility')}</span>
                      <span className="ks-sim-kv-val">
                        {c.lowestVisibilityM !== null
                          ? formatVisibility(c.lowestVisibilityM, locale, unavailableText)
                          : unavailableText}
                      </span>
                    </div>
                    <div className="ks-sim-kv">
                      <span>{t('simulator.dataAvailability')}</span>
                      <span className="ks-sim-kv-val">{c.dataAvailabilityStatus}</span>
                    </div>
                  </div>

                  <p className="ks-sim-card-note">{comp?.explanation || c.fogDelayNote}</p>
                </article>
              );
            })}
          </div>

          {/* Visual Comparison Bars */}
          <div className="ks-sim-panel">
            <div className="ks-sim-panel-head">
              <div>
                <h4 className="ks-sim-panel-title">{t('simulator.chartTitle')}</h4>
                <p className="ks-sim-panel-sub">{t('simulator.chartSub')}</p>
              </div>
            </div>
            <div className="ks-sim-bars-list">
              {comparisons.map((c) => {
                const overallPct = c.riskScore !== null ? Math.min(100, Math.max(0, c.riskScore)) : 0;
                const peakScore = c.highestRiskSegment?.riskScore ?? null;
                const peakPct = peakScore !== null ? Math.min(100, Math.max(0, peakScore)) : 0;
                const visM = c.lowestVisibilityM;
                const visPct =
                  visM !== null && Number.isFinite(visM)
                    ? Math.min(100, Math.max(4, Math.round((visM / 10000) * 100)))
                    : 0;

                return (
                  <div key={`bars-${c.windowId}`} className="ks-sim-bar-group">
                    <div className="ks-sim-bar-label-row">
                      <span>{c.windowLabel}</span>
                      <span className="ks-sim-muted ks-sim-mono">
                        {formatIST(c.departureIso, locale, unavailableText)} · {t('simulator.colConfidence')}{' '}
                        {formatNumber(c.confidenceScore, locale)}/100
                      </span>
                    </div>
                    <div className="ks-sim-bar-metrics">
                      <div className="ks-sim-bar-item">
                        <div className="ks-sim-bar-meta">
                          <span>{t('simulator.overallRisk')}</span>
                          <span className="ks-sim-mono">
                            {c.riskScore !== null ? `${formatNumber(c.riskScore, locale)}/100` : unavailableText}
                          </span>
                        </div>
                        <div className="ks-sim-bar-track">
                          <div
                            className="ks-sim-bar-fill"
                            style={{
                              width: `${overallPct}%`,
                              backgroundColor: getCategoryBarColor(c.riskCategory),
                            }}
                          />
                        </div>
                      </div>

                      <div className="ks-sim-bar-item">
                        <div className="ks-sim-bar-meta">
                          <span>{t('simulator.peakSegRisk')}</span>
                          <span className="ks-sim-mono">
                            {peakScore !== null ? `${formatNumber(peakScore, locale)}/100` : unavailableText}
                          </span>
                        </div>
                        <div className="ks-sim-bar-track">
                          <div
                            className="ks-sim-bar-fill"
                            style={{
                              width: `${peakPct}%`,
                              backgroundColor: getCategoryBarColor(
                                c.highestRiskSegment?.riskCategory || 'Incomplete',
                              ),
                            }}
                          />
                        </div>
                      </div>

                      <div className="ks-sim-bar-item">
                        <div className="ks-sim-bar-meta">
                          <span>{t('simulator.minVisibility')}</span>
                          <span className="ks-sim-mono">
                            {visM !== null ? formatVisibility(visM, locale, unavailableText) : unavailableText}
                          </span>
                        </div>
                        <div className="ks-sim-bar-track">
                          <div
                            className="ks-sim-bar-fill"
                            style={{
                              width: `${visPct}%`,
                              backgroundColor: getVisibilityBarColor(visM),
                            }}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 8-Column Comparison Table */}
          <div className="ks-sim-panel">
            <div className="ks-sim-panel-head">
              <div>
                <h4 className="ks-sim-panel-title">{t('simulator.tableTitle')}</h4>
                <p className="ks-sim-panel-sub">{t('simulator.tableSub')}</p>
              </div>
            </div>
            <div className="ks-sim-table-wrap">
              <table className="ks-sim-table">
                <thead>
                  <tr>
                    <th>{t('simulator.colDeparture')}</th>
                    <th>{t('simulator.colArrival')}</th>
                    <th>{t('simulator.colRiskScore')}</th>
                    <th>{t('simulator.colRiskCat')}</th>
                    <th>{t('simulator.colConfidence')}</th>
                    <th>{t('simulator.colHighestSeg')}</th>
                    <th>{t('simulator.colPeakVis')}</th>
                    <th>{t('simulator.colAvailability')}</th>
                  </tr>
                </thead>
                <tbody>
                  {comparisons.map((c) => (
                    <tr
                      key={`tbl-${c.windowId}`}
                      className={c.isOriginal ? 'ks-sim-row--baseline' : undefined}
                    >
                      <td>
                        <div>
                          <strong>{c.windowLabel}</strong>
                        </div>
                        <div className="ks-sim-mono ks-sim-muted">
                          {formatIST(c.departureIso, locale, unavailableText)}
                        </div>
                      </td>
                      <td className="ks-sim-mono">{formatIST(c.estimatedArrivalIso, locale, unavailableText)}</td>
                      <td className={`ks-sim-mono ${getCategoryColorClass(c.riskCategory)}`}>
                        <strong>
                          {c.riskScore !== null ? `${formatNumber(c.riskScore, locale)}/100` : t('simulator.incomplete')}
                        </strong>
                      </td>
                      <td className={getCategoryColorClass(c.riskCategory)}>
                        <strong>{t(`risk.categories.${c.riskCategory}`, { defaultValue: c.riskCategory })}</strong>
                      </td>
                      <td className="ks-sim-mono" style={{ color: 'var(--ks-forest)' }}>
                        {formatNumber(c.confidenceScore, locale)}/100
                      </td>
                      <td>
                        {c.highestRiskSegment ? (
                          <div>
                            <div>{c.highestRiskSegment.label}</div>
                            <div className="ks-sim-muted ks-sim-mono">
                              {c.highestRiskSegment.riskScore !== null
                                ? `${formatNumber(c.highestRiskSegment.riskScore, locale)}/100`
                                : t('simulator.incomplete')}{' '}
                              · {t('common.km')} {formatNumber(c.highestRiskSegment.distanceFromStartKm, locale)}
                            </div>
                          </div>
                        ) : (
                          unavailableText
                        )}
                      </td>
                      <td className="ks-sim-mono">
                        {c.highestRiskSegment?.forecastVisibilityM !== null &&
                        c.highestRiskSegment?.forecastVisibilityM !== undefined
                          ? formatVisibility(c.highestRiskSegment.forecastVisibilityM, locale, unavailableText)
                          : unavailableText}
                      </td>
                      <td>
                        <strong>{c.dataAvailabilityStatus}</strong>
                        <div className="ks-sim-muted">
                          {t('simulator.segmentsCovered', {
                            valid: c.totalSegmentCount - c.incompleteSegmentCount,
                            total: c.totalSegmentCount,
                          })}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Segment-by-Segment Comparison Matrix */}
          {simulation.segmentComparisons &&
            simulation.segmentComparisons.length > 0 &&
            originalWindow &&
            activeAltWindow && (
              <div className="ks-sim-panel">
                <div className="ks-sim-panel-head">
                  <div>
                    <h4 className="ks-sim-panel-title">{t('simulator.segMatrixTitle')}</h4>
                    <p className="ks-sim-panel-sub">
                      {t('simulator.segMatrixSub', { orig: originalWindow.windowLabel })}
                    </p>
                  </div>
                  {alternativeWindows.length > 0 && (
                    <div className="ks-sim-alt-tabs">
                      {alternativeWindows.map((alt) => (
                        <button
                          key={`seg-tab-${alt.windowId}`}
                          type="button"
                          onClick={() => setSelectedAltWindowId(alt.windowId)}
                          className={`ks-sim-alt-tab ${
                            activeAltWindow.windowId === alt.windowId ? 'ks-sim-alt-tab--active' : ''
                          }`}
                        >
                          vs {alt.windowLabel}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="ks-sim-table-wrap">
                  <table className="ks-sim-table">
                    <thead>
                      <tr>
                        <th>{t('simulator.colSegment')}</th>
                        <th>{t('simulator.colOrigForecast')}</th>
                        <th>{activeAltWindow.windowLabel}</th>
                        <th>{t('simulator.colVisRiskDelta')}</th>
                        <th>{t('simulator.colWeather')}</th>
                        {onSelectSegment && <th>{t('simulator.colMap')}</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {simulation.segmentComparisons.map((row) => {
                        const origEntry = row.byWindow[originalWindow.windowId];
                        const altEntry = row.byWindow[activeAltWindow.windowId];
                        const visDelta = altEntry?.visibilityDeltaFromOriginalM;
                        const riskDelta = altEntry?.riskDeltaFromOriginal;

                        return (
                          <tr key={`seg-row-${row.segmentIndex}`}>
                            <td>
                              <div>
                                <strong>
                                  #{row.segmentIndex + 1} · {row.label}
                                </strong>
                              </div>
                              <div className="ks-sim-muted ks-sim-mono">
                                {t('common.km')} {formatNumber(row.distanceFromStartKm, locale)}
                              </div>
                            </td>
                            <td>
                              <div className="ks-sim-mono">
                                {formatIST(origEntry?.estimatedArrivalIso, locale, unavailableText)}
                              </div>
                              <div className="ks-sim-mono">
                                {formatVisibility(origEntry?.forecastVisibilityM, locale, unavailableText)} ·{' '}
                                <span className={getCategoryColorClass(origEntry?.riskCategory || 'Incomplete')}>
                                  {origEntry?.riskScore !== null && origEntry?.riskScore !== undefined
                                    ? `${formatNumber(origEntry.riskScore, locale)}/100`
                                    : t('simulator.incomplete')}
                                </span>
                              </div>
                            </td>
                            <td>
                              <div className="ks-sim-mono">
                                {formatIST(altEntry?.estimatedArrivalIso, locale, unavailableText)}
                              </div>
                              <div className="ks-sim-mono">
                                {formatVisibility(altEntry?.forecastVisibilityM, locale, unavailableText)} ·{' '}
                                <span className={getCategoryColorClass(altEntry?.riskCategory || 'Incomplete')}>
                                  {altEntry?.riskScore !== null && altEntry?.riskScore !== undefined
                                    ? `${formatNumber(altEntry.riskScore, locale)}/100`
                                    : t('simulator.incomplete')}
                                </span>
                              </div>
                            </td>
                            <td className="ks-sim-mono">
                              <div>
                                {visDelta !== null && visDelta !== undefined
                                  ? `${visDelta >= 0 ? `+${visDelta}` : visDelta} m`
                                  : unavailableText}
                              </div>
                              <div
                                className={
                                  riskDelta === null || riskDelta === undefined
                                    ? 'ks-sim-muted'
                                    : riskDelta <= -4
                                      ? 'ks-sim-color-low'
                                      : riskDelta >= 4
                                        ? 'ks-sim-color-vhigh'
                                        : 'ks-sim-color-mod'
                                }
                              >
                                {riskDelta !== null && riskDelta !== undefined
                                  ? `${riskDelta > 0 ? `+${riskDelta}` : riskDelta}`
                                  : unavailableText}
                              </div>
                            </td>
                            <td>
                              <div>
                                <span className="ks-sim-muted">1:</span>{' '}
                                {origEntry?.weatherDescription || unavailableText}
                              </div>
                              <div>
                                <span className="ks-sim-muted">2:</span>{' '}
                                {altEntry?.weatherDescription || unavailableText}
                              </div>
                            </td>
                            {onSelectSegment && (
                              <td>
                                <button
                                  type="button"
                                  onClick={() => onSelectSegment(row.segmentIndex)}
                                  className="ks-sim-focus-btn"
                                >
                                  {t('simulator.focusMap')}
                                </button>
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
        </>
      )}
    </section>
  );
}
