import { GoogleGenAI } from '@google/genai';

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' },
      timeout: 20000,
    },
  });
}

const LOCALE_LANGUAGE_NAMES: Record<string, string> = {
  en: 'English',
  hi: 'Hindi (हिन्दी, Devanagari script)',
  or: 'Odia (ଓଡ଼ିଆ, Odia script)',
  bn: 'Bengali (বাংলা, Bengali script)',
  ta: 'Tamil (தமிழ், Tamil script)',
  te: 'Telugu (తెలుగు, Telugu script)',
  mr: 'Marathi (मराठी, Devanagari script)',
  gu: 'Gujarati (ગુજરાતી, Gujarati script)',
  kn: 'Kannada (ಕನ್ನಡ, Kannada script)',
  ml: 'Malayalam (മലയാളം, Malayalam script)',
};

const ADVISOR_SYSTEM_INSTRUCTION = `You are the Kohra Saathi AI Travel Advisor for winter road journeys across India.

STRICT GROUNDING AND SAFETY RULES:
1. Base every claim ONLY on the structured route, meteorological forecast, user-reported hazard, and deterministic risk-engine JSON provided in the prompt.
2. NEVER invent weather measurements, visibility numbers, AQI values, road closures, highway names not in the payload, or official IMD/NHAI alerts.
3. Explicitly distinguish FORECAST / MODEL data from OBSERVED roadside measurements. Always note that Open-Meteo visibility is a meteorological forecast estimate, not a live roadside visibility sensor.
4. If any segment or route assessment is "incomplete" or "stale", explicitly acknowledge the uncertainty and missing data.
5. NEVER override, recalculate, or contradict the deterministic Python risk engine score or category.
6. NEVER claim a route is "safe" or guarantee accident prevention. Frame recommendations strictly as precautionary risk-mitigation measures.
7. Keep responses structured, clear, practical, and concise for Indian travelers.
8. MULTILINGUAL RULE: Write all explanations, headings, and recommendations in the requested response language, while preserving exact numerical scores, coordinates, visibility figures, and timestamps from the grounded JSON without altering any numbers.`;

export function buildGroundedAdvisorContext(params: {
  journeyTitle: string;
  travelMode: string;
  departureIso: string;
  distanceKm: number;
  durationMin: number;
  assessment: any;
  simulation?: any;
}) {
  const sim = params.simulation;
  return {
    journeyTitle: params.journeyTitle,
    travelMode: params.travelMode,
    departureIso: params.departureIso,
    distanceKm: params.distanceKm,
    durationMin: params.durationMin,
    assessmentSummary: {
      assessment_status: params.assessment?.assessment_status,
      risk_score: params.assessment?.risk_score,
      risk_category: params.assessment?.risk_category,
      confidence_score: params.assessment?.confidence_score,
      confidence_reasons: params.assessment?.confidence_reasons || [],
      data_status: params.assessment?.data_status,
      last_updated_iso: params.assessment?.last_updated_iso,
      summary_factors: params.assessment?.summary_factors,
      highest_risk_segment_summary: params.assessment?.highest_risk_segment_summary || null,
    },
    segments: (params.assessment?.segments || []).map((s: any) => ({
      segment_index: s.segment_index,
      label: s.label,
      distance_from_start_km: s.distance_from_start_km,
      estimated_arrival_iso: s.estimated_arrival_iso,
      assessment_status: s.assessment_status,
      risk_score: s.risk_score,
      risk_category: s.risk_category,
      confidence: s.confidence?.overall_confidence,
      confidence_summary: s.confidence?.summary,
      is_stale: s.is_stale,
      data_type: s.data_type,
      source_name: s.source_name,
      source_timestamp_iso: s.source_timestamp_iso,
      weather_description: s.weather_description,
      missing_essential_fields: s.missing_essential_fields,
      visibility_m: s.factors?.visibility?.inputs_used?.visibility_m ?? null,
      weather_inputs: s.factors?.weather?.inputs_used ?? {},
      weather_explanation: s.factors?.weather?.explanation,
      hazards_explanation: s.factors?.reported_hazard?.explanation,
      time_explanation: s.factors?.time_environment?.explanation,
    })),
    departureSimulation: sim
      ? {
          recommendation: sim.recommendation || null,
          windows: (sim.comparisons || []).map((c: any) => ({
            windowId: c.windowId,
            windowLabel: c.windowLabel,
            isOriginal: c.isOriginal,
            departureIso: c.departureIso,
            estimatedArrivalIso: c.estimatedArrivalIso,
            estimatedDurationMin: c.estimatedDurationMin,
            assessmentStatus: c.assessmentStatus,
            dataAvailabilityStatus: c.dataAvailabilityStatus,
            riskScore: c.riskScore,
            riskCategory: c.riskCategory,
            confidenceScore: c.confidenceScore,
            lowestVisibilityM: c.lowestVisibilityM,
            highestRiskSegment: c.highestRiskSegment,
            comparisonToOriginal: c.comparisonToOriginal || null,
          })),
          segmentComparisons: (sim.segmentComparisons || []).map((row: any) => ({
            segmentIndex: row.segmentIndex,
            label: row.label,
            distanceFromStartKm: row.distanceFromStartKm,
            byWindow: row.byWindow,
          })),
        }
      : null,
  };
}

