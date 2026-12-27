import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './locales/en.json';

export const LANGUAGE_STORAGE_KEY = 'datacore_language';
const LEGACY_LANGUAGE_STORAGE_KEY = 'datacore-language';

export const getSavedLanguage = (): 'en' | 'th' => {
  if (typeof localStorage !== 'undefined') {
    const primary = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (primary === 'th' || primary === 'en') {
      return primary;
    }
    const legacy = localStorage.getItem(LEGACY_LANGUAGE_STORAGE_KEY);
    if (legacy === 'th' || legacy === 'en') {
      try {
        localStorage.setItem(LANGUAGE_STORAGE_KEY, legacy);
        localStorage.removeItem(LEGACY_LANGUAGE_STORAGE_KEY);
      } catch {
        // Ignore storage write errors
      }
      return legacy;
    }
  }
  return 'en';
};

const getTestThBundle = (): Record<string, unknown> | undefined => {
  if (import.meta.env.MODE === 'test') {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const req = typeof require === 'function' ? require : undefined;
      if (req) {
        return req('./locales/th.json') as Record<string, unknown>;
      }
    } catch {
      // Fallback to async load if require is unavailable
    }
  }
  return undefined;
};

const testTh = getTestThBundle();

export const resources: Record<string, { translation: Record<string, unknown> }> = {
  en: { translation: en },
  ...(testTh ? { th: { translation: testTh } } : {}),
};

const savedLng = getSavedLanguage();

if (!i18n.isInitialized) {
  i18n
    .use(initReactI18next)
    .init({
      resources,
      lng: testTh || savedLng === 'en' ? savedLng : 'en',
      fallbackLng: 'en',
      interpolation: {
        escapeValue: false,
      },
    });
}

if (!testTh && savedLng === 'th') {
  void import('./locales/th.json').then((mod) => {
    const bundle = mod.default ?? mod;
    resources.th = { translation: bundle };
    i18n.addResourceBundle('th', 'translation', bundle, true, true);
    void i18n.changeLanguage('th');
  });
}

export const changeLanguage = async (lng: 'en' | 'th'): Promise<void> => {
  if (!i18n.hasResourceBundle(lng, 'translation')) {
    const mod =
      lng === 'th'
        ? await import('./locales/th.json')
        : await import('./locales/en.json');
    const bundle = mod.default ?? mod;
    resources[lng] = { translation: bundle };
    i18n.addResourceBundle(lng, 'translation', bundle, true, true);
  }
  await i18n.changeLanguage(lng);
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, lng);
    localStorage.removeItem(LEGACY_LANGUAGE_STORAGE_KEY);
  }
};

export const getCurrentLanguage = (): 'en' | 'th' => {
  const current = i18n.language;
  if (current?.startsWith('th')) return 'th';
  return 'en';
};

export default i18n;
