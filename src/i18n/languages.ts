export const SUPPORTED_LANGUAGE_CODES = [
  'en',
  'hi',
  'or',
  'bn',
  'ta',
  'te',
  'mr',
  'gu',
  'kn',
  'ml',
] as const;

export type SupportedLanguage = (typeof SUPPORTED_LANGUAGE_CODES)[number];

export interface LanguageMeta {
  code: SupportedLanguage;
  nativeLabel: string;
  englishName: string;
  bcp47: string;
}

export const SUPPORTED_LANGUAGES: LanguageMeta[] = [
  { code: 'en', nativeLabel: 'English', englishName: 'English', bcp47: 'en-IN' },
  { code: 'hi', nativeLabel: 'हिन्दी', englishName: 'Hindi', bcp47: 'hi-IN' },
  { code: 'or', nativeLabel: 'ଓଡ଼ିଆ', englishName: 'Odia', bcp47: 'or-IN' },
  { code: 'bn', nativeLabel: 'বাংলা', englishName: 'Bengali', bcp47: 'bn-IN' },
  { code: 'ta', nativeLabel: 'தமிழ்', englishName: 'Tamil', bcp47: 'ta-IN' },
  { code: 'te', nativeLabel: 'తెలుగు', englishName: 'Telugu', bcp47: 'te-IN' },
  { code: 'mr', nativeLabel: 'मराठी', englishName: 'Marathi', bcp47: 'mr-IN' },
  { code: 'gu', nativeLabel: 'ગુજરાતી', englishName: 'Gujarati', bcp47: 'gu-IN' },
  { code: 'kn', nativeLabel: 'ಕನ್ನಡ', englishName: 'Kannada', bcp47: 'kn-IN' },
  { code: 'ml', nativeLabel: 'മലയാളം', englishName: 'Malayalam', bcp47: 'ml-IN' },
];

export function isSupportedLanguage(code: unknown): code is SupportedLanguage {
  return typeof code === 'string' && (SUPPORTED_LANGUAGE_CODES as readonly string[]).includes(code);
}

export function getLanguageMeta(code: string | null | undefined): LanguageMeta {
  return SUPPORTED_LANGUAGES.find((l) => l.code === code) || SUPPORTED_LANGUAGES[0];
}
