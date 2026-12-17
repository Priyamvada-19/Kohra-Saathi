import React from 'react';
import { Globe } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { SUPPORTED_LANGUAGES, isSupportedLanguage, type SupportedLanguage } from '../i18n/languages';
import { api, getAuthToken } from '../services/api';

interface LanguageSelectorProps {
  variant?: 'dark' | 'light';
  compact?: boolean;
  onLanguageChanged?: (lang: SupportedLanguage) => void;
  id?: string;
}

export const LanguageSelector: React.FC<LanguageSelectorProps> = ({
  variant = 'dark',
  compact = false,
  onLanguageChanged,
  id,
}) => {
  const { i18n, t } = useTranslation();
  const currentLang: SupportedLanguage = isSupportedLanguage(i18n.language) ? i18n.language : 'en';

  const handleChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const next = e.target.value;
    if (!isSupportedLanguage(next)) return;
    await i18n.changeLanguage(next);
    onLanguageChanged?.(next);
    if (getAuthToken()) {
      api.updateProfile({ preferredLanguage: next }).catch(() => {
        // non-blocking preference sync
      });
    }
  };

  return (
    <div className={`ks-lang-wrap ks-lang-wrap--${variant} ${compact ? 'ks-lang-wrap--compact' : ''}`}>
      <Globe className="ks-lang-icon" aria-hidden="true" />
      <select
        id={id}
        aria-label={t('nav.languageLabel')}
        value={currentLang}
        onChange={handleChange}
        className="ks-lang-select"
      >
        {SUPPORTED_LANGUAGES.map((lang) => (
          <option key={lang.code} value={lang.code}>
            {compact ? lang.nativeLabel : `${lang.nativeLabel} (${lang.englishName})`}
          </option>
        ))}
      </select>
    </div>
  );
};
