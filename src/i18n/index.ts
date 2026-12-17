import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { getLanguageMeta, isSupportedLanguage, type SupportedLanguage } from './languages';
import { en } from './locales/en';
import { hi } from './locales/hi';
import { or as orLocale } from './locales/or';
import { bn } from './locales/bn';
import { ta } from './locales/ta';
import { te } from './locales/te';
import { mr } from './locales/mr';
import { gu } from './locales/gu';
import { kn } from './locales/kn';
import { ml } from './locales/ml';

export const LANGUAGE_STORAGE_KEY = 'kohra_saathi_lang';

export const resources = {
  en: { translation: en },
  hi: { translation: hi },
  or: { translation: orLocale },
  bn: { translation: bn },
  ta: { translation: ta },
  te: { translation: te },
  mr: { translation: mr },
  gu: { translation: gu },
  kn: { translation: kn },
  ml: { translation: ml },
} as const;

export function getSavedLanguage(): SupportedLanguage {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
      if (isSupportedLanguage(saved)) return saved;
    }
  } catch {
    // ignore storage access issues
  }
  return 'en';
}

export function applyDocumentLanguage(lang: SupportedLanguage) {
  if (typeof document !== 'undefined') {
    const meta = getLanguageMeta(lang);
    document.documentElement.lang = meta.code;
  }
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
    }
  } catch {
    // ignore storage errors
  }
}

const initialLanguage = getSavedLanguage();

i18n.use(initReactI18next).init({
  resources: resources as any,
  lng: initialLanguage,
  fallbackLng: 'en',
  interpolation: {
    escapeValue: false,
  },
  returnNull: false,
});

applyDocumentLanguage(initialLanguage);

i18n.on('languageChanged', (lng) => {
  const safeLng: SupportedLanguage = isSupportedLanguage(lng) ? lng : 'en';
  applyDocumentLanguage(safeLng);
});

export default i18n;
