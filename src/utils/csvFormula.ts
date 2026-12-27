const DANGEROUS_LEADING_RE = /^[=+\-@\t\r]/;
const DANGEROUS_TRIMMED_RE = /^[=+\-@]/;

/**
 * Neutralizes spreadsheet formula injection (OWASP CSV Injection) on exported CSV cells.
 *
 * Matches the Rust backend rule (`neutralize_csv_formula` in `data_transfer.rs`):
 * prefixes a leading single quote (`'`) whenever the string starts with `=`, `+`, `-`, `@`,
 * `\t`, or `\r`, or when its first non-whitespace character is `=`, `+`, `-`, or `@`.
 */
export function neutralizeCsvFormula(value: string): string {
  if (value.length === 0) {
    return '';
  }
  if (DANGEROUS_LEADING_RE.test(value) || DANGEROUS_TRIMMED_RE.test(value.trimStart())) {
    return `'${value}`;
  }
  return value;
}

/**
 * Escapes a cell value for CSV export with OWASP formula neutralization.
 * Finite numbers bypass formula prefixing (so `-42` stays numeric).
 */
export function escapeCsvCell(value: unknown, quoteAll = true): string {
  if (value === undefined || value === null) {
    return quoteAll ? '""' : '';
  }
  const safe =
    typeof value === 'number' && Number.isFinite(value)
      ? String(value)
      : neutralizeCsvFormula(String(value));
  if (quoteAll) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  if (safe.includes(',') || safe.includes('"') || safe.includes('\n') || safe.includes('\r')) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}
