import type { QueryHistoryItem } from '../../../types/queryHistory';
import { extractReferencedTables } from './analyzer';

const MAX_HISTORY_SCAN = 50;
const MAX_SCORE_BOOST = 8;

/**
 * Computes recency-weighted table usage scores (1..8) from recent successful query history.
 */
export function buildTableUsageScores(
  history: readonly QueryHistoryItem[] | undefined,
  connectionId?: string
): Map<string, number> {
  const rawScores = new Map<string, number>();
  if (!history || history.length === 0) return rawScores;

  const relevant = history
    .filter((item) => item.status === 'success' && (!connectionId || item.connectionId === connectionId))
    .slice(0, MAX_HISTORY_SCAN);

  if (relevant.length === 0) return rawScores;

  relevant.forEach((item, idx) => {
    const recencyWeight = Math.max(1, relevant.length - idx);
    for (const ref of extractReferencedTables(item.sql)) {
      const key = ref.table.toLowerCase();
      if (!key) continue;
      rawScores.set(key, (rawScores.get(key) || 0) + recencyWeight);
    }
  });

  let maxRaw = 0;
  for (const val of rawScores.values()) {
    if (val > maxRaw) maxRaw = val;
  }
  if (maxRaw === 0) return rawScores;

  const normalized = new Map<string, number>();
  for (const [table, score] of rawScores.entries()) {
    normalized.set(table, Math.max(1, Math.round((score / maxRaw) * MAX_SCORE_BOOST)));
  }
  return normalized;
}
