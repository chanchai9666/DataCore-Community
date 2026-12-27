import { useEffect } from 'react';

/**
 * Syncs `prefers-color-scheme: dark` media query changes into App state.
 */
export function useAppThemeSync(setSystemPrefersDark: (prefersDark: boolean) => void) {
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = (e: MediaQueryListEvent) => {
      setSystemPrefersDark(e.matches);
    };
    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, [setSystemPrefersDark]);
}
