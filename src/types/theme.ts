export type AppTheme = 'light' | 'dark' | 'warm-paper' | 'midnight-cassette' | 'terracotta-zine';

export type ThemePreference = AppTheme | 'system';

export type AppDensity = 'compact' | 'comfortable';

export interface ThemeOption {
  id: ThemePreference;
  labelKey: string;
  fallbackLabel: string;
  descriptionKey: string;
  fallbackDescription: string;
  swatches: [string, string, string];
}

export const THEME_STORAGE_KEY = 'datacore-theme';
export const DENSITY_STORAGE_KEY = 'datacore-density';

export const THEME_OPTIONS: ThemeOption[] = [
  {
    id: 'system',
    labelKey: 'theme.systemAuto',
    fallbackLabel: 'System (Auto)',
    descriptionKey: 'theme.systemAutoDesc',
    fallbackDescription: 'Follows your macOS appearance automatically',
    swatches: ['#ececee', '#1e1e20', '#2d6cdf'],
  },
  {
    id: 'light',
    labelKey: 'theme.defaultLight',
    fallbackLabel: 'Default Light',
    descriptionKey: 'theme.defaultLightDesc',
    fallbackDescription: 'Clean macOS light appearance',
    swatches: ['#ececee', '#ffffff', '#2d6cdf'],
  },
  {
    id: 'dark',
    labelKey: 'theme.defaultDark',
    fallbackLabel: 'Default Dark',
    descriptionKey: 'theme.defaultDarkDesc',
    fallbackDescription: 'Charcoal dark appearance',
    swatches: ['#262628', '#1e1e20', '#4a8bf0'],
  },
  {
    id: 'warm-paper',
    labelKey: 'theme.warmPaper',
    fallbackLabel: 'Warm Paper',
    descriptionKey: 'theme.warmPaperDesc',
    fallbackDescription: 'Cream paper with crisp sketch borders',
    swatches: ['#ede6d8', '#faf6ef', '#c8e4b8'],
  },
  {
    id: 'midnight-cassette',
    labelKey: 'theme.midnightCassette',
    fallbackLabel: 'Midnight Cassette',
    descriptionKey: 'theme.midnightCassetteDesc',
    fallbackDescription: 'Retro plum & coral indie dark mode',
    swatches: ['#191424', '#211a30', '#ff6b8b'],
  },
  {
    id: 'terracotta-zine',
    labelKey: 'theme.terracottaZine',
    fallbackLabel: 'Terracotta Zine',
    descriptionKey: 'theme.terracottaZineDesc',
    fallbackDescription: 'Newsprint & burnt terracotta risograph',
    swatches: ['#f3ede2', '#fbf8f2', '#d95d39'],
  },
];

export function isDarkTheme(theme: ThemePreference): boolean {
  return theme === 'dark' || theme === 'midnight-cassette';
}

export function normalizeTheme(raw: string | null | undefined): AppTheme | null {
  if (
    raw === 'light' ||
    raw === 'dark' ||
    raw === 'warm-paper' ||
    raw === 'midnight-cassette' ||
    raw === 'terracotta-zine'
  ) {
    return raw;
  }
  return null;
}

export function normalizeThemePreference(raw: string | null | undefined): ThemePreference | null {
  if (raw === 'system') {
    return 'system';
  }
  return normalizeTheme(raw);
}

export function getSystemPrefersDark(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  );
}

export function resolveTheme(
  preference: ThemePreference,
  systemPrefersDark: boolean = getSystemPrefersDark()
): AppTheme {
  return preference === 'system' ? (systemPrefersDark ? 'dark' : 'light') : preference;
}

export function normalizeDensity(raw: string | null | undefined): AppDensity | null {
  if (raw === 'compact' || raw === 'comfortable') {
    return raw;
  }
  return null;
}
