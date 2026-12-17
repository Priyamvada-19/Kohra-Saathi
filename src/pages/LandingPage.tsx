import { useEffect, useState } from 'react';
import {
  ArrowRight,
  ArrowUpDown,
  Bike,
  Bus,
  CalendarClock,
  Car,
  Clock,
  Compass,
  Eye,
  Gauge,
  Loader2,
  MapPin,
  Navigation,
  Route,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import corridorMountainPassImg from '../assets/images/corridor_mountain_pass_1797483830639.jpg';
import corridorYamunaMistImg from '../assets/images/corridor_yamuna_mist_1797483830696.jpg';
import heroFogHighwayImg from '../assets/images/hero_foggy_highway_1797483830319.jpg';
import { DepartureSimulator } from '../components/DepartureSimulator';
import { JourneyTimeline } from '../components/JourneyTimeline';
import { LanguageSelector } from '../components/LanguageSelector';
import { LocationAutocomplete } from '../components/LocationAutocomplete';
import { RiskAssessmentPanel } from '../components/RiskAssessmentPanel';
import { RouteMap } from '../components/RouteMap';
import { api } from '../services/api';
import type { IndiaPlace, JourneyAssessment, RouteInfo, TravelMode, UserProfile } from '../types/kohra';

interface LandingPageProps {
  user: UserProfile | null;
  onNavigateAuth: (view?: 'login' | 'register') => void;
  onOpenDashboard: () => void;
}

export function LandingPage({ user, onNavigateAuth, onOpenDashboard }: LandingPageProps) {
  const { t } = useTranslation();
  const [origin, setOrigin] = useState<IndiaPlace | null>(null);
  const [destination, setDestination] = useState<IndiaPlace | null>(null);
  const [travelMode, setTravelMode] = useState<TravelMode>('car');
  const [departureDate, setDepartureDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [departureTime, setDepartureTime] = useState('06:00');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewResult, setPreviewResult] = useState<{ route: RouteInfo; assessment: JourneyAssessment } | null>(null);
  const [selectedSegIdx, setSelectedSegIdx] = useState<number | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  const [legalModal, setLegalModal] = useState<'privacy' | 'terms' | 'contact' | null>(null);
  const [navScrolled, setNavScrolled] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(false);
  const [activeBrandLang, setActiveBrandLang] = useState<'en' | 'hi'>('en');
  const [hasAnimatedCycle, setHasAnimatedCycle] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onScroll = () => setNavScrolled(window.scrollY > 36);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduceMotion(mq.matches);
    const onChange = (ev: MediaQueryListEvent) => setReduceMotion(ev.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  useEffect(() => {
    if (reduceMotion) return;
    const timer = window.setInterval(() => {
      setHasAnimatedCycle(true);
      setActiveBrandLang((prev) => (prev === 'en' ? 'hi' : 'en'));
    }, 3200);
    return () => window.clearInterval(timer);
  }, [reduceMotion]);

  const handleSelectSegment = (idx: number) => {
    setSelectedSegIdx(idx);
    setFocusTick((tTick) => tTick + 1);
  };

  const handlePreview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!origin || !destination) {
      setPreviewError(t('planner.selectBothError'));
      return;
    }
    setPreviewLoading(true);
    setPreviewError(null);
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
      setPreviewResult(res);
      setSelectedSegIdx(res.assessment.highest_risk_segment_index ?? 0);
    } catch (err) {
      setPreviewError((err as Error).message || t('common.unavailable'));
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleSwap = () => {
    const prevO = origin;
    setOrigin(destination);
    setDestination(prevO);
  };

  const modeOptions: Array<{ id: TravelMode; label: string; icon: typeof Car }> = [
    { id: 'car', label: t('planner.modes.car'), icon: Car },
    { id: 'bus', label: t('planner.modes.bus'), icon: Bus },
    { id: 'two_wheeler', label: t('planner.modes.two_wheeler'), icon: Bike },
    { id: 'other', label: t('planner.modes.other'), icon: Navigation },
  ];

  const whyPillars = [
    { icon: Route, title: t('landing.whyCards.w1Title'), desc: t('landing.whyCards.w1Desc') },
    { icon: Eye, title: t('landing.whyCards.w2Title'), desc: t('landing.whyCards.w2Desc') },
    { icon: CalendarClock, title: t('landing.whyCards.w3Title'), desc: t('landing.whyCards.w3Desc') },
  ];

  const featureCards = [
    { icon: ShieldCheck, title: t('landing.features.f1Title'), desc: t('landing.features.f1Desc'), wide: true },
    { icon: MapPin, title: t('landing.features.f2Title'), desc: t('landing.features.f2Desc'), wide: true },
    { icon: Gauge, title: t('landing.features.f3Title'), desc: t('landing.features.f3Desc'), wide: false },
    { icon: Clock, title: t('landing.features.f4Title'), desc: t('landing.features.f4Desc'), wide: false },
    { icon: Sparkles, title: t('landing.features.f5Title'), desc: t('landing.features.f5Desc'), wide: false },
  ];

  const howItWorksSteps = [
    { num: '01', icon: MapPin, title: t('landing.steps.s1Title'), desc: t('landing.steps.s1Desc') },
    { num: '02', icon: CalendarClock, title: t('landing.steps.s2Title'), desc: t('landing.steps.s2Desc') },
    { num: '03', icon: Compass, title: t('landing.steps.s3Title'), desc: t('landing.steps.s3Desc') },
    { num: '04', icon: Clock, title: t('landing.steps.s4Title'), desc: t('landing.steps.s4Desc') },
  ];

  return (
    <div style={{ minHeight: '100vh', backgroundColor: 'var(--ks-bg-page)', color: 'var(--ks-ink)' }}>
      {/* Transparent-to-Solid Forest Green Navigation Bar */}
      <header className={`ks-topnav ${navScrolled ? 'ks-topnav--scrolled' : ''}`}>
        <div className="ks-topnav-inner">
          <a href="#top" className="ks-brand">
            <span className="ks-brand-mark" aria-hidden="true">
              <Compass size={20} />
            </span>
            <span className="ks-brand-title">
              <span>{t('brand.name')}</span>
              <span className="ks-brand-hindi">· {t('brand.hindiName')}</span>
            </span>
          </a>

          <nav className="ks-nav-links" aria-label="Main navigation">
            <a href="#preview" className="ks-nav-link">
              {t('nav.preview')}
            </a>
            <a href="#why" className="ks-nav-link">
              {t('landing.whyEyebrow')}
            </a>
            <a href="#how-it-works" className="ks-nav-link">
              {t('nav.howItWorks')}
            </a>
            <a href="#features" className="ks-nav-link">
              {t('nav.features')}
            </a>
          </nav>

          <div className="ks-nav-actions">
            <LanguageSelector variant="dark" compact />
            {!user && (
              <button
                type="button"
                onClick={() => onNavigateAuth('login')}
                className="ks-btn ks-btn--outline-dark ks-btn--sm"
              >
                {t('nav.signIn')}
              </button>
            )}
            <button
              type="button"
              onClick={() => (user ? onOpenDashboard() : onNavigateAuth('register'))}
              className="ks-btn ks-btn--primary ks-btn--sm"
            >
              {user ? t('nav.openDashboard') : t('nav.planYourJourney')}
            </button>
          </div>
        </div>
      </header>

      {/* Full-Screen Foggy Highway Hero & Animated Bilingual Identity */}
      <section id="top" className="ks-hero">
        <img
          src={heroFogHighwayImg}
          alt="Early morning foggy Indian highway corridor at dawn"
          className="ks-hero-bg"
        />
        <div className="ks-hero-scrim" aria-hidden="true" />

        <div className="ks-container ks-hero-inner">
          <div className="ks-hero-editorial">
            <p className="ks-hero-kicker">
              {t('landing.heroEyebrow')} · {t('brand.coverage')}
            </p>

            <span className="ks-sr-only">KOHRA SAATHI — कोहरा साथी</span>

            {reduceMotion ? (
              <div className="ks-hero-brand-static">
                <div className="ks-hero-brand-display ks-hero-brand-display--en">
                  <span className="ks-hero-brand-word-primary">KOHRA</span>
                  <span className="ks-hero-brand-word-en-accent">SAATHI</span>
                </div>
                <div className="ks-hero-brand-display ks-hero-brand-display--hi" style={{ marginTop: 4 }}>
                  <span className="ks-hero-brand-word-primary">कोहरा</span>
                  <span className="ks-hero-brand-word-hi-accent">साथी</span>
                </div>
                <div className="ks-hero-tagline-en" style={{ marginTop: 10 }}>
                  Every journey, a little safer.
                </div>
                <div className="ks-hero-tagline-hi" style={{ marginTop: 4 }}>
                  हर सफ़र, थोड़ा और सुरक्षित।
                </div>
              </div>
            ) : (
              <>
                <div className="ks-bilingual-stage" aria-hidden="true">
                  <div
                    className={`ks-bilingual-layer ks-hero-brand-display ks-hero-brand-display--en ${
                      activeBrandLang === 'en'
                        ? `ks-bilingual-layer--active ${hasAnimatedCycle ? 'ks-bilingual-layer--entering' : ''}`
                        : ''
                    }`}
                  >
                    <span className="ks-hero-brand-word-primary">KOHRA</span>
                    <span className="ks-hero-brand-word-en-accent">SAATHI</span>
                  </div>

                  <div
                    className={`ks-bilingual-layer ks-hero-brand-display ks-hero-brand-display--hi ${
                      activeBrandLang === 'hi'
                        ? `ks-bilingual-layer--active ${hasAnimatedCycle ? 'ks-bilingual-layer--entering' : ''}`
                        : ''
                    }`}
                  >
                    <span className="ks-hero-brand-word-primary">कोहरा</span>
                    <span className="ks-hero-brand-word-hi-accent">साथी</span>
                  </div>
                </div>

                <div className="ks-bilingual-stage ks-hero-tagline-stage" aria-live="off">
                  <div
                    className={`ks-bilingual-layer ks-hero-tagline-en ${
                      activeBrandLang === 'en'
                        ? `ks-bilingual-layer--active ${hasAnimatedCycle ? 'ks-bilingual-layer--entering' : ''}`
                        : ''
                    }`}
                  >
                    Every journey, a little safer.
                  </div>

                  <div
                    className={`ks-bilingual-layer ks-hero-tagline-hi ${
                      activeBrandLang === 'hi'
                        ? `ks-bilingual-layer--active ${hasAnimatedCycle ? 'ks-bilingual-layer--entering' : ''}`
                        : ''
                    }`}
                  >
                    हर सफ़र, थोड़ा और सुरक्षित।
                  </div>
                </div>
              </>
            )}

            <div className="ks-hero-rule" aria-hidden="true" />

            <h1 className="ks-hero-h1">{t('landing.heroHeadline')}</h1>

            <p className="ks-hero-desc">{t('landing.heroDescription')}</p>

            <div className="ks-hero-ctas">
              <button
                type="button"
                onClick={() => (user ? onOpenDashboard() : onNavigateAuth('register'))}
                className="ks-btn ks-btn--primary"
              >
                {t('landing.heroPrimaryCta')}
                <ArrowRight size={17} />
              </button>
              <a href="#how-it-works" className="ks-btn ks-btn--hero-glass">
                {t('landing.heroSecondaryCta')}
              </a>
            </div>
          </div>
        </div>
      </section>

      {/* Section 1: Quick Route Check (Warm Ivory Surface) */}
      <section id="preview" className="ks-section">
        <div className="ks-container" style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'flex-end',
              justifyContent: 'space-between',
              gap: 14,
            }}
          >
            <div className="ks-section-head" style={{ marginBottom: 0 }}>
              <div className="ks-eyebrow">{t('landing.previewEyebrow')}</div>
              <h2 className="ks-h2">{t('landing.previewTitle')}</h2>
              <p className="ks-section-sub">{t('landing.previewSubtitle')}</p>
            </div>
            {!user && (
              <button
                type="button"
                onClick={() => onNavigateAuth('register')}
                className="ks-btn ks-btn--ghost ks-btn--sm"
                style={{ color: 'var(--ks-forest)', fontWeight: 700 }}
              >
                {t('landing.previewCreateAccount')}
              </button>
            )}
          </div>

          <form onSubmit={handlePreview} className="ks-planner-card">
            <div className="ks-planner-steps">
              <div className="ks-step-card">
                <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ks-deep-green)' }}>
                  {t('planner.step1Title')}
                </div>
                <p className="ks-help-text">{t('planner.step1Help')}</p>
                <LocationAutocomplete
                  id="landing-origin"
                  placeholder={t('planner.originPlaceholder')}
                  value={origin}
                  onChange={setOrigin}
                />
              </div>

              <div className="ks-step-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ks-deep-green)' }}>
                    {t('planner.step2Title')}
                  </div>
                  <button
                    type="button"
                    onClick={handleSwap}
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
                  id="landing-dest"
                  placeholder={t('planner.destPlaceholder')}
                  value={destination}
                  onChange={setDestination}
                />
              </div>

              <div className="ks-step-card">
                <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ks-deep-green)' }}>
                  {t('planner.step3Title')}
                </div>
                <p className="ks-help-text">{t('planner.step3Help')}</p>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
                  <div className="ks-field">
                    <label htmlFor="landing-date" className="ks-label">
                      {t('planner.dateLabel')}
                    </label>
                    <input
                      id="landing-date"
                      type="date"
                      value={departureDate}
                      onChange={(e) => setDepartureDate(e.target.value)}
                      className="ks-input ks-input--mono"
                    />
                  </div>
                  <div className="ks-field">
                    <label htmlFor="landing-time" className="ks-label">
                      {t('planner.timeLabel')}
                    </label>
                    <input
                      id="landing-time"
                      type="time"
                      value={departureTime}
                      onChange={(e) => setDepartureTime(e.target.value)}
                      className="ks-input ks-input--mono"
                    />
                  </div>
                </div>
              </div>

              <div className="ks-step-card">
                <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ks-deep-green)' }}>
                  {t('planner.step4Title')}
                </div>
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

            {previewError && <div className="ks-alert-banner ks-alert-banner--error">{previewError}</div>}

            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 12 }}>
              <button type="submit" disabled={previewLoading} className="ks-btn ks-btn--primary">
                {previewLoading ? <Loader2 size={17} className="ks-spin" /> : <Compass size={17} />}
                {previewLoading ? t('planner.checkingBtn') : t('planner.checkJourneyBtn')}
              </button>
            </div>
          </form>

          {previewResult && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              <RiskAssessmentPanel
                assessment={previewResult.assessment}
                routeProvider={previewResult.route.provider}
                isFallback={previewResult.route.isFallback}
                providerNotice={previewResult.route.providerNotice}
                distanceKm={previewResult.route.distanceKm}
                durationMin={previewResult.route.durationMin}
                onSelectSegment={handleSelectSegment}
              />
              <RouteMap
                geometry={previewResult.route.geometry}
                segments={previewResult.assessment.segments}
                selectedSegmentIndex={selectedSegIdx}
                highestRiskSegmentIndex={previewResult.assessment.highest_risk_segment_index}
                focusTick={focusTick}
                onSelectSegment={handleSelectSegment}
                heightPx={400}
              />
              <JourneyTimeline
                segments={previewResult.assessment.segments}
                selectedSegmentIndex={selectedSegIdx}
                highestRiskSegmentIndex={previewResult.assessment.highest_risk_segment_index}
                onSelectSegment={handleSelectSegment}
              />
              <DepartureSimulator
                origin={origin}
                destination={destination}
                travelMode={travelMode}
                baseDate={departureDate}
                baseTime={departureTime}
                onSelectSegment={handleSelectSegment}
              />
            </div>
          )}
        </div>
      </section>

      {/* Section 2: Why KOHRA SAATHI? */}
      <section id="why" className="ks-section ks-section--alt">
        <div className="ks-container">
          <div className="ks-section-head">
            <div className="ks-eyebrow">{t('landing.whyEyebrow')}</div>
            <h2 className="ks-h2">{t('landing.whyTitle')}</h2>
            <p className="ks-section-sub">{t('landing.whySubtitle')}</p>
          </div>
          <div className="ks-why-grid">
            {whyPillars.map((pillar) => {
              const PillarIcon = pillar.icon;
              return (
                <article key={pillar.title} className="ks-why-card ks-card--hover">
                  <div className="ks-why-accent" aria-hidden="true">
                    <PillarIcon size={19} />
                  </div>
                  <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: 'var(--ks-deep-green)' }}>
                    {pillar.title}
                  </h3>
                  <p className="ks-help-text" style={{ fontSize: 14 }}>
                    {pillar.desc}
                  </p>
                </article>
              );
            })}
          </div>
        </div>
      </section>

      {/* Section 3: How KOHRA SAATHI Works (4 Clear Steps) + Corridor Photography */}
      <section id="how-it-works" className="ks-section">
        <div className="ks-container">
          <div className="ks-section-head">
            <div className="ks-eyebrow">{t('nav.howItWorks')}</div>
            <h2 className="ks-h2">{t('landing.howItWorksTitle')}</h2>
            <p className="ks-section-sub">{t('landing.howItWorksSubtitle')}</p>
          </div>

          <div className="ks-steps-grid">
            {howItWorksSteps.map((st) => {
              const StepIcon = st.icon;
              return (
                <article key={st.num} className="ks-card ks-card--hover">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                    <span className="ks-step-num" style={{ marginBottom: 0 }}>
                      {st.num}
                    </span>
                    <span style={{ color: 'var(--ks-terracotta)' }} aria-hidden="true">
                      <StepIcon size={17} />
                    </span>
                  </div>
                  <h3 style={{ margin: '0 0 8px', fontSize: 15.5, fontWeight: 700, color: 'var(--ks-deep-green)' }}>
                    {st.title}
                  </h3>
                  <p className="ks-help-text" style={{ fontSize: 13.5 }}>
                    {st.desc}
                  </p>
                </article>
              );
            })}
          </div>

          <div className="ks-corridors-grid">
            <div className="ks-corridor-card">
              <img
                src={corridorYamunaMistImg}
                alt="North Indian highway corridor bordered by mustard fields in winter morning mist"
                loading="lazy"
              />
              <div className="ks-corridor-body">
                <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ks-terracotta)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
                  {t('landing.features.f2Title')}
                </div>
                <p className="ks-help-text" style={{ marginTop: 6, fontSize: 13.5 }}>
                  {t('landing.heroVisualCaption')}
                </p>
              </div>
            </div>

            <div className="ks-corridor-card">
              <img
                src={corridorMountainPassImg}
                alt="Himalayan foothill road curving through pine slopes and valley mist"
                loading="lazy"
              />
              <div className="ks-corridor-body">
                <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ks-forest)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
                  {t('brand.coverage')}
                </div>
                <p className="ks-help-text" style={{ marginTop: 6, fontSize: 13.5 }}>
                  {t('landing.features.f3Desc')}
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Section 4: Signature Features Bento Grid */}
      <section id="features" className="ks-section ks-section--alt">
        <div className="ks-container">
          <div className="ks-section-head">
            <div className="ks-eyebrow">{t('nav.features')}</div>
            <h2 className="ks-h2">{t('landing.featuresTitle')}</h2>
            <p className="ks-section-sub">{t('landing.featuresSubtitle')}</p>
          </div>
          <div className="ks-features-grid">
            {featureCards.map((card) => {
              const CardIcon = card.icon;
              return (
                <article
                  key={card.title}
                  className={`ks-card ks-card--hover ${card.wide ? 'ks-feature-card--wide' : 'ks-feature-card'}`}
                >
                  <div className="ks-feature-icon" aria-hidden="true">
                    <CardIcon size={20} />
                  </div>
                  <h3 style={{ margin: '0 0 8px', fontSize: 17, fontWeight: 700, color: 'var(--ks-deep-green)' }}>
                    {card.title}
                  </h3>
                  <p className="ks-help-text" style={{ fontSize: 14 }}>
                    {card.desc}
                  </p>
                </article>
              );
            })}
          </div>
        </div>
      </section>

      {/* Section 5: Responsible Travel Information & Transparency */}
      <section id="transparency" className="ks-section">
        <div className="ks-container">
          <div className="ks-responsible-box">
            <div>
              <div className="ks-eyebrow">{t('brand.coverage')}</div>
              <h2 className="ks-h2" style={{ fontSize: 24 }}>
                {t('landing.responsibleTitle')}
              </h2>
              <p className="ks-help-text" style={{ marginTop: 10, fontSize: 13.5 }}>
                <span className="ks-hindi-serif" style={{ color: 'var(--ks-forest)', fontWeight: 600 }}>
                  {t('brand.hindiTagline')}
                </span>
                {' · '}
                {t('brand.tagline')}
              </p>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <p style={{ margin: 0, fontSize: 14.5, lineHeight: 1.65, color: 'var(--ks-ink)' }}>
                {t('landing.responsibleBody1')}
              </p>
              <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.65, color: 'var(--ks-ink-muted)' }}>
                {t('landing.responsibleBody2')}
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Deep Green Footer */}
      <footer className="ks-footer">
        <div className="ks-container">
          <div className="ks-footer-grid">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span className="ks-brand-mark" aria-hidden="true">
                  <Compass size={18} />
                </span>
                <div className="ks-brand-title">
                  <span>{t('brand.name')}</span>
                  <span className="ks-brand-hindi">· {t('brand.hindiName')}</span>
                </div>
              </div>
              <div style={{ fontSize: 13.5, color: 'var(--ks-ivory)' }}>
                <span className="ks-hindi-serif" style={{ color: 'var(--ks-saffron)' }}>
                  {t('brand.hindiTagline')}
                </span>{' '}
                · {t('brand.tagline')}
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--ks-mist-sage)' }}>{t('landing.footerSubtitle')}</div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13.5 }}>
              <a href="#preview" className="ks-nav-link">
                {t('nav.preview')}
              </a>
              <a href="#why" className="ks-nav-link">
                {t('landing.whyEyebrow')}
              </a>
              <a href="#how-it-works" className="ks-nav-link">
                {t('nav.howItWorks')}
              </a>
              <a href="#features" className="ks-nav-link">
                {t('nav.features')}
              </a>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'flex-start' }}>
              <LanguageSelector variant="dark" compact />
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16 }}>
                <button
                  type="button"
                  onClick={() => setLegalModal('privacy')}
                  style={{ background: 'none', border: 'none', color: 'var(--ks-ivory)', cursor: 'pointer', fontSize: 13, padding: 0 }}
                >
                  {t('landing.footerPrivacy')}
                </button>
                <button
                  type="button"
                  onClick={() => setLegalModal('terms')}
                  style={{ background: 'none', border: 'none', color: 'var(--ks-ivory)', cursor: 'pointer', fontSize: 13, padding: 0 }}
                >
                  {t('landing.footerTerms')}
                </button>
                <button
                  type="button"
                  onClick={() => setLegalModal('contact')}
                  style={{ background: 'none', border: 'none', color: 'var(--ks-ivory)', cursor: 'pointer', fontSize: 13, padding: 0 }}
                >
                  {t('landing.footerContact')}
                </button>
              </div>
              <div style={{ fontSize: 12, color: 'var(--ks-mist-sage)' }}>{t('brand.coverage')}</div>
            </div>
          </div>
        </div>
      </footer>

      {/* Legal / Info Modal */}
      {legalModal && (
        <div className="ks-modal-backdrop" role="dialog" aria-modal="true">
          <div className="ks-modal-box">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
              <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: 'var(--ks-deep-green)' }}>
                {legalModal === 'privacy'
                  ? t('landing.footerPrivacy')
                  : legalModal === 'terms'
                    ? t('landing.footerTerms')
                    : t('landing.footerContact')}
              </h3>
              <button
                type="button"
                onClick={() => setLegalModal(null)}
                aria-label={t('common.close')}
                className="ks-btn ks-btn--ghost ks-btn--sm"
              >
                <X size={18} />
              </button>
            </div>
            <div style={{ fontSize: 13.5, lineHeight: 1.65, color: 'var(--ks-ink-muted)', display: 'flex', flexDirection: 'column', gap: 10 }}>
              {legalModal === 'privacy' && (
                <>
                  <p style={{ margin: 0 }}>{t('landing.responsibleBody1')}</p>
                  <p style={{ margin: 0 }}>{t('auth.footerSecurity')}</p>
                </>
              )}
              {legalModal === 'terms' && (
                <>
                  <p style={{ margin: 0 }}>{t('landing.responsibleBody1')}</p>
                  <p style={{ margin: 0 }}>{t('landing.responsibleBody2')}</p>
                </>
              )}
              {legalModal === 'contact' && (
                <>
                  <p style={{ margin: 0 }}>
                    <strong>{t('brand.name')}</strong> ({t('brand.hindiName')})
                  </p>
                  <p className="ks-mono" style={{ margin: 0, color: 'var(--ks-forest)', fontWeight: 700 }}>
                    support@kohrasaathi.in
                  </p>
                  <p style={{ margin: 0 }}>{t('brand.coverage')}</p>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
