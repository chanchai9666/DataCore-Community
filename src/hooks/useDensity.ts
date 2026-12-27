import { useEffect, useState } from 'react';
import { normalizeDensity, type AppDensity } from '../types/theme';

function readDocumentDensity(): AppDensity {
  if (typeof document === 'undefined') return 'compact';
  return normalizeDensity(document.documentElement.getAttribute('data-density')) ?? 'compact';
}

/** Subscribes to `data-density` on `<html>` so JS-measured widgets react to Compact/Comfortable switches. */
export function useDensity(): AppDensity {
  const [density, setDensity] = useState<AppDensity>(readDocumentDensity);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    setDensity(readDocumentDensity());
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => {
      setDensity(readDocumentDensity());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-density'],
    });
    return () => observer.disconnect();
  }, []);

  return density;
}
