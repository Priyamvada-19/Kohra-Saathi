export type ComparisonVerdict = 'baseline' | 'lower_risk' | 'higher_risk' | 'similar_risk' | 'not_comparable';

export interface SimulatedSegmentSummary {
  segmentIndex: number;
  label: string;
  latitude: number;
  longitude: number;
  distanceFromStartKm: number;
  estimatedArrivalIso: string;
  riskScore: number | null;
  riskCategory: string;
  confidenceScore: number;
  forecastVisibilityM: number | null;
  weatherDescription: string;
  dataAvailability: string;
  assessmentStatus: 'complete' | 'incomplete';
}

export interface HighestRiskWindowSegment {
  segmentIndex: number;
  label: string;
  distanceFromStartKm: number;
  estimatedArrivalIso: string;
  riskScore: number | null;
  riskCategory: string;
  confidenceScore: number;
  forecastVisibilityM: number | null;
  weatherDescription?: string;
}

export interface WindowComparisonToOriginal {
  verdict: ComparisonVerdict;
  verdictLabel: string;
  riskDelta: number | null;
  peakRiskDelta: number | null;
  visibilityDeltaM: number | null;
  confidenceNote: string;
  explanation: string;
}

export interface SimulatedWindowResult {
  windowId: string;
  windowLabel: string;
  isOriginal: boolean;
  departureIso: string;
  estimatedArrivalIso: string;
  estimatedDurationMin: number;
  fogDelayNote: string;
  assessmentStatus: 'complete' | 'partial' | 'incomplete';
  dataAvailabilityStatus: 'Complete' | 'Partial' | 'Unavailable';
  riskScore: number | null;
  riskCategory: string;
  confidenceScore: number;
  confidenceReasons: string[];
  dataStatus: string;
  summaryFactors: Record<string, number | null>;
  highestRiskSegment: HighestRiskWindowSegment | null;
  lowestVisibilityM: number | null;
  incompleteSegmentCount: number;
  totalSegmentCount: number;
  segments: SimulatedSegmentSummary[];
  comparisonToOriginal?: WindowComparisonToOriginal;
}

export interface SegmentComparisonEntry {
  windowId: string;
  windowLabel: string;
  isOriginal: boolean;
  estimatedArrivalIso: string;
  forecastVisibilityM: number | null;
  riskScore: number | null;
  riskCategory: string;
  confidenceScore: number;
  weatherDescription: string;
  dataAvailability: string;
  assessmentStatus: 'complete' | 'incomplete';
  riskDeltaFromOriginal: number | null;
  visibilityDeltaFromOriginalM: number | null;
}

export interface SegmentComparisonRow {
  segmentIndex: number;
  label: string;
  latitude: number;
  longitude: number;
  distanceFromStartKm: number;
  byWindow: Record<string, SegmentComparisonEntry>;
}

export interface SimulationRecommendation {
  status: 'alternative_lower_risk' | 'keep_original' | 'similar_across_windows' | 'insufficient_data';
  recommendedWindowId: string | null;
  recommendedWindowLabel: string | null;
  headline: string;
  explanation: string;
  caveats: string[];
}

const MIN_COMPARABLE_CONFIDENCE = 45;
const MAX_INCOMPLETE_SEGMENT_RATIO = 0.35;

function isWindowComparable(win: SimulatedWindowResult): { ok: boolean; reason: string } {
  if (win.assessmentStatus === 'incomplete' || win.riskScore === null || win.dataAvailabilityStatus === 'Unavailable') {
    return {
      ok: false,
      reason: `${win.windowLabel} lacks required hourly forecast or visibility coverage (${win.dataStatus}).`,
    };
  }
  const incompleteRatio = win.totalSegmentCount > 0 ? win.incompleteSegmentCount / win.totalSegmentCount : 1;
  if (incompleteRatio > MAX_INCOMPLETE_SEGMENT_RATIO) {
    return {
      ok: false,
      reason: `${win.windowLabel} is missing forecast data on ${win.incompleteSegmentCount} of ${win.totalSegmentCount} segments.`,
    };
  }
  if (win.confidenceScore < MIN_COMPARABLE_CONFIDENCE) {
    return {
      ok: false,
      reason: `${win.windowLabel} has an insufficient Fog Confidence Index (${win.confidenceScore}/100 < ${MIN_COMPARABLE_CONFIDENCE}/100).`,
    };
  }
  return { ok: true, reason: '' };
}