export async function generateJourneyAdvice(params: {
  journeyTitle: string;
  travelMode: string;
  departureIso: string;
  distanceKm: number;
  durationMin: number;
  assessment: any;
  simulation?: any;
  userQuestion?: string;
  locale?: string;
}): Promise<{ answer: string; model: string; generatedAt: string; locale: string }> {
  const ai = getGeminiClient();
  if (!ai) {
    throw new Error('GEMINI_API_KEY is not configured in server environment secrets.');
  }

  const localeCode = params.locale && LOCALE_LANGUAGE_NAMES[params.locale] ? params.locale : 'en';
  const languageName = LOCALE_LANGUAGE_NAMES[localeCode];
  const groundedContext = buildGroundedAdvisorContext(params);
  const hasSimulation = Boolean(groundedContext.departureSimulation?.windows?.length);

  const languageDirective = `RESPONSE LANGUAGE: Write the entire response naturally in ${languageName}. Keep exact numeric values (risk scores, Fog Confidence Index, meters, km, °C, percentages, IST times) identical to the grounded JSON.`;

  let userPrompt: string;
  if (params.userQuestion?.trim()) {
    userPrompt = `${languageDirective}

User question about this assessed journey${hasSimulation ? ' and What-If departure simulation' : ''}: "${params.userQuestion.trim()}"

Answer directly using ONLY the grounded data below. Never recalculate or alter deterministic risk scores. Include data-confidence caveats${hasSimulation ? ' and cite specific departure windows, segment differences, and forecast visibility shifts when relevant' : ''}.

Grounded Journey & Risk Engine Data:
${JSON.stringify(groundedContext, null, 2)}`;
  } else if (hasSimulation) {
    userPrompt = `${languageDirective}

Provide a clear, plain-language What-If Departure Simulation & Journey Briefing covering these exact 5 points using ONLY the deterministic data below:
1. Which departure window has the lowest assessed risk (and whether the deterministic recommendation favors shifting departure or staying with the original)
2. Which route segments drive the risk differences between departure times
3. What changes in forecast visibility and weather conditions across those segments
4. How reliable the comparison is (citing Fog Confidence Index scores and data completeness)
5. What limitations remain (forecast vs roadside sensors, any unavailable windows, and why no guarantee of safety can be made)

Grounded Journey & Simulation Data:
${JSON.stringify(groundedContext, null, 2)}`;
  } else {
    userPrompt = `${languageDirective}

Provide a concise, plain-language briefing on this assessed journey covering these exact 6 points:
1. Overall journey conditions
2. Highest-risk route segment(s) and their checkpoint details
3. Primary reasons for elevated (or baseline) risk
4. Data-confidence limitations (forecast vs observed visibility, staleness, or missing fields)
5. Practical winter travel precautions
6. Whether another departure time is worth comparing in the What-If Simulator (based on the time-of-day and visibility data provided)

Grounded Journey & Risk Engine Data:
${JSON.stringify(groundedContext, null, 2)}`;
  }

  const interaction = await ai.interactions.create({
    model: 'gemini-3.5-flash-lite',
    input: userPrompt,
    system_instruction: ADVISOR_SYSTEM_INSTRUCTION,
    generation_config: {
      thinking_level: 'minimal',
    },
    store: false,
  });

  const text = interaction.output_text?.trim();
  if (!text) {
    throw new Error('Gemini returned an empty response.');
  }

  return {
    answer: text,
    model: 'gemini-3.5-flash-lite',
    generatedAt: new Date().toISOString(),
    locale: localeCode,
  };
}
