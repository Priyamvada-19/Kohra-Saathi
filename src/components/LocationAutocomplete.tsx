import { useEffect, useRef, useState } from 'react';
import { Loader2, MapPin, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../services/api';
import type { IndiaPlace } from '../types/kohra';
import { formatNumber } from '../utils/riskStyles';

interface LocationAutocompleteProps {
  label?: string;
  placeholder: string;
  value: IndiaPlace | null;
  onChange: (place: IndiaPlace | null) => void;
  id?: string;
}

export function LocationAutocomplete({
  label,
  placeholder,
  value,
  onChange,
  id,
}: LocationAutocompleteProps) {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState(value?.displayName || '');
  const [results, setResults] = useState<IndiaPlace[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setQuery(value ? value.shortName + (value.state ? `, ${value.state}` : '') : '');
  }, [value]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    const selectedLabel = value ? value.shortName + (value.state ? `, ${value.state}` : '') : '';
    if (!isOpen || trimmed.length < 2 || trimmed === selectedLabel) {
      return;
    }

    const timer = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.geocode(trimmed);
        setResults(res.results || []);
      } catch (err) {
        setError((err as Error).message || t('planner.noLocationFound'));
        setResults([]);
      } finally {
        setLoading(false);
      }
    }, 380);

    return () => clearTimeout(timer);
  }, [query, isOpen, value, t]);

  return (
    <div ref={containerRef} className="ks-auto-wrap ks-field">
      {label ? (
        <label htmlFor={id} className="ks-label">
          {label}
        </label>
      ) : null}
      <div className="ks-auto-input-row">
        <MapPin className="ks-auto-icon" aria-hidden="true" />
        <input
          id={id}
          type="text"
          value={query}
          onFocus={() => setIsOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setIsOpen(true);
            if (value) onChange(null);
          }}
          placeholder={placeholder}
          autoComplete="off"
          className="ks-input ks-auto-input"
        />
        {loading ? (
          <Loader2
            size={16}
            className="ks-spin"
            style={{ position: 'absolute', right: 12, color: 'var(--ks-saffron-deep)' }}
          />
        ) : query ? (
          <button
            type="button"
            aria-label={t('planner.clearLocation')}
            onClick={() => {
              setQuery('');
              setResults([]);
              onChange(null);
              setIsOpen(false);
            }}
            className="ks-auto-clear"
          >
            <X size={16} />
          </button>
        ) : null}
      </div>

      {value && (
        <p className="ks-help-text ks-mono" style={{ fontSize: 11.5 }}>
          {formatNumber(value.latitude, i18n.language, 4)}°N, {formatNumber(value.longitude, i18n.language, 4)}°E
          {value.postcode ? ` · PIN ${value.postcode}` : ''} · {value.source}
        </p>
      )}

      {isOpen && (query.trim().length >= 2 || error) && (
        <div className="ks-auto-menu" role="listbox">
          {error ? (
            <div style={{ padding: '12px 14px', fontSize: 12.5, color: 'var(--ks-red)' }}>{error}</div>
          ) : loading && results.length === 0 ? (
            <div style={{ padding: '12px 14px', fontSize: 12.5, color: 'var(--ks-ink-muted)' }}>
              {t('planner.searchingLocations')}
            </div>
          ) : results.length === 0 ? (
            <div style={{ padding: '12px 14px', fontSize: 12.5, color: 'var(--ks-ink-muted)' }}>
              {t('planner.noLocationFound')}
            </div>
          ) : (
            <div>
              {results.map((place) => (
                <button
                  key={place.id}
                  type="button"
                  role="option"
                  onClick={() => {
                    onChange(place);
                    setQuery(place.shortName + (place.state ? `, ${place.state}` : ''));
                    setIsOpen(false);
                  }}
                  className="ks-auto-item"
                >
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ks-deep-green)' }}>
                    {place.shortName}
                    {place.state ? (
                      <span style={{ fontWeight: 500, color: 'var(--ks-ink-muted)' }}> · {place.state}</span>
                    ) : null}
                  </div>
                  <div
                    style={{
                      fontSize: 12,
                      color: 'var(--ks-ink-soft)',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      marginTop: 2,
                    }}
                  >
                    {place.displayName}
                  </div>
                  <div className="ks-mono" style={{ fontSize: 11, color: 'var(--ks-forest)', marginTop: 2 }}>
                    {formatNumber(place.latitude, i18n.language, 4)}°N,{' '}
                    {formatNumber(place.longitude, i18n.language, 4)}°E
                    {place.postcode ? ` · PIN ${place.postcode}` : ''}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
