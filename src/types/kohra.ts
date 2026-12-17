export type TravelMode = 'car' | 'bus' | 'two_wheeler' | 'other';

export interface AuthModeInfo {
  mode: 'cognito' | 'local_dev';
  label: string;
  region: string;
}

export interface UserProfile {
  id: string;
  fullName: string;
  email: string;
  phone: string | null;
  emailVerified: boolean;
  alertEmailEnabled: boolean;
  alertInappEnabled: boolean;
  defaultTravelMode: TravelMode;
  riskAlertThreshold: number;
  preferredLanguage?: string;
  createdAt: string;
}

export interface IndiaPlace {
  id: string;
  displayName: string;
  shortName: string;
  state: string;
  district: string;
  postcode: string;
  placeType: string;
  latitude: number;
  longitude: number;
  source: string;
}

export interface FactorResult {
  name: string;
  weight: number;
  score: number | null;
  available: boolean;
  explanation: string;
  source?: string;
  inputs_used: Record<string, any>;
}

export interface ConfidenceBreakdown {
  overall_confidence: number;
  freshness_score: number;
  source_reliability_score: number;
  completeness_score: number;
  spatial_coverage_score: number;
  source_agreement_score: number;
  is_stale: boolean;
  age_minutes: number | null;
  summary?: string;
  notes: string[];
}

export interface SegmentAssessment {
  segment_index: number;
  label: string;
  latitude: number;
  longitude: number;
  distance_from_start_km: number;
  estimated_arrival_iso: string;
  assessment_status: 'complete' | 'incomplete';
  risk_score: number | null;
  risk_category: 'Low' | 'Moderate' | 'High' | 'Very High' | 'Incomplete';
  confidence: ConfidenceBreakdown;
  data_status: string;
  is_stale: boolean;
  source_name: string;
  data_type: string;
  source_timestamp_iso: string | null;
  retrieved_timestamp_iso: string | null;
  weather_description?: string;
  factors: Record<string, FactorResult>;
  missing_essential_fields: string[];
  contributing_highlights: string[];
}

export interface HighestRiskDriver {
  factor?: string;
  name: string;
  score: number;
  weight?: number;
  explanation: string;
  source: string;
}

export interface HighestRiskSegmentSummary {
  segment_index: number;
  label: string;
  distance_from_start_km: number;
  estimated_arrival_iso: string;
  risk_score: number | null;
  risk_category: string;
  confidence_score: number;
  forecast_visibility_m: number | null;
  weather_description?: string;
  primary_drivers?: HighestRiskDriver[];
}

export interface JourneyAssessment {
  assessment_status: 'complete' | 'partial' | 'incomplete';
  risk_score: number | null;
  risk_category: 'Low' | 'Moderate' | 'High' | 'Very High' | 'Incomplete';
  confidence_score: number;
  confidence_reasons?: string[];
  data_status: string;
  last_updated_iso: string;
  weights_used: Record<string, number>;
  model_disclaimer: string;
  segments: SegmentAssessment[];
  highest_risk_segment_index: number | null;
  highest_risk_segment_summary?: HighestRiskSegmentSummary | null;
  incomplete_segment_count: number;
  total_segment_count: number;
  summary_factors: Record<string, number | null>;
}

export interface RouteInfo {
  provider: string;
  isFallback?: boolean;
  providerNotice: string;
  distanceKm: number;
  durationMin: number;
  geometry: Array<[number, number]>;
  segments: Array<{
    segmentIndex: number;
    latitude: number;
    longitude: number;
    label: string;
    distanceFromStartKm: number;
    estimatedArrivalIso: string;
  }>;
}

export interface SavedJourney {
  id: string;
  title: string;
  originLabel: string;
  originLat: number;
  originLon: number;
  destinationLabel: string;
  destinationLat: number;
  destinationLon: number;
  travelMode: TravelMode;
  departureIso: string;
  distanceKm: number;
  durationMin: number;
  geometry: Array<[number, number]>;
  routeProvider: string;
  isFallback?: boolean;
  monitoringEnabled: boolean;
  monitorIntervalMin?: number;
  lastRiskScore: number | null;
  lastRiskCategory: string | null;
  lastConfidenceScore: number | null;
  assessment: JourneyAssessment | null;
  lastCheckedAt: string | null;
  createdAt: string;
}

export interface AlertItem {
  id: string;
  user_id: string;
  journey_id: string | null;
  alert_type: string;
  journey_title: string;
  triggering_condition: string;
  source_timestamp: string;
  is_read: number;
  delivery_channel: string;
  created_at: string;
}

export interface HazardReport {
  id: string;
  user_id: string;
  category: string;
  severity: 'low' | 'moderate' | 'high' | 'critical';
  description: string;
  latitude: number;
  longitude: number;
  location_label: string;
  reported_at: string;
  expires_at: string;
}

export interface CurrentWeatherData {
  latitude: number;
  longitude: number;
  sourceName: string;
  dataType: string;
  availabilityStatus: 'available' | 'partial' | 'unavailable';
  observationOrForecastTime: string | null;
  retrievedAt: string;
  temperatureC: number | null;
  humidityPct: number | null;
  windSpeedKmh: number | null;
  precipitationMm: number | null;
  cloudCoverPct: number | null;
  visibilityM: number | null;
  weatherCode: number | null;
  weatherDescription: string;
  disclaimer: string;
  errorMessage?: string;
}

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

export interface SimulationComparison {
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
  confidenceReasons?: string[];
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

export interface SimulationResponse {
  routeDistanceKm: number;
  baseDurationMin: number;
  provider: string;
  isFallback?: boolean;
  providerNotice?: string;
  comparisons: SimulationComparison[];
  segmentComparisons: SegmentComparisonRow[];
  recommendation: SimulationRecommendation;
}

