import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  Bell,
  Bike,
  BookmarkPlus,
  BookOpen,
  Bus,
  Car,
  Check,
  Compass,
  History,
  Home,
  Loader2,
  LogOut,
  Map as MapIcon,
  Menu,
  Navigation,
  RefreshCw,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { DepartureSimulator } from '../components/DepartureSimulator';
import { GeminiAdvisorPanel } from '../components/GeminiAdvisorPanel';
import { JourneyTimeline } from '../components/JourneyTimeline';
import { LanguageSelector } from '../components/LanguageSelector';
import { LocationAutocomplete } from '../components/LocationAutocomplete';
import { ONBOARDING_STORAGE_KEY, OnboardingCards } from '../components/OnboardingCards';
import { RiskAssessmentPanel } from '../components/RiskAssessmentPanel';
import { RouteMap } from '../components/RouteMap';
import { WeatherConditionIcon } from '../components/WeatherConditionIcon';
import { isSupportedLanguage } from '../i18n/languages';
import { api } from '../services/api';
import type {
  AlertItem,
  AuthModeInfo,
  CurrentWeatherData,
  HazardReport,
  IndiaPlace,
  JourneyAssessment,
  RouteInfo,
  SavedJourney,
  SimulationResponse,
  TravelMode,
  UserProfile,
} from '../types/kohra';
import {
  formatDuration,
  formatIST,
  formatNumber,
  formatVisibility,
  getRiskPalette,
} from '../utils/riskStyles';

type DashTab = 'overview' | 'planner' | 'history' | 'map' | 'alerts' | 'guide' | 'profile';

interface DashboardAppProps {
  user: UserProfile;
  authMode: AuthModeInfo | null;
  onUserUpdated: (user: UserProfile) => void;
  onLogout: () => void;
}

