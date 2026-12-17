import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import heroFogHighwayImg from '../assets/images/hero_foggy_highway_1797483830319.jpg';

export const FogHighwayHeroScene: React.FC = () => {
  const { t } = useTranslation();
  const [parallax, setParallax] = useState({ x: 0, y: 0 });
  const [reduceMotion, setReduceMotion] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduceMotion(mq.matches);
    const onChange = (ev: MediaQueryListEvent) => setReduceMotion(ev.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (reduceMotion) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / rect.width - 0.5) * 8;
    const ny = ((e.clientY - rect.top) / rect.height - 0.5) * 6;
    setParallax({ x: nx, y: ny });
  };

  const handleMouseLeave = () => {
    if (!reduceMotion) setParallax({ x: 0, y: 0 });
  };

  return (
    <div
      className="ks-hero-scene"
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      aria-label={t('landing.heroVisualCaption')}
    >
      <img
        src={heroFogHighwayImg}
        alt="Early morning winter highway fog scene in northern India"
        className="ks-hero-photo"
        style={
          reduceMotion
            ? undefined
            : { transform: `scale(1.04) translate3d(${parallax.x.toFixed(1)}px, ${parallax.y.toFixed(1)}px, 0)` }
        }
      />

      <div className="ks-hero-scrim" />

      {/* Layered winter mist / fog clouds */}
      <div className="ks-fog-band ks-fog-band--1" aria-hidden="true" />
      <div className="ks-fog-band ks-fog-band--2" aria-hidden="true" />

      {/* Warm saffron headlight sweep & distant taillight glow */}
      <div className="ks-headlight-beam" aria-hidden="true" />
      <div className="ks-taillight-glow" aria-hidden="true" />

      {/* Animated SVG corridor light trail harmonized with Forest Green & Saffron */}
      <svg
        className="ks-hero-route-svg"
        viewBox="0 0 600 380"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <path
          d="M 55 315 C 155 280, 235 235, 315 205 C 395 175, 455 155, 535 125"
          fill="none"
          stroke="rgba(217, 154, 67, 0.28)"
          strokeWidth="5"
          strokeLinecap="round"
        />
        <path
          d="M 55 315 C 155 280, 235 235, 315 205 C 395 175, 455 155, 535 125"
          fill="none"
          stroke="#D99A43"
          strokeWidth="2.6"
          strokeLinecap="round"
          className="ks-route-dash-line"
        />
        <circle cx="55" cy="315" r="6.5" fill="#5B997C" stroke="#102820" strokeWidth="2.2" />
        <circle cx="315" cy="205" r="5.5" fill="#D99A43" stroke="#102820" strokeWidth="2.2" />
        <circle cx="535" cy="125" r="6.5" fill="#B9C9C2" stroke="#102820" strokeWidth="2.2" />
      </svg>

      <div className="ks-hero-scene-caption">
        <span>{t('landing.heroVisualCaption')}</span>
        <span className="ks-mono" style={{ color: 'var(--ks-saffron)', fontWeight: 700, whiteSpace: 'nowrap' }}>
          IST · Open-Meteo
        </span>
      </div>
    </div>
  );
};
