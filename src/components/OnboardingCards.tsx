import React, { useState } from 'react';
import { ArrowLeft, ArrowRight, CheckCircle2, Clock, Compass, MapPin, ShieldCheck, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export const ONBOARDING_STORAGE_KEY = 'kohra_saathi_onboarding_done';

interface OnboardingCardsProps {
  onDismiss: () => void;
  onStartPlanning?: () => void;
}

export const OnboardingCards: React.FC<OnboardingCardsProps> = ({ onDismiss, onStartPlanning }) => {
  const { t } = useTranslation();
  const [step, setStep] = useState(0);

  const cards = [
    {
      icon: Compass,
      title: t('onboarding.c1Title'),
      desc: t('onboarding.c1Desc'),
    },
    {
      icon: MapPin,
      title: t('onboarding.c2Title'),
      desc: t('onboarding.c2Desc'),
    },
    {
      icon: ShieldCheck,
      title: t('onboarding.c3Title'),
      desc: t('onboarding.c3Desc'),
    },
    {
      icon: Clock,
      title: t('onboarding.c4Title'),
      desc: t('onboarding.c4Desc'),
    },
    {
      icon: CheckCircle2,
      title: t('onboarding.c5Title'),
      desc: t('onboarding.c5Desc'),
    },
  ];

  const current = cards[step];
  const Icon = current.icon;

  const markDone = () => {
    try {
      window.localStorage.setItem(ONBOARDING_STORAGE_KEY, '1');
    } catch {
      // ignore storage restrictions
    }
  };

  const handleSkip = () => {
    markDone();
    onDismiss();
  };

  const handleFinish = () => {
    markDone();
    onDismiss();
    onStartPlanning?.();
  };

  return (
    <section className="ks-onboarding ks-animate-in" aria-label={t('onboarding.badge')}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span
            style={{
              fontSize: 11,
              fontWeight: 700,
              textTransform: 'uppercase',
              letterSpacing: '0.09em',
              color: 'var(--ks-saffron)',
            }}
          >
            {t('onboarding.badge')}
          </span>
          <span className="ks-mono" style={{ fontSize: 12, color: 'var(--ks-mist-sage)' }}>
            {t('onboarding.stepCount', { current: step + 1, total: cards.length })}
          </span>
        </div>

        <button
          type="button"
          onClick={handleSkip}
          style={{
            background: 'transparent',
            border: '1px solid rgba(185, 201, 194, 0.32)',
            borderRadius: 8,
            color: 'var(--ks-ivory)',
            fontSize: 12,
            fontWeight: 600,
            padding: '5px 10px',
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
          }}
        >
          {t('onboarding.skip')}
          <X size={13} />
        </button>
      </div>

      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 14 }}>
        <div
          style={{
            width: 44,
            height: 44,
            borderRadius: 11,
            backgroundColor: 'rgba(217, 154, 67, 0.16)',
            border: '1px solid rgba(217, 154, 67, 0.44)',
            color: 'var(--ks-saffron)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          <Icon size={22} />
        </div>
        <div>
          <h2 className="ks-display" style={{ margin: 0, fontSize: 19, fontWeight: 700, color: 'var(--ks-white)' }}>
            {current.title}
          </h2>
          <p style={{ margin: '5px 0 0', fontSize: 13.5, lineHeight: 1.55, color: 'rgba(243, 235, 221, 0.88)', maxWidth: 680 }}>
            {current.desc}
          </p>
        </div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div className="ks-onboarding-dots" role="tablist" aria-label={t('onboarding.badge')}>
          {cards.map((c, idx) => (
            <button
              key={c.title}
              type="button"
              onClick={() => setStep(idx)}
              aria-label={c.title}
              className={`ks-onboarding-dot ${idx === step ? 'ks-onboarding-dot--active' : ''}`}
              style={{ border: 'none', cursor: 'pointer', padding: 0 }}
            />
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {step > 0 && (
            <button
              type="button"
              onClick={() => setStep((s) => Math.max(0, s - 1))}
              className="ks-btn ks-btn--outline-dark ks-btn--sm"
            >
              <ArrowLeft size={14} />
              {t('onboarding.back')}
            </button>
          )}
          {step < cards.length - 1 ? (
            <button
              type="button"
              onClick={() => setStep((s) => Math.min(cards.length - 1, s + 1))}
              className="ks-btn ks-btn--primary ks-btn--sm"
            >
              {t('onboarding.next')}
              <ArrowRight size={14} />
            </button>
          ) : (
            <button type="button" onClick={handleFinish} className="ks-btn ks-btn--primary ks-btn--sm">
              {t('onboarding.finish')}
              <ArrowRight size={14} />
            </button>
          )}
        </div>
      </div>
    </section>
  );
};