export function DashboardApp({ user, authMode, onUserUpdated, onLogout }: DashboardAppProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const unavailableText = t('common.unavailable');

  const [activeTab, setActiveTab] = useState<DashTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [showOnboarding, setShowOnboarding] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(ONBOARDING_STORAGE_KEY) !== '1';
    } catch {
      return true;
    }
  });

  // Saved data
  const [journeys, setJourneys] = useState<SavedJourney[]>([]);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [hazards, setHazards] = useState<HazardReport[]>([]);
  const [dataLoading, setDataLoading] = useState(true);
  const [dataError, setDataError] = useState<string | null>(null);

  // Quick Place Weather Check
  const [weatherPlace, setWeatherPlace] = useState<IndiaPlace | null>(null);
  const [weatherData, setWeatherData] = useState<CurrentWeatherData | null>(null);
  const [weatherLoading, setWeatherLoading] = useState(false);
  const [weatherError, setWeatherError] = useState<string | null>(null);

  // Planner state
  const [origin, setOrigin] = useState<IndiaPlace | null>(null);
  const [destination, setDestination] = useState<IndiaPlace | null>(null);
  const [travelMode, setTravelMode] = useState<TravelMode>(user.defaultTravelMode || 'car');
  const [departureDate, setDepartureDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [departureTime, setDepartureTime] = useState('06:00');
  const [plannerTitle, setPlannerTitle] = useState('');
  const [plannerLoading, setPlannerLoading] = useState(false);
  const [savingJourney, setSavingJourney] = useState(false);
  const [plannerError, setPlannerError] = useState<string | null>(null);
  const [plannerSuccess, setPlannerSuccess] = useState<string | null>(null);
  const [activePlan, setActivePlan] = useState<{
    title: string;
    departureIso: string;
    travelMode: TravelMode;
    route: RouteInfo;
    assessment: JourneyAssessment;
  } | null>(null);
  const [selectedSegIdx, setSelectedSegIdx] = useState<number | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  const [latestSimulation, setLatestSimulation] = useState<SimulationResponse | null>(null);

  const handleSelectSegment = (idx: number) => {
    setSelectedSegIdx(idx);
    setFocusTick((tTick) => tTick + 1);
  };

  // Risk Map & Hazard Reporting state
  const [mapJourneyId, setMapJourneyId] = useState<string>('');
  const [pickedCoord, setPickedCoord] = useState<{ lat: number; lon: number } | null>(null);
  const [hazardCategory, setHazardCategory] = useState('Dense Fog');
  const [hazardSeverity, setHazardSeverity] = useState<'low' | 'moderate' | 'high' | 'critical'>('high');
  const [hazardLabel, setHazardLabel] = useState('');
  const [hazardDesc, setHazardDesc] = useState('');
  const [hazardSubmitting, setHazardSubmitting] = useState(false);
  const [hazardMsg, setHazardMsg] = useState<string | null>(null);

  // History detail modal
  const [inspectJourney, setInspectJourney] = useState<{ journey: SavedJourney; history: any[] } | null>(null);
  const [reassessingId, setReassessingId] = useState<string | null>(null);

  // Profile state
  const [profName, setProfName] = useState(user.fullName);
  const [profPhone, setProfPhone] = useState(user.phone || '');
  const [profMode, setProfMode] = useState<TravelMode>(user.defaultTravelMode);
  const [profThreshold, setProfThreshold] = useState(user.riskAlertThreshold);
  const [profEmailAlert, setProfEmailAlert] = useState(user.alertEmailEnabled);
  const [profInappAlert, setProfInappAlert] = useState(user.alertInappEnabled);
  const [profSaving, setProfSaving] = useState(false);
  const [profMsg, setProfMsg] = useState<string | null>(null);
  const [healthInfo, setHealthInfo] = useState<any>(null);

  const loadWorkspaceData = useCallback(async () => {
    setDataLoading(true);
    setDataError(null);
    try {
      const [jRes, aRes, hRes] = await Promise.all([
        api.listJourneys(),
        api.listAlerts(),
        api.listHazards(),
      ]);
      setJourneys(jRes.journeys || []);
      setAlerts(aRes.alerts || []);
      setHazards(hRes.hazards || []);
      if (jRes.journeys?.length > 0 && !mapJourneyId) {
        setMapJourneyId(jRes.journeys[0].id);
      }
    } catch (err) {
      setDataError((err as Error).message || unavailableText);
    } finally {
      setDataLoading(false);
    }
  }, [mapJourneyId, unavailableText]);

  useEffect(() => {
    loadWorkspaceData();
    api.health().then(setHealthInfo).catch(() => {});
  }, [loadWorkspaceData]);

  const handleWeatherSelect = async (place: IndiaPlace | null) => {
    setWeatherPlace(place);
    if (!place) {
      setWeatherData(null);
      setWeatherError(null);
      return;
    }
    setWeatherLoading(true);
    setWeatherError(null);
    try {
      const w = await api.getWeather(place.latitude, place.longitude);
      setWeatherData(w);
    } catch (err: any) {
      setWeatherData(null);
      setWeatherError(err.message || unavailableText);
    } finally {
      setWeatherLoading(false);
    }
  };

  const handleAssessPreview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!origin || !destination) {
      setPlannerError(t('planner.selectBothError'));
      return;
    }
    setPlannerLoading(true);
    setPlannerError(null);
    setPlannerSuccess(null);
    try {
      const departureIso = new Date(`${departureDate}T${departureTime}:00+05:30`).toISOString();
      const res = await api.previewJourney({
        originLat: origin.latitude,
        originLon: origin.longitude,
        originLabel: origin.shortName + (origin.state ? `, ${origin.state}` : ''),
        destLat: destination.latitude,
        destLon: destination.longitude,
        destinationLabel: destination.shortName + (destination.state ? `, ${destination.state}` : ''),
        travelMode,
        departureIso,
      });
      setActivePlan({
        title: plannerTitle.trim() || `${origin.shortName} → ${destination.shortName}`,
        departureIso,
        travelMode,
        route: res.route,
        assessment: res.assessment,
      });
      setSelectedSegIdx(res.assessment.highest_risk_segment_index ?? 0);
      setLatestSimulation(null);
    } catch (err) {
      setPlannerError((err as Error).message || unavailableText);
    } finally {
      setPlannerLoading(false);
    }
  };

  const handleSaveJourney = async () => {
    if (!origin || !destination) {
      setPlannerError(t('planner.selectBothError'));
      return;
    }
    setSavingJourney(true);
    setPlannerError(null);
    setPlannerSuccess(null);
    try {
      const departureIso = new Date(`${departureDate}T${departureTime}:00+05:30`).toISOString();
      const res = await api.saveJourney({
        title: plannerTitle.trim() || `${origin.shortName} → ${destination.shortName}`,
        originLat: origin.latitude,
        originLon: origin.longitude,
        originLabel: origin.shortName + (origin.state ? `, ${origin.state}` : ''),
        destLat: destination.latitude,
        destLon: destination.longitude,
        destinationLabel: destination.shortName + (destination.state ? `, ${destination.state}` : ''),
        travelMode,
        departureIso,
      });
      setPlannerSuccess(t('planner.savedMsg'));
      await loadWorkspaceData();
      setMapJourneyId(res.journey.id);
    } catch (err) {
      setPlannerError((err as Error).message || unavailableText);
    } finally {
      setSavingJourney(false);
    }
  };

  const handleOpenSavedInPlanner = (j: SavedJourney) => {
    setOrigin({
      id: 'saved-o',
      displayName: j.originLabel,
      shortName: j.originLabel.split(',')[0],
      state: '',
      district: '',
      postcode: '',
      placeType: 'saved',
      latitude: j.originLat,
      longitude: j.originLon,
      source: 'Saved Journey',
    });
    setDestination({
      id: 'saved-d',
      displayName: j.destinationLabel,
      shortName: j.destinationLabel.split(',')[0],
      state: '',
      district: '',
      postcode: '',
      placeType: 'saved',
      latitude: j.destinationLat,
      longitude: j.destinationLon,
      source: 'Saved Journey',
    });
    setTravelMode(j.travelMode);
    setPlannerTitle(j.title);
    if (j.assessment) {
      setActivePlan({
        title: j.title,
        departureIso: j.departureIso,
        travelMode: j.travelMode,
        route: {
          provider: j.routeProvider,
          isFallback: j.isFallback,
          providerNotice: j.isFallback ? `OSRM Fallback (${j.routeProvider})` : '',
          distanceKm: j.distanceKm,
          durationMin: j.durationMin,
          geometry: j.geometry,
          segments: j.assessment.segments.map((s) => ({
            segmentIndex: s.segment_index,
            latitude: s.latitude,
            longitude: s.longitude,
            label: s.label,
            distanceFromStartKm: s.distance_from_start_km,
            estimatedArrivalIso: s.estimated_arrival_iso,
          })),
        },
        assessment: j.assessment,
      });
      setSelectedSegIdx(j.assessment.highest_risk_segment_index ?? 0);
    }
    setActiveTab('planner');
  };

  const handleSubmitHazard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pickedCoord) {
      setHazardMsg(t('map.pickCoordPrompt'));
      return;
    }
    setHazardSubmitting(true);
    setHazardMsg(null);
    try {
      await api.createHazard({
        category: hazardCategory,
        severity: hazardSeverity,
        description: hazardDesc,
        latitude: pickedCoord.lat,
        longitude: pickedCoord.lon,
        locationLabel: hazardLabel.trim() || undefined,
      });
      setHazardDesc('');
      setHazardLabel('');
      setPickedCoord(null);
      setHazardMsg(t('map.activeReports', { count: hazards.length + 1 }));
      await loadWorkspaceData();
    } catch (err) {
      setHazardMsg((err as Error).message || unavailableText);
    } finally {
      setHazardSubmitting(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfSaving(true);
    setProfMsg(null);
    try {
      const lang = isSupportedLanguage(i18n.language) ? i18n.language : 'en';
      const res = await api.updateProfile({
        fullName: profName,
        phone: profPhone.trim() || null,
        defaultTravelMode: profMode,
        riskAlertThreshold: profThreshold,
        alertEmailEnabled: profEmailAlert,
        alertInappEnabled: profInappAlert,
        preferredLanguage: lang,
      });
      onUserUpdated(res.user);
      setProfMsg(t('profile.savedSuccess'));
    } catch (err) {
      setProfMsg((err as Error).message || unavailableText);
    } finally {
      setProfSaving(false);
    }
  };

  const unreadAlertCount = alerts.filter((a) => !a.is_read).length;
  const monitoredJourneys = journeys.filter((j) => j.monitoringEnabled);
  const selectedMapJourney = journeys.find((j) => j.id === mapJourneyId) || null;

  const navItems: Array<{ id: DashTab; label: string; icon: any; count?: number }> = [
    { id: 'overview', label: t('nav.home'), icon: Home },
    { id: 'planner', label: t('nav.planJourney'), icon: Compass },
    { id: 'history', label: t('nav.myJourneys'), icon: History },
    { id: 'map', label: t('nav.liveMap'), icon: MapIcon },
    { id: 'alerts', label: t('nav.travelAlerts'), icon: Bell, count: unreadAlertCount || undefined },
    { id: 'guide', label: t('nav.howItWorks'), icon: BookOpen },
    { id: 'profile', label: t('nav.profile'), icon: Settings },
  ];

  const modeOptions: Array<{ id: TravelMode; label: string; icon: typeof Car }> = [
    { id: 'car', label: t('planner.modes.car'), icon: Car },
    { id: 'bus', label: t('planner.modes.bus'), icon: Bus },
    { id: 'two_wheeler', label: t('planner.modes.two_wheeler'), icon: Bike },
    { id: 'other', label: t('planner.modes.other'), icon: Navigation },
  ];

  const activeNavLabel = navItems.find((n) => n.id === activeTab)?.label || t('nav.home');

  return (
    <div className="ks-app-shell">
      {/* Desktop Navy Sidebar */}
      <aside className="ks-sidebar">
        <div className="ks-sidebar-brand">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="ks-brand-mark" aria-hidden="true">
              <Compass size={19} />
            </span>
            <div>
              <div className="ks-brand-title">
                <span>{t('brand.name')}</span>
              </div>
              <div className="ks-brand-hindi">{t('brand.hindiName')}</div>
            </div>
          </div>
        </div>

        <nav className="ks-sidebar-nav" aria-label="Workspace navigation">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`ks-sidebar-item ${active ? 'ks-sidebar-item--active' : ''}`}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <Icon size={17} />
                  <span>{item.label}</span>
                </span>
                {item.count ? <span className="ks-sidebar-badge">{item.count}</span> : null}
              </button>
            );
          })}
        </nav>

        <div className="ks-sidebar-footer">
          <LanguageSelector variant="dark" />
          <div style={{ fontSize: 12.5 }}>
            <div style={{ fontWeight: 700, color: 'var(--ks-ivory)' }}>{user.fullName}</div>
            <div style={{ color: 'var(--ks-mist-sage)', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {user.email}
            </div>
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="ks-btn ks-btn--outline-dark ks-btn--sm"
            style={{ width: '100%' }}
          >
            <LogOut size={15} />
            {t('nav.signOut')}
          </button>
        </div>
      </aside>

      {/* Main Content Column */}
      <div className="ks-main-col">
        {/* Mobile Header (<= 60px) */}
        <header className="ks-mobile-header">
          <span className="ks-brand-title">
            <span>{t('brand.name')}</span>
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <LanguageSelector variant="dark" compact />
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label="Toggle menu"
              style={{
                background: 'none',
                border: 'none',
                color: 'var(--ks-ivory)',
                cursor: 'pointer',
                padding: 6,
                display: 'flex',
              }}
            >
              {mobileMenuOpen ? <X size={21} /> : <Menu size={21} />}
            </button>
          </div>
        </header>

        {mobileMenuOpen && (
          <div className="ks-mobile-drawer">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`ks-sidebar-item ${active ? 'ks-sidebar-item--active' : ''}`}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <Icon size={17} />
                    <span>{item.label}</span>
                  </span>
                  {item.count ? <span className="ks-sidebar-badge">{item.count}</span> : null}
                </button>
              );
            })}
            <button
              type="button"
              onClick={onLogout}
              className="ks-btn ks-btn--outline-dark ks-btn--sm"
              style={{ marginTop: 6 }}
            >
              <LogOut size={15} />
              {t('nav.signOut')}
            </button>
          </div>
        )}

        {/* Top Contextual Header */}
        <div className="ks-app-header">
          <div className="ks-display" style={{ fontSize: 18, fontWeight: 700, color: 'var(--ks-deep-green)' }}>
            {activeNavLabel}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <LanguageSelector variant="light" compact />
            <button
              type="button"
              onClick={() => setActiveTab('planner')}
              className="ks-btn ks-btn--primary ks-btn--sm"
            >
              <Compass size={15} />
              {t('dashboard.quickPlanBtn')}
            </button>
          </div>
        </div>

        <main className="ks-app-content">
          {dataError && <div className="ks-alert-banner ks-alert-banner--error">{dataError}</div>}

          {/* 1. HOME / OVERVIEW TAB */}
          {activeTab === 'overview' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              {showOnboarding && (
                <OnboardingCards
                  onDismiss={() => setShowOnboarding(false)}
                  onStartPlanning={() => setActiveTab('planner')}
                />
              )}

              <section className="ks-welcome-banner">
                <div style={{ maxWidth: 660 }}>
                  <div
                    className="ks-mono"
                    style={{
                      fontSize: 11.5,
                      fontWeight: 700,
                      color: 'var(--ks-saffron)',
                      letterSpacing: '0.06em',
                      textTransform: 'uppercase',
                      marginBottom: 6,
                    }}
                  >
                    {authMode?.label} · {healthInfo?.integrations?.weather || 'Open-Meteo'}
                  </div>
                  <h1 className="ks-display" style={{ margin: 0, fontSize: 28, fontWeight: 700, color: 'var(--ks-ivory)' }}>
                    {t('dashboard.welcome', { name: user.fullName })}
                  </h1>
                  <p style={{ margin: '8px 0 0', fontSize: 14.5, lineHeight: 1.6, color: 'rgba(243, 235, 221, 0.86)' }}>
                    {t('dashboard.welcomeBannerNote')}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('planner')}
                  className="ks-btn ks-btn--primary"
                >
                  <Compass size={16} />
                  {t('dashboard.quickPlanBtn')}
                </button>
              </section>

              {/* Quick Place Weather Check */}
              <section className="ks-card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 14 }}>
                  <div style={{ maxWidth: 560 }}>
                    <h2 className="ks-display" style={{ margin: 0, fontSize: 19, fontWeight: 700, color: 'var(--ks-ink)' }}>
                      {t('dashboard.weatherCheckTitle')}
                    </h2>
                    <p className="ks-help-text" style={{ marginTop: 4 }}>
                      {t('dashboard.weatherCheckDesc')}
                    </p>
                  </div>
                  <div style={{ width: '100%', maxWidth: 340 }}>
                    <LocationAutocomplete
                      id="overview-weather-loc"
                      placeholder={t('dashboard.weatherCheckPlaceholder')}
                      value={weatherPlace}
                      onChange={handleWeatherSelect}
                    />
                  </div>
                </div>

                {weatherLoading && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={{ fontSize: 13, color: 'var(--ks-ink-muted)', display: 'flex', alignItems: 'center', gap: 8 }}>
                      <Loader2 size={15} className="ks-spin" style={{ color: 'var(--ks-amber-deep)' }} />
                      {t('dashboard.weatherLoading', { place: weatherPlace?.shortName || '' })}
                    </div>
                    <div className="ks-skeleton" style={{ height: 76 }} />
                  </div>
                )}

                {weatherError && <div className="ks-alert-banner ks-alert-banner--error">{weatherError}</div>}

                {!weatherPlace && !weatherLoading && !weatherError && (
                  <div className="ks-card--subtle" style={{ fontSize: 13, color: 'var(--ks-ink-muted)' }}>
                    {t('dashboard.weatherPromptEmpty')}
                  </div>
                )}

                {weatherData && !weatherLoading && (
                  <div className="ks-card--subtle" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <WeatherConditionIcon
                          description={weatherData.weatherDescription}
                          visibilityM={weatherData.visibilityM}
                          size={34}
                        />
                        <div>
                          <strong style={{ fontSize: 15, color: 'var(--ks-ink)' }}>
                            {weatherPlace?.shortName}
                          </strong>
                          <div style={{ fontSize: 13, color: 'var(--ks-ink-muted)' }}>
                            {weatherData.weatherDescription}
                          </div>
                        </div>
                      </div>
                      <span className="ks-mono" style={{ fontSize: 12, color: 'var(--ks-teal-deep)', fontWeight: 600 }}>
                        {formatIST(weatherData.retrievedAt, locale, unavailableText)} · {weatherData.sourceName}
                      </span>
                    </div>

                    <div className="ks-weather-metrics">
                      <div style={{ backgroundColor: '#FFFFFF', border: '1px solid var(--ks-border)', borderRadius: 10, padding: 11 }}>
                        <div style={{ fontSize: 11.5, color: 'var(--ks-ink-soft)' }}>{t('dashboard.temp')}</div>
                        <div className="ks-mono" style={{ fontSize: 18, fontWeight: 800, marginTop: 3 }}>
                          {weatherData.temperatureC !== null
                            ? `${formatNumber(weatherData.temperatureC, locale, 1)}°C`
                            : t('common.notApplicable')}
                        </div>
                      </div>
                      <div style={{ backgroundColor: '#FFFFFF', border: '1px solid var(--ks-border)', borderRadius: 10, padding: 11 }}>
                        <div style={{ fontSize: 11.5, color: 'var(--ks-ink-soft)' }}>{t('dashboard.humidity')}</div>
                        <div className="ks-mono" style={{ fontSize: 18, fontWeight: 800, marginTop: 3 }}>
                          {weatherData.humidityPct !== null
                            ? `${formatNumber(weatherData.humidityPct, locale)}%`
                            : t('common.notApplicable')}
                        </div>
                      </div>
                      <div style={{ backgroundColor: '#FFFFFF', border: '1px solid var(--ks-border)', borderRadius: 10, padding: 11 }}>
                        <div style={{ fontSize: 11.5, color: 'var(--ks-ink-soft)' }}>{t('dashboard.forecastVisibility')}</div>
                        <div className="ks-mono" style={{ fontSize: 18, fontWeight: 800, color: 'var(--ks-amber-deep)', marginTop: 3 }}>
                          {formatVisibility(weatherData.visibilityM, locale, unavailableText)}
                        </div>
                      </div>
                      <div style={{ backgroundColor: '#FFFFFF', border: '1px solid var(--ks-border)', borderRadius: 10, padding: 11 }}>
                        <div style={{ fontSize: 11.5, color: 'var(--ks-ink-soft)' }}>{t('dashboard.windSpeed')}</div>
                        <div className="ks-mono" style={{ fontSize: 18, fontWeight: 800, marginTop: 3 }}>
                          {weatherData.windSpeedKmh !== null
                            ? `${formatNumber(weatherData.windSpeedKmh, locale, 1)} km/h`
                            : t('common.notApplicable')}
                        </div>
                      </div>
                      <div style={{ backgroundColor: '#FFFFFF', border: '1px solid var(--ks-border)', borderRadius: 10, padding: 11 }}>
                        <div style={{ fontSize: 11.5, color: 'var(--ks-ink-soft)' }}>{t('dashboard.precipitation')}</div>
                        <div className="ks-mono" style={{ fontSize: 18, fontWeight: 800, marginTop: 3 }}>
                          {weatherData.precipitationMm !== null
                            ? `${formatNumber(weatherData.precipitationMm, locale, 1)} mm`
                            : t('common.notApplicable')}
                        </div>
                      </div>
                    </div>

                    <p className="ks-help-text" style={{ fontSize: 11.5 }}>{weatherData.disclaimer}</p>
                  </div>
                )}
              </section>

              {/* Saved Journeys & Alerts Summary */}
              {dataLoading ? (
                <div className="ks-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--ks-ink-muted)' }}>
                    <Loader2 size={16} className="ks-spin" style={{ color: 'var(--ks-amber-deep)' }} />
                    {t('dashboard.loadingWorkspace')}
                  </div>
                  <div className="ks-skeleton" style={{ height: 90 }} />
                </div>
              ) : journeys.length === 0 ? (
                <div className="ks-card" style={{ textAlign: 'center', padding: '36px 24px' }}>
                  <h2 className="ks-display" style={{ margin: 0, fontSize: 20, fontWeight: 700, color: 'var(--ks-ink)' }}>
                    {t('dashboard.emptyTitle')}
                  </h2>
                  <p className="ks-help-text" style={{ maxWidth: 480, margin: '8px auto 18px', fontSize: 13.5 }}>
                    {t('dashboard.emptyDesc')}
                  </p>
                  <button
                    type="button"
                    onClick={() => setActiveTab('planner')}
                    className="ks-btn ks-btn--primary"
                  >
                    {t('dashboard.emptyCta')}
                  </button>
                </div>
              ) : (
                <div className="ks-split-grid">
                  <section className="ks-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <h2 className="ks-display" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
                        {t('dashboard.savedJourneysTitle')}
                      </h2>
                      <button
                        type="button"
                        onClick={() => setActiveTab('history')}
                        className="ks-btn ks-btn--ghost ks-btn--sm"
                        style={{ color: 'var(--ks-teal-deep)' }}
                      >
                        {t('dashboard.viewAll', { count: journeys.length })}
                      </button>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {journeys.slice(0, 5).map((j) => {
                        const palette = getRiskPalette(j.lastRiskCategory);
                        return (
                          <div
                            key={j.id}
                            style={{
                              borderTop: '1px solid var(--ks-border)',
                              paddingTop: 10,
                              display: 'flex',
                              flexWrap: 'wrap',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                            }}
                          >
                            <div>
                              <button
                                type="button"
                                onClick={() => handleOpenSavedInPlanner(j)}
                                style={{
                                  background: 'none',
                                  border: 'none',
                                  padding: 0,
                                  fontWeight: 700,
                                  fontSize: 14,
                                  color: 'var(--ks-ink)',
                                  cursor: 'pointer',
                                  textAlign: 'left',
                                }}
                              >
                                {j.title}
                              </button>
                              <div className="ks-mono" style={{ fontSize: 12, color: 'var(--ks-ink-muted)', marginTop: 2 }}>
                                {formatNumber(j.distanceKm, locale, 1)} {t('common.km')} ·{' '}
                                {t(`planner.modes.${j.travelMode}`, { defaultValue: j.travelMode })} ·{' '}
                                {formatIST(j.departureIso, locale, unavailableText)}
                              </div>
                            </div>
                            <span className={`ks-mono ${palette.textClass}`} style={{ fontSize: 14, fontWeight: 800 }}>
                              {j.lastRiskScore !== null
                                ? `${formatNumber(j.lastRiskScore, locale)}/100`
                                : t('risk.categories.Incomplete')}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </section>

                  <section className="ks-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <h2 className="ks-display" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
                        {t('dashboard.activeAlertsTitle', { count: alerts.length })}
                      </h2>
                      <button
                        type="button"
                        onClick={() => setActiveTab('alerts')}
                        className="ks-btn ks-btn--ghost ks-btn--sm"
                        style={{ color: 'var(--ks-teal-deep)' }}
                      >
                        {t('dashboard.manageAlerts')}
                      </button>
                    </div>
                    {alerts.length === 0 ? (
                      <p className="ks-help-text">
                        {t('dashboard.noAlertsDesc', { monitored: monitoredJourneys.length })}
                      </p>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {alerts.slice(0, 4).map((a) => (
                          <div key={a.id} className="ks-card--subtle" style={{ padding: 12, fontSize: 12.5 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, color: 'var(--ks-amber-deep)' }}>
                              <span>{a.alert_type}</span>
                              <span className="ks-mono" style={{ fontWeight: 500, color: 'var(--ks-ink-soft)' }}>
                                {formatIST(a.created_at, locale, unavailableText)}
                              </span>
                            </div>
                            <div style={{ fontWeight: 700, marginTop: 4 }}>{a.journey_title}</div>
                            <p className="ks-help-text" style={{ marginTop: 2 }}>{a.triggering_condition}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </div>
              )}
            </div>
          )}

          {/* 2. PLAN A JOURNEY TAB */}
          {activeTab === 'planner' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              <div>
                <h1 className="ks-display" style={{ margin: 0, fontSize: 26, fontWeight: 700 }}>{t('planner.title')}</h1>
                <p className="ks-help-text" style={{ marginTop: 4 }}>{t('planner.subtitle')}</p>
              </div>

              <form onSubmit={handleAssessPreview} className="ks-planner-card">
                <div className="ks-planner-steps">
                  <div className="ks-step-card">
                    <div style={{ fontSize: 13.5, fontWeight: 800 }}>{t('planner.step1Title')}</div>
                    <p className="ks-help-text">{t('planner.step1Help')}</p>
                    <LocationAutocomplete
                      id="plan-origin"
                      placeholder={t('planner.originPlaceholder')}
                      value={origin}
                      onChange={setOrigin}
                    />
                  </div>

                  <div className="ks-step-card">
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 800 }}>{t('planner.step2Title')}</div>
                      <button
                        type="button"
                        onClick={() => {
                          const o = origin;
                          setOrigin(destination);
                          setDestination(o);
                        }}
                        aria-label={t('planner.swapLabel')}
                        title={t('planner.swapLabel')}
                        className="ks-btn ks-btn--outline ks-btn--sm"
                        style={{ minHeight: 32, padding: '4px 10px' }}
                      >
                        <ArrowUpDown size={14} />
                      </button>
                    </div>
                    <p className="ks-help-text">{t('planner.step2Help')}</p>
                    <LocationAutocomplete
                      id="plan-dest"
                      placeholder={t('planner.destPlaceholder')}
                      value={destination}
                      onChange={setDestination}
                    />
                  </div>

                  <div className="ks-step-card">
                    <div style={{ fontSize: 13.5, fontWeight: 800 }}>{t('planner.step3Title')}</div>
                    <p className="ks-help-text">{t('planner.step3Help')}</p>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
                      <div className="ks-field">
                        <label htmlFor="plan-date" className="ks-label">{t('planner.dateLabel')}</label>
                        <input
                          id="plan-date"
                          type="date"
                          value={departureDate}
                          onChange={(e) => setDepartureDate(e.target.value)}
                          className="ks-input ks-input--mono"
                        />
                      </div>
                      <div className="ks-field">
                        <label htmlFor="plan-time" className="ks-label">{t('planner.timeLabel')}</label>
                        <input
                          id="plan-time"
                          type="time"
                          value={departureTime}
                          onChange={(e) => setDepartureTime(e.target.value)}
                          className="ks-input ks-input--mono"
                        />
                      </div>
                    </div>
                    <div className="ks-field" style={{ marginTop: 4 }}>
                      <label htmlFor="plan-title" className="ks-label">{t('planner.journeyLabel')}</label>
                      <input
                        id="plan-title"
                        type="text"
                        value={plannerTitle}
                        onChange={(e) => setPlannerTitle(e.target.value)}
                        placeholder={t('planner.journeyLabelPlaceholder')}
                        className="ks-input"
                      />
                    </div>
                  </div>

                  <div className="ks-step-card">
                    <div style={{ fontSize: 13.5, fontWeight: 800 }}>{t('planner.step4Title')}</div>
                    <p className="ks-help-text">{t('planner.step4Help')}</p>
                    <div className="ks-mode-grid">
                      {modeOptions.map((m) => {
                        const ModeIcon = m.icon;
                        const active = travelMode === m.id;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => setTravelMode(m.id)}
                            className={`ks-mode-btn ${active ? 'ks-mode-btn--active' : ''}`}
                          >
                            <ModeIcon size={16} />
                            <span>{m.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {plannerError && <div className="ks-alert-banner ks-alert-banner--error">{plannerError}</div>}
                {plannerSuccess && <div className="ks-alert-banner ks-alert-banner--success">{plannerSuccess}</div>}

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                  <button type="submit" disabled={plannerLoading} className="ks-btn ks-btn--primary">
                    {plannerLoading ? <Loader2 size={16} className="ks-spin" /> : <Compass size={16} />}
                    {plannerLoading ? t('planner.checkingBtn') : t('planner.checkJourneyBtn')}
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveJourney}
                    disabled={savingJourney || !origin || !destination}
                    className="ks-btn ks-btn--outline"
                  >
                    {savingJourney ? <Loader2 size={16} className="ks-spin" /> : <BookmarkPlus size={16} />}
                    {savingJourney ? t('planner.savingBtn') : t('planner.saveJourneyBtn')}
                  </button>
                </div>
              </form>

              {activePlan && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
                  <RiskAssessmentPanel
                    assessment={activePlan.assessment}
                    routeProvider={activePlan.route.provider}
                    isFallback={activePlan.route.isFallback}
                    providerNotice={activePlan.route.providerNotice}
                    distanceKm={activePlan.route.distanceKm}
                    durationMin={activePlan.route.durationMin}
                    onSelectSegment={handleSelectSegment}
                  />
                  <RouteMap
                    geometry={activePlan.route.geometry}
                    segments={activePlan.assessment.segments}
                    hazards={hazards}
                    selectedSegmentIndex={selectedSegIdx}
                    highestRiskSegmentIndex={activePlan.assessment.highest_risk_segment_index}
                    focusTick={focusTick}
                    onSelectSegment={handleSelectSegment}
                    heightPx={440}
                  />
                  <JourneyTimeline
                    segments={activePlan.assessment.segments}
                    selectedSegmentIndex={selectedSegIdx}
                    highestRiskSegmentIndex={activePlan.assessment.highest_risk_segment_index}
                    onSelectSegment={handleSelectSegment}
                  />
                  <DepartureSimulator
                    origin={origin}
                    destination={destination}
                    travelMode={travelMode}
                    baseDate={departureDate}
                    baseTime={departureTime}
                    onSelectSegment={handleSelectSegment}
                    onSimulationComplete={setLatestSimulation}
                  />
                  <GeminiAdvisorPanel
                    journeyTitle={activePlan.title}
                    travelMode={activePlan.travelMode}
                    departureIso={activePlan.departureIso}
                    distanceKm={activePlan.route.distanceKm}
                    durationMin={activePlan.route.durationMin}
                    assessment={activePlan.assessment}
                    simulation={latestSimulation}
                  />
                </div>
              )}
            </div>
          )}

          {/* 3. MY JOURNEYS / HISTORY TAB */}
          {activeTab === 'history' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              <div>
                <h1 className="ks-display" style={{ margin: 0, fontSize: 26, fontWeight: 700 }}>{t('history.title')}</h1>
                <p className="ks-help-text" style={{ marginTop: 4 }}>{t('history.subtitle')}</p>
              </div>

              {journeys.length === 0 ? (
                <div className="ks-card" style={{ textAlign: 'center', padding: '36px 24px' }}>
                  <p style={{ margin: '0 0 14px', fontSize: 16, fontWeight: 700 }}>{t('history.emptyTitle')}</p>
                  <button type="button" onClick={() => setActiveTab('planner')} className="ks-btn ks-btn--primary">
                    {t('history.openPlanner')}
                  </button>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {journeys.map((j) => {
                    const palette = getRiskPalette(j.lastRiskCategory);
                    const catLabel = j.lastRiskCategory
                      ? t(`risk.categories.${j.lastRiskCategory}`, { defaultValue: j.lastRiskCategory })
                      : t('risk.categories.Incomplete');
                    return (
                      <article
                        key={j.id}
                        className="ks-card"
                        style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 14 }}
                      >
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
                            <h2 style={{ margin: 0, fontSize: 16, fontWeight: 800 }}>{j.title}</h2>
                            <span className={`ks-mono ${palette.textClass}`} style={{ fontSize: 12.5, fontWeight: 800 }}>
                              {j.lastRiskScore !== null
                                ? `${formatNumber(j.lastRiskScore, locale)}/100 · ${catLabel}`
                                : t('risk.categories.Incomplete')}
                            </span>
                            <span className="ks-mono" style={{ fontSize: 12, color: 'var(--ks-teal-deep)', fontWeight: 700 }}>
                              {t('risk.confidenceTitle')}: {j.lastConfidenceScore ?? t('common.notApplicable')}/100
                            </span>
                          </div>
                          <div style={{ fontSize: 13, color: 'var(--ks-ink-muted)' }}>
                            {j.originLabel} → {j.destinationLabel}
                          </div>
                          <div className="ks-mono" style={{ fontSize: 12, color: 'var(--ks-ink-soft)' }}>
                            {formatNumber(j.distanceKm, locale, 1)} {t('common.km')} ·{' '}
                            {formatDuration(j.durationMin, locale)} ·{' '}
                            {t(`planner.modes.${j.travelMode}`, { defaultValue: j.travelMode })} ·{' '}
                            {t('history.departsAt', { time: formatIST(j.departureIso, locale, unavailableText) })} ·{' '}
                            {t('history.checkedAt', { time: formatIST(j.lastCheckedAt, locale, unavailableText) })}
                          </div>
                        </div>

                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                          <button
                            type="button"
                            onClick={() => handleOpenSavedInPlanner(j)}
                            className="ks-btn ks-btn--outline ks-btn--sm"
                          >
                            {t('history.openAssessment')}
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              const detail = await api.getJourney(j.id);
                              setInspectJourney(detail);
                            }}
                            className="ks-btn ks-btn--outline ks-btn--sm"
                            style={{ color: 'var(--ks-teal-deep)' }}
                          >
                            {t('history.auditTrail')}
                          </button>
                          <button
                            type="button"
                            disabled={reassessingId === j.id}
                            onClick={async () => {
                              setReassessingId(j.id);
                              try {
                                await api.reassessJourney(j.id);
                                await loadWorkspaceData();
                              } finally {
                                setReassessingId(null);
                              }
                            }}
                            className="ks-btn ks-btn--primary ks-btn--sm"
                          >
                            <RefreshCw size={14} className={reassessingId === j.id ? 'ks-spin' : ''} />
                            {t('history.recalculate')}
                          </button>
                          <button
                            type="button"
                            aria-label={`Delete ${j.title}`}
                            onClick={async () => {
                              await api.deleteJourney(j.id);
                              await loadWorkspaceData();
                            }}
                            className="ks-btn ks-btn--outline ks-btn--sm"
                            style={{ color: 'var(--ks-red)' }}
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}

              {inspectJourney && (
                <div className="ks-modal-backdrop" role="dialog" aria-modal="true">
                  <div className="ks-modal-box">
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
                      <h3 className="ks-display" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
                        {t('history.auditTitle', { title: inspectJourney.journey.title })}
                      </h3>
                      <button
                        type="button"
                        onClick={() => setInspectJourney(null)}
                        aria-label={t('common.close')}
                        className="ks-btn ks-btn--ghost ks-btn--sm"
                      >
                        <X size={18} />
                      </button>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {inspectJourney.history.map((h: any) => (
                        <div
                          key={h.id}
                          style={{
                            borderTop: '1px solid var(--ks-border)',
                            paddingTop: 10,
                            display: 'flex',
                            justifyContent: 'space-between',
                            gap: 10,
                            fontSize: 12.5,
                          }}
                        >
                          <div>
                            <div style={{ fontWeight: 700 }}>
                              {h.risk_score !== null
                                ? `${formatNumber(h.risk_score, locale)}/100 · ${t(
                                    `risk.categories.${h.risk_category}`,
                                    { defaultValue: h.risk_category },
                                  )}`
                                : t('risk.categories.Incomplete')}
                            </div>
                            <div style={{ color: 'var(--ks-ink-muted)', marginTop: 2 }}>{h.data_status}</div>
                          </div>
                          <div className="ks-mono" style={{ textAlign: 'right', color: 'var(--ks-ink-muted)' }}>
                            <div>{t('risk.confidenceTitle')}: {h.confidence_score}/100</div>
                            <div>{formatIST(h.created_at, locale, unavailableText)}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 4. RISK MAP TAB */}
          {activeTab === 'map' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <div>
                  <h1 className="ks-display" style={{ margin: 0, fontSize: 26, fontWeight: 700 }}>{t('map.title')}</h1>
                  <p className="ks-help-text" style={{ marginTop: 4 }}>{t('map.subtitle')}</p>
                </div>
                {journeys.length > 0 && (
                  <select
                    value={mapJourneyId}
                    onChange={(e) => setMapJourneyId(e.target.value)}
                    className="ks-select"
                    style={{ width: 'auto', minWidth: 240 }}
                  >
                    <option value="">{t('map.allHazardsOption')}</option>
                    {journeys.map((j) => (
                      <option key={j.id} value={j.id}>
                        {j.title} ({j.lastRiskCategory || 'Saved'})
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="ks-map-layout">
                <RouteMap
                  geometry={selectedMapJourney?.geometry || []}
                  segments={selectedMapJourney?.assessment?.segments || []}
                  hazards={hazards}
                  highestRiskSegmentIndex={selectedMapJourney?.assessment?.highest_risk_segment_index ?? null}
                  pickedPoint={pickedCoord}
                  onMapClick={(lat, lon) => setPickedCoord({ lat, lon })}
                  heightPx={500}
                />

                <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                  <form onSubmit={handleSubmitHazard} className="ks-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <h2 className="ks-display" style={{ margin: 0, fontSize: 17.5, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
                      <AlertTriangle size={17} style={{ color: 'var(--ks-amber-deep)' }} />
                      {t('map.reportHeading')}
                    </h2>
                    <p className="ks-help-text">{t('map.reportDesc')}</p>

                    <div
                      className="ks-mono"
                      style={{
                        fontSize: 12,
                        backgroundColor: 'var(--ks-bg-page)',
                        border: '1px solid var(--ks-border)',
                        borderRadius: 9,
                        padding: '8px 11px',
                        color: 'var(--ks-teal-deep)',
                        fontWeight: 700,
                      }}
                    >
                      {pickedCoord
                        ? t('map.selectedCoord', {
                            lat: formatNumber(pickedCoord.lat, locale, 4),
                            lon: formatNumber(pickedCoord.lon, locale, 4),
                          })
                        : t('map.pickCoordPrompt')}
                    </div>

                    <div className="ks-field">
                      <label className="ks-label">{t('map.categoryLabel')}</label>
                      <select
                        value={hazardCategory}
                        onChange={(e) => setHazardCategory(e.target.value)}
                        className="ks-select"
                      >
                        <option value="Dense Fog">Dense Fog</option>
                        <option value="Waterlogging">Waterlogging</option>
                        <option value="Roadwork">Roadwork</option>
                        <option value="Traffic Bottleneck">Traffic Bottleneck</option>
                        <option value="Black Ice / Frost">Black Ice / Frost</option>
                      </select>
                    </div>

                    <div className="ks-field">
                      <label className="ks-label">{t('map.severityLabel')}</label>
                      <select
                        value={hazardSeverity}
                        onChange={(e) => setHazardSeverity(e.target.value as any)}
                        className="ks-select"
                      >
                        <option value="low">Low</option>
                        <option value="moderate">Moderate</option>
                        <option value="high">High</option>
                        <option value="critical">Critical</option>
                      </select>
                    </div>

                    <div className="ks-field">
                      <label className="ks-label">{t('map.markerLabel')}</label>
                      <input
                        type="text"
                        value={hazardLabel}
                        onChange={(e) => setHazardLabel(e.target.value)}
                        placeholder={t('map.markerPlaceholder')}
                        className="ks-input"
                      />
                    </div>

                    <div className="ks-field">
                      <label className="ks-label">{t('map.descLabel')}</label>
                      <textarea
                        rows={2}
                        required
                        value={hazardDesc}
                        onChange={(e) => setHazardDesc(e.target.value)}
                        placeholder={t('map.descPlaceholder')}
                        className="ks-textarea"
                      />
                    </div>

                    <button type="submit" disabled={hazardSubmitting} className="ks-btn ks-btn--primary">
                      {hazardSubmitting ? t('map.submittingHazard') : t('map.submitHazard')}
                    </button>

                    {hazardMsg && <div className="ks-alert-banner ks-alert-banner--info">{hazardMsg}</div>}
                  </form>

                  <section className="ks-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800 }}>
                      {t('map.activeReports', { count: hazards.length })}
                    </h3>
                    {hazards.length === 0 ? (
                      <p className="ks-help-text">{t('map.noReports')}</p>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 240, overflowY: 'auto' }}>
                        {hazards.map((h) => (
                          <div key={h.id} className="ks-card--subtle" style={{ padding: 11, fontSize: 12.5 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                              <strong style={{ color: 'var(--ks-amber-deep)' }}>
                                {h.category} · {h.severity}
                              </strong>
                              {h.user_id === user.id && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await api.deleteHazard(h.id);
                                    await loadWorkspaceData();
                                  }}
                                  style={{ background: 'none', border: 'none', color: 'var(--ks-red)', cursor: 'pointer', fontSize: 12, fontWeight: 700 }}
                                >
                                  {t('map.removeReport')}
                                </button>
                              )}
                            </div>
                            <div style={{ marginTop: 4 }}>{h.description}</div>
                            <div className="ks-mono" style={{ fontSize: 11, color: 'var(--ks-ink-soft)', marginTop: 3 }}>
                              {h.location_label} · {formatIST(h.reported_at, locale, unavailableText)}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </div>
              </div>
            </div>
          )}

          {/* 5. TRAVEL ALERTS TAB */}
          {activeTab === 'alerts' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              <div>
                <h1 className="ks-display" style={{ margin: 0, fontSize: 26, fontWeight: 700 }}>{t('alerts.title')}</h1>
                <p className="ks-help-text" style={{ marginTop: 4 }}>{t('alerts.subtitle')}</p>
              </div>

              <section className="ks-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <h2 className="ks-display" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>{t('alerts.monitoredHeading')}</h2>
                {journeys.length === 0 ? (
                  <p className="ks-help-text">{t('alerts.emptyMonitored')}</p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {journeys.map((j) => (
                      <div
                        key={j.id}
                        style={{
                          borderTop: '1px solid var(--ks-border)',
                          paddingTop: 10,
                          display: 'flex',
                          flexWrap: 'wrap',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                        }}
                      >
                        <div>
                          <div style={{ fontSize: 14.5, fontWeight: 700 }}>{j.title}</div>
                          <div className="ks-mono" style={{ fontSize: 12, color: 'var(--ks-ink-muted)' }}>
                            {t('history.departsAt', { time: formatIST(j.departureIso, locale, unavailableText) })} ·{' '}
                            {t('alerts.thresholdLabel', { score: user.riskAlertThreshold })}
                          </div>
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                          <button
                            type="button"
                            onClick={async () => {
                              await api.toggleMonitoring(j.id, !j.monitoringEnabled, 60);
                              await loadWorkspaceData();
                            }}
                            className={`ks-btn ks-btn--sm ${j.monitoringEnabled ? 'ks-btn--teal' : 'ks-btn--outline'}`}
                          >
                            {j.monitoringEnabled ? t('alerts.monitoringActive') : t('alerts.enableMonitoring')}
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await api.checkMonitoringNow(j.id);
                              await loadWorkspaceData();
                            }}
                            className="ks-btn ks-btn--outline ks-btn--sm"
                          >
                            {t('alerts.checkNow')}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="ks-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <h2 className="ks-display" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
                  {t('alerts.historyHeading', { count: alerts.length })}
                </h2>
                {alerts.length === 0 ? (
                  <p className="ks-help-text">{t('alerts.emptyAlerts')}</p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {alerts.map((a) => (
                      <div
                        key={a.id}
                        className="ks-card--subtle"
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                          opacity: a.is_read ? 0.72 : 1,
                        }}
                      >
                        <div style={{ fontSize: 13 }}>
                          <div style={{ fontWeight: 800, color: 'var(--ks-amber-deep)' }}>
                            {a.alert_type} · {a.journey_title} · {a.delivery_channel}
                          </div>
                          <p style={{ margin: '4px 0', color: 'var(--ks-ink)' }}>{a.triggering_condition}</p>
                          <div className="ks-mono" style={{ fontSize: 11.5, color: 'var(--ks-ink-soft)' }}>
                            {formatIST(a.created_at, locale, unavailableText)}
                          </div>
                        </div>
                        {!a.is_read && (
                          <button
                            type="button"
                            onClick={async () => {
                              await api.markAlertRead(a.id);
                              await loadWorkspaceData();
                            }}
                            className="ks-btn ks-btn--outline ks-btn--sm"
                          >
                            <Check size={14} />
                            {t('alerts.markRead')}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* 6. HOW IT WORKS / GUIDE TAB */}
          {activeTab === 'guide' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <div>
                  <h1 className="ks-display" style={{ margin: 0, fontSize: 26, fontWeight: 700 }}>{t('dashboard.howItWorksTabTitle')}</h1>
                  <p className="ks-help-text" style={{ marginTop: 4 }}>{t('dashboard.howItWorksTabDesc')}</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowOnboarding(true);
                    setActiveTab('overview');
                  }}
                  className="ks-btn ks-btn--primary ks-btn--sm"
                >
                  {t('dashboard.replayOnboarding')}
                </button>
              </div>

              <div className="ks-steps-grid">
                {[
                  { num: '01', title: t('landing.steps.s1Title'), desc: t('landing.steps.s1Desc') },
                  { num: '02', title: t('landing.steps.s2Title'), desc: t('landing.steps.s2Desc') },
                  { num: '03', title: t('landing.steps.s3Title'), desc: t('landing.steps.s3Desc') },
                  { num: '04', title: t('landing.steps.s4Title'), desc: t('landing.steps.s4Desc') },
                ].map((st) => (
                  <article key={st.num} className="ks-card">
                    <span className="ks-step-num">{st.num}</span>
                    <h2 style={{ margin: '0 0 6px', fontSize: 15.5, fontWeight: 700 }}>{st.title}</h2>
                    <p className="ks-help-text">{st.desc}</p>
                  </article>
                ))}
              </div>

              <section className="ks-responsible-box">
                <div className="ks-card" style={{ backgroundColor: 'var(--ks-white)' }}>
                  <span className="ks-step-num">05</span>
                  <h2 className="ks-display" style={{ margin: '0 0 6px', fontSize: 17, fontWeight: 700 }}>
                    {t('landing.steps.s5Title')}
                  </h2>
                  <p className="ks-help-text">{t('landing.steps.s5Desc')}</p>
                </div>
                <div>
                  <h2 className="ks-display" style={{ margin: '0 0 10px', fontSize: 19, fontWeight: 700 }}>
                    {t('landing.responsibleTitle')}
                  </h2>
                  <p className="ks-help-text" style={{ fontSize: 13.5, marginBottom: 8 }}>
                    {t('landing.responsibleBody1')}
                  </p>
                  <p className="ks-help-text" style={{ fontSize: 13.5 }}>{t('landing.responsibleBody2')}</p>
                </div>
              </section>
            </div>
          )}

          {/* 7. PROFILE & SETTINGS TAB */}
          {activeTab === 'profile' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              <div>
                <h1 className="ks-display" style={{ margin: 0, fontSize: 26, fontWeight: 700 }}>{t('profile.title')}</h1>
                <p className="ks-help-text" style={{ marginTop: 4 }}>{t('profile.subtitle')}</p>
              </div>

              <div className="ks-split-grid">
                <form onSubmit={handleSaveProfile} className="ks-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div className="ks-field">
                    <label className="ks-label">{t('profile.languageLabel')}</label>
                    <LanguageSelector variant="light" />
                    <p className="ks-help-text">{t('profile.languageHelp')}</p>
                  </div>

                  <div className="ks-field">
                    <label className="ks-label">{t('auth.fullName')}</label>
                    <input
                      type="text"
                      required
                      value={profName}
                      onChange={(e) => setProfName(e.target.value)}
                      className="ks-input"
                    />
                  </div>

                  <div className="ks-field">
                    <label className="ks-label">{t('auth.email')}</label>
                    <input
                      type="email"
                      disabled
                      value={user.email}
                      className="ks-input"
                      style={{ backgroundColor: 'var(--ks-bg-subtle)' }}
                    />
                  </div>

                  <div className="ks-field">
                    <label className="ks-label">{t('auth.phone')}</label>
                    <input
                      type="tel"
                      value={profPhone}
                      onChange={(e) => setProfPhone(e.target.value)}
                      placeholder={t('auth.phonePlaceholder')}
                      className="ks-input"
                    />
                  </div>

                  <div className="ks-field">
                    <label className="ks-label">{t('profile.defaultMode')}</label>
                    <select
                      value={profMode}
                      onChange={(e) => setProfMode(e.target.value as TravelMode)}
                      className="ks-select"
                    >
                      <option value="car">{t('planner.modes.car')}</option>
                      <option value="bus">{t('planner.modes.bus')}</option>
                      <option value="two_wheeler">{t('planner.modes.two_wheeler')}</option>
                      <option value="other">{t('planner.modes.other')}</option>
                    </select>
                  </div>

                  <div className="ks-field">
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
                      <span className="ks-label">{t('profile.threshold')}</span>
                      <strong className="ks-mono" style={{ color: 'var(--ks-amber-deep)' }}>
                        {profThreshold}/100
                      </strong>
                    </div>
                    <input
                      type="range"
                      min={15}
                      max={90}
                      step={5}
                      value={profThreshold}
                      onChange={(e) => setProfThreshold(Number(e.target.value))}
                      style={{ accentColor: 'var(--ks-saffron)', width: '100%' }}
                    />
                  </div>

                  <label style={{ display: 'flex', alignItems: 'center', gap: 9, fontSize: 13, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={profInappAlert}
                      onChange={(e) => setProfInappAlert(e.target.checked)}
                    />
                    {t('profile.inAppAlerts')}
                  </label>

                  <label style={{ display: 'flex', alignItems: 'center', gap: 9, fontSize: 13, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={profEmailAlert}
                      onChange={(e) => setProfEmailAlert(e.target.checked)}
                    />
                    {t('profile.emailAlerts')}
                  </label>

                  <button type="submit" disabled={profSaving} className="ks-btn ks-btn--primary">
                    {profSaving ? t('profile.savingBtn') : t('profile.saveBtn')}
                  </button>

                  {profMsg && <div className="ks-alert-banner ks-alert-banner--success">{profMsg}</div>}
                </form>

                <section className="ks-card" style={{ display: 'flex', flexDirection: 'column', gap: 12, alignSelf: 'start' }}>
                  <h2 className="ks-display" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>{t('profile.infraTitle')}</h2>
                  <div style={{ fontSize: 13 }}>
                    {[
                      {
                        k: t('profile.authMode'),
                        v: authMode?.mode === 'cognito' ? 'Amazon Cognito' : authMode?.label || 'Local Session',
                      },
                      {
                        k: t('profile.weatherProvider'),
                        v: healthInfo?.integrations?.weather || 'Open-Meteo',
                      },
                      {
                        k: t('profile.geocodingProvider'),
                        v: healthInfo?.integrations?.geocoding || 'OSM Nominatim',
                      },
                      {
                        k: t('profile.routingProvider'),
                        v: healthInfo?.integrations?.routing || 'OSRM / Configured',
                      },
                      {
                        k: t('profile.advisorStatus'),
                        v: healthInfo?.integrations?.geminiConfigured
                          ? t('profile.configured')
                          : t('profile.notConfigured'),
                      },
                      {
                        k: t('profile.emailDelivery'),
                        v: healthInfo?.integrations?.emailConfigured
                          ? `${healthInfo?.integrations?.emailProvider || 'Resend'} (${t('profile.configured')})`
                          : t('profile.notConfigured'),
                      },
                    ].map((row) => (
                      <div
                        key={row.k}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          gap: 10,
                          padding: '10px 0',
                          borderBottom: '1px solid var(--ks-border)',
                        }}
                      >
                        <span style={{ color: 'var(--ks-ink-muted)' }}>{row.k}</span>
                        <strong style={{ color: 'var(--ks-ink)', textAlign: 'right' }}>{row.v}</strong>
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