function getPeakRisk(win: SimulatedWindowResult): number | null {
  if (win.highestRiskSegment?.riskScore !== null && win.highestRiskSegment?.riskScore !== undefined) {
    return win.highestRiskSegment.riskScore;
  }
  return win.riskScore;
}

export function compareSingleAlternative(
  original: SimulatedWindowResult,
  alternative: SimulatedWindowResult,
): WindowComparisonToOriginal {
  const origCheck = isWindowComparable(original);
  const altCheck = isWindowComparable(alternative);

  if (!origCheck.ok || !altCheck.ok) {
    const reasons = [origCheck.ok ? '' : origCheck.reason, altCheck.ok ? '' : altCheck.reason].filter(Boolean);
    return {
      verdict: 'not_comparable',
      verdictLabel: 'Not comparable (insufficient data)',
      riskDelta: null,
      peakRiskDelta: null,
      visibilityDeltaM: null,
      confidenceNote: `Original Conf ${original.confidenceScore}/100 · Alternative Conf ${alternative.confidenceScore}/100`,
      explanation: `No reliable comparison can be made: ${reasons.join(' ')} Missing or out-of-coverage forecasts are never treated as low risk.`,
    };
  }

  const origScore = original.riskScore as number;
  const altScore = alternative.riskScore as number;
  const riskDelta = Math.round((altScore - origScore) * 10) / 10;

  const origPeak = getPeakRisk(original) ?? origScore;
  const altPeak = getPeakRisk(alternative) ?? altScore;
  const peakRiskDelta = Math.round((altPeak - origPeak) * 10) / 10;

  const origVis = original.lowestVisibilityM;
  const altVis = alternative.lowestVisibilityM;
  const visibilityDeltaM =
    origVis !== null && altVis !== null ? Math.round(altVis - origVis) : null;

  const minConf = Math.min(original.confidenceScore, alternative.confidenceScore);
  const hasPartial =
    original.assessmentStatus === 'partial' || alternative.assessmentStatus === 'partial';
  const confidenceNote =
    minConf < 65 || hasPartial
      ? `Moderate/limited reliability (min Fog Confidence ${minConf}/100${hasPartial ? ', partial segment coverage' : ''}).`
      : `Supported by forecast coverage (Fog Confidence ${original.confidenceScore}/100 vs ${alternative.confidenceScore}/100).`;

  // Critical safety invariant: never claim an alternative is lower risk if its peak bottleneck worsened substantially
  if (riskDelta <= -4 && peakRiskDelta >= 5) {
    return {
      verdict: 'similar_risk',
      verdictLabel: 'Similar risk (corridor trade-off)',
      riskDelta,
      peakRiskDelta,
      visibilityDeltaM,
      confidenceNote,
      explanation: `Although overall average risk is ${Math.abs(riskDelta).toFixed(1)} points lower (${altScore} vs ${origScore}), the highest-risk segment increases from ${origPeak}/100 to ${altPeak}/100 at ${alternative.highestRiskSegment?.label || 'a route checkpoint'}. Do not treat average reduction alone as safer.`,
    };
  }

  if ((riskDelta <= -4 && peakRiskDelta <= 2) || (peakRiskDelta <= -8 && riskDelta <= 0)) {
    return {
      verdict: 'lower_risk',
      verdictLabel: 'Lower risk',
      riskDelta,
      peakRiskDelta,
      visibilityDeltaM,
      confidenceNote,
      explanation: `Assessed overall risk drops from ${origScore}/100 to ${altScore}/100 (${riskDelta > 0 ? `+${riskDelta}` : riskDelta}) and peak segment risk shifts from ${origPeak}/100 to ${altPeak}/100.${visibilityDeltaM !== null ? ` Minimum forecast visibility changes by ${visibilityDeltaM >= 0 ? `+${visibilityDeltaM}` : visibilityDeltaM} m.` : ''}`,
    };
  }

  if ((riskDelta >= 4 && peakRiskDelta >= -2) || (peakRiskDelta >= 8 && riskDelta >= 0)) {
    return {
      verdict: 'higher_risk',
      verdictLabel: 'Higher risk',
      riskDelta,
      peakRiskDelta,
      visibilityDeltaM,
      confidenceNote,
      explanation: `Assessed overall risk rises from ${origScore}/100 to ${altScore}/100 (+${riskDelta}) and peak segment risk moves from ${origPeak}/100 to ${altPeak}/100.${visibilityDeltaM !== null ? ` Minimum forecast visibility changes by ${visibilityDeltaM >= 0 ? `+${visibilityDeltaM}` : visibilityDeltaM} m.` : ''}`,
    };
  }

  return {
    verdict: 'similar_risk',
    verdictLabel: 'Similar risk',
    riskDelta,
    peakRiskDelta,
    visibilityDeltaM,
    confidenceNote,
    explanation: `Assessed overall risk (${altScore}/100 vs ${origScore}/100) and highest-risk segment score (${altPeak}/100 vs ${origPeak}/100) remain within a comparable band.`,
  };
}

