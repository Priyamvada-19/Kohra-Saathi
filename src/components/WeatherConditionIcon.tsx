import React from 'react';

interface WeatherConditionIconProps {
  description?: string | null;
  visibilityM?: number | null;
  size?: number;
}

export const WeatherConditionIcon: React.FC<WeatherConditionIconProps> = ({
  description,
  visibilityM,
  size = 30,
}) => {
  const desc = (description || '').toLowerCase();
  const isFog =
    desc.includes('fog') ||
    desc.includes('mist') ||
    desc.includes('haze') ||
    (typeof visibilityM === 'number' && visibilityM < 1200);
  const isRain = desc.includes('rain') || desc.includes('drizzle') || desc.includes('shower') || desc.includes('thunder');
  const isClear = desc.includes('clear') || desc.includes('sun');

  if (isFog) {
    return (
      <svg width={size} height={size} viewBox="0 0 36 36" fill="none" aria-hidden="true">
        <path
          d="M9 17a6 6 0 0 1 11.4-2.5A4.5 4.5 0 0 1 28 18H9a4 4 0 0 1 0-1Z"
          fill="#B9C9C2"
          opacity="0.55"
        />
        <line x1="5" y1="22" x2="31" y2="22" stroke="#D99A43" strokeWidth="2.4" strokeLinecap="round" />
        <line x1="8" y1="26.5" x2="28" y2="26.5" stroke="#5B997C" strokeWidth="2.2" strokeLinecap="round" />
        <line x1="11" y1="31" x2="25" y2="31" stroke="#B9C9C2" strokeWidth="2" strokeLinecap="round" />
      </svg>
    );
  }

  if (isRain) {
    return (
      <svg width={size} height={size} viewBox="0 0 36 36" fill="none" aria-hidden="true">
        <path
          d="M9 20a6.5 6.5 0 0 1 12.2-3A4.8 4.8 0 0 1 29 20.5 4.5 4.5 0 0 1 24.5 25H10a4 4 0 0 1-1-5Z"
          fill="#5B997C"
          opacity="0.35"
          stroke="#173B32"
          strokeWidth="1.6"
        />
        <line x1="12" y1="27" x2="10.5" y2="32" stroke="#173B32" strokeWidth="2" strokeLinecap="round" />
        <line x1="18" y1="27" x2="16.5" y2="32" stroke="#173B32" strokeWidth="2" strokeLinecap="round" />
        <line x1="24" y1="27" x2="22.5" y2="32" stroke="#173B32" strokeWidth="2" strokeLinecap="round" />
      </svg>
    );
  }

  if (isClear) {
    return (
      <svg width={size} height={size} viewBox="0 0 36 36" fill="none" aria-hidden="true">
        <circle cx="18" cy="18" r="6.5" fill="#D99A43" />
        <g stroke="#D99A43" strokeWidth="2" strokeLinecap="round">
          <line x1="18" y1="5" x2="18" y2="8.5" />
          <line x1="18" y1="27.5" x2="18" y2="31" />
          <line x1="5" y1="18" x2="8.5" y2="18" />
          <line x1="27.5" y1="18" x2="31" y2="18" />
          <line x1="8.8" y1="8.8" x2="11.3" y2="11.3" />
          <line x1="24.7" y1="24.7" x2="27.2" y2="27.2" />
          <line x1="27.2" y1="8.8" x2="24.7" y2="11.3" />
          <line x1="11.3" y1="24.7" x2="8.8" y2="27.2" />
        </g>
      </svg>
    );
  }

  return (
    <svg width={size} height={size} viewBox="0 0 36 36" fill="none" aria-hidden="true">
      <circle cx="13.5" cy="14" r="4.5" fill="#D99A43" opacity="0.88" />
      <path
        d="M11 25h14.5a4.5 4.5 0 0 0 .5-8.95A6.2 6.2 0 0 0 14 15.5a5 5 0 0 0-3 9.5Z"
        fill="#E4ECE8"
        stroke="#4C5C62"
        strokeWidth="1.6"
      />
    </svg>
  );
};
