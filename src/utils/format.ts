export interface FormatBytesOptions {
  /** Fallback string when `bytes` is null, undefined, NaN, or Infinity. Defaults to `'-'`. */
  nullFallback?: string;
  /** Decimal places used for MB, GB, and TB. Defaults to `1`. */
  largeUnitDecimals?: number;
}

/**
 * Formats a byte count into a human-readable unit string (B, KB, MB, GB, TB).
 */
export function formatBytes(
  bytes: number | null | undefined,
  options: FormatBytesOptions = {}
): string {
  const { nullFallback = '-', largeUnitDecimals = 1 } = options;
  if (bytes == null || !Number.isFinite(bytes)) return nullFallback;
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.max(0, Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1));
  const decimals = i === 0 ? 0 : i === 1 ? 1 : largeUnitDecimals;
  return `${(bytes / Math.pow(1024, i)).toFixed(decimals)} ${units[i]}`;
}

/**
 * Formats a duration in seconds as `MM:SS` or `HH:MM:SS` (e.g., for lockout timers).
 */
export function formatDurationClock(totalSecs: number): string {
  const clamped = Math.max(0, Math.floor(totalSecs));
  const hours = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Formats a duration in milliseconds as compact units (`500ms`, `5.0s`, `2m 5s`, `1h 2m 5s`).
 */
export function formatDurationCompact(ms: number): string {
  const safeMs = Math.max(0, Math.round(ms));
  if (safeMs < 1000) return `${safeMs}ms`;
  const totalSeconds = safeMs / 1000;
  if (totalSeconds < 60) return `${totalSeconds.toFixed(1)}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.floor(totalSeconds % 60);
  if (minutes < 60) return `${minutes}m ${seconds}s`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return `${hours}h ${remMinutes}m ${seconds}s`;
}

/**
 * Formats a duration in milliseconds as `Xh XXm XXs` or `MM:SS`.
 */
export function formatDurationElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
