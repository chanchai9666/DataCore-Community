/**
 * Reads and parses a JSON value from `localStorage`, returning `fallback` when
 * storage is unavailable, the key is missing, or JSON parsing fails.
 */
export function readJsonStorage<T>(key: string, fallback: T, context: string): T {
  if (typeof localStorage === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch (err) {
    console.warn(`[storage] failed to read ${context} (${key}):`, err);
    return fallback;
  }
}

/**
 * Serializes and writes a JSON value to `localStorage`, returning `false` when
 * storage is unavailable or writing fails (e.g. quota exceeded).
 */
export function writeJsonStorage(key: string, value: unknown, context: string): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (err) {
    console.warn(`[storage] failed to write ${context} (${key}):`, err);
    return false;
  }
}