export function evaluateDepartureComparisons(rawWindows: SimulatedWindowResult[]): {
  comparisons: SimulatedWindowResult[];
  segmentComparisons: SegmentComparisonRow[];
  recommendation: SimulationRecommendation;
} {
  if (rawWindows.length === 0) {
    return {
      comparisons: [],
      segmentComparisons: [],
      recommendation: {
        status: 'insufficient_data',
        recommendedWindowId: null,
        recommendedWindowLabel: null,
        headline: 'No departure windows available for comparison',
        explanation: 'Provide at least one original and one alternative departure timestamp.',
        caveats: [],
      },
    };
  }

  const original = rawWindows.find((w) => w.isOriginal) || rawWindows[0];
  const comparisons: SimulatedWindowResult[] = rawWindows.map((win) => {
    if (win.windowId === original.windowId) {
      const origCheck = isWindowComparable(win);
      return {
        ...win,
        isOriginal: true,
        comparisonToOriginal: {
          verdict: 'baseline',
          verdictLabel: 'Original departure (baseline)',
          riskDelta: 0,
          peakRiskDelta: 0,
          visibilityDeltaM: 0,
          confidenceNote: `Fog Confidence ${win.confidenceScore}/100 · ${win.dataAvailabilityStatus} forecast data.`,
          explanation: origCheck.ok
            ? 'Baseline departure window used to evaluate alternative departure times.'
            : origCheck.reason,
        },
      };
    }
    return {
      ...win,
      isOriginal: false,
      comparisonToOriginal: compareSingleAlternative(original, win),
    };
  });

  // Build aligned segment-by-segment comparison rows
  const templateSegments = original.segments || [];
  const segmentComparisons: SegmentComparisonRow[] = templateSegments.map((origSeg) => {
    const byWindow: Record<string, SegmentComparisonEntry> = {};
    for (const win of comparisons) {
      const seg = win.segments.find((s) => s.segmentIndex === origSeg.segmentIndex);
      if (!seg) continue;
      const riskDeltaFromOriginal =
        !win.isOriginal && seg.riskScore !== null && origSeg.riskScore !== null
          ? Math.round((seg.riskScore - origSeg.riskScore) * 10) / 10
          : win.isOriginal
            ? 0
            : null;
      const visibilityDeltaFromOriginalM =
        !win.isOriginal && seg.forecastVisibilityM !== null && origSeg.forecastVisibilityM !== null
          ? Math.round(seg.forecastVisibilityM - origSeg.forecastVisibilityM)
          : win.isOriginal
            ? 0
            : null;
      byWindow[win.windowId] = {
        windowId: win.windowId,
        windowLabel: win.windowLabel,
        isOriginal: win.isOriginal,
        estimatedArrivalIso: seg.estimatedArrivalIso,
        forecastVisibilityM: seg.forecastVisibilityM,
        riskScore: seg.riskScore,
        riskCategory: seg.riskCategory,
        confidenceScore: seg.confidenceScore,
        weatherDescription: seg.weatherDescription,
        dataAvailability: seg.dataAvailability,
        assessmentStatus: seg.assessmentStatus,
        riskDeltaFromOriginal,
        visibilityDeltaFromOriginalM,
      };
    }
    return {
      segmentIndex: origSeg.segmentIndex,
      label: origSeg.label,
      latitude: origSeg.latitude,
      longitude: origSeg.longitude,
      distanceFromStartKm: origSeg.distanceFromStartKm,
      byWindow,
    };
  });

  // Compute deterministic recommendation
  const alternatives = comparisons.filter((w) => !w.isOriginal);
  const origCheck = isWindowComparable(original);
  const comparableAlts = alternatives.filter((a) => a.comparisonToOriginal?.verdict !== 'not_comparable');
  const lowerRiskAlts = comparableAlts.filter((a) => a.comparisonToOriginal?.verdict === 'lower_risk');
  const higherRiskAlts = comparableAlts.filter((a) => a.comparisonToOriginal?.verdict === 'higher_risk');

  const caveats: string[] = [
    'All visibility and weather comparisons rely on Open-Meteo numerical hourly forecasts, not live roadside visibility sensors.',
  ];
  const nonComparableAlts = alternatives.filter((a) => a.comparisonToOriginal?.verdict === 'not_comparable');
  if (nonComparableAlts.length > 0) {
    caveats.push(
      `${nonComparableAlts.map((a) => a.windowLabel).join(', ')} could not be reliably compared due to missing or out-of-coverage forecast data.`,
    );
  }
  if (comparisons.some((w) => w.confidenceScore < 70)) {
    caveats.push('One or more windows have reduced Fog Confidence Index (<70/100); monitor closer to departure.');
  }

  let recommendation: SimulationRecommendation;

  if (!origCheck.ok || comparableAlts.length === 0) {
    const missingDesc = !origCheck.ok
      ? origCheck.reason
      : nonComparableAlts.map((a) => a.comparisonToOriginal?.explanation).filter(Boolean).join(' ');
    recommendation = {
      status: 'insufficient_data',
      recommendedWindowId: null,
      recommendedWindowLabel: null,
      headline: 'No reliable departure recommendation due to insufficient forecast data',
      explanation:
        missingDesc ||
        'Essential visibility or meteorological forecast data is unavailable for the requested departure windows.',
      caveats,
    };
  } else if (lowerRiskAlts.length > 0) {
    const best = [...lowerRiskAlts].sort((a, b) => {
      const aComposite = 0.6 * (getPeakRisk(a) ?? a.riskScore ?? 100) + 0.4 * (a.riskScore ?? 100);
      const bComposite = 0.6 * (getPeakRisk(b) ?? b.riskScore ?? 100) + 0.4 * (b.riskScore ?? 100);
      if (Math.abs(aComposite - bComposite) > 0.5) return aComposite - bComposite;
      return b.confidenceScore - a.confidenceScore;
    })[0];
    recommendation = {
      status: 'alternative_lower_risk',
      recommendedWindowId: best.windowId,
      recommendedWindowLabel: best.windowLabel,
      headline: `${best.windowLabel} shows lower assessed fog & weather risk than your original departure`,
      explanation: `${best.comparisonToOriginal?.explanation || ''} ${best.comparisonToOriginal?.confidenceNote || ''}`.trim(),
      caveats,
    };
  } else if (higherRiskAlts.length > 0 && higherRiskAlts.length === comparableAlts.length) {
    recommendation = {
      status: 'keep_original',
      recommendedWindowId: original.windowId,
      recommendedWindowLabel: original.windowLabel,
      headline: 'Your original departure time has lower assessed risk than the tested alternatives',
      explanation: `Tested alternatives show elevated overall or peak-segment risk compared to ${original.windowLabel} (${original.riskScore}/100 overall, peak ${getPeakRisk(original)}/100).`,
      caveats,
    };
  } else {
    recommendation = {
      status: 'similar_across_windows',
      recommendedWindowId: original.windowId,
      recommendedWindowLabel: original.windowLabel,
      headline: 'Tested departure windows carry similar overall risk profiles',
      explanation:
        comparableAlts.find((a) => (a.comparisonToOriginal?.peakRiskDelta ?? 0) >= 5)?.comparisonToOriginal
          ?.explanation ||
        `Comparable windows show similar assessed overall risk (Original ${original.riskScore}/100 vs alternatives) without a decisive corridor-wide improvement.`,
      caveats,
    };
  }

  return { comparisons, segmentComparisons, recommendation };
}
