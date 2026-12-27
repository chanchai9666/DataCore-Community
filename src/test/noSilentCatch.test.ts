import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Exact baseline of audited cleanup-only silent catches in prod `src/`.
 * Any change (increase or decrease) requires updating this ratchet table,
 * or adding `// intentional-silent-catch: <reason>` on the line / previous line.
 */
const ALLOWED_SILENT_CATCH_COUNTS: Record<string, number> = {
  'src/api/db.ts': 2,
  'src/components/editor/SqlEditor.tsx': 1,
  'src/components/layout/TabContextMenu.tsx': 1,
  'src/components/structure/TruncateTableModal.tsx': 1,
  'src/components/transfer/useTransferJob.ts': 1,
  'src/hooks/useAppGlobalEvents.ts': 1,
  'src/hooks/useIdleAutoDisconnect.ts': 3,
  'src/utils/sqliteDropHelper.ts': 1,
};

const SILENT_CATCH_RE =
  /\.catch\(\s*(?:\(\s*\)\s*=>\s*(?:\{\s*\}|null|undefined)|function\s*\(\s*\)\s*\{\s*\})\s*\)|\bcatch\s*\{\s*\}/;
const INTENTIONAL_REASON_RE = /\/\/\s*intentional-silent-catch:\s*\S.{4,}/;

/**
 * Exact baseline of `let _ =` in prod sections (before `#[cfg(test)]`) of
 * security-critical and data-transfer Rust modules.
 */
const RUST_LET_UNDERSCORE_BASELINES: Record<string, number> = {
  'src-tauri/src/services/connection_store.rs': 0,
  'src-tauri/src/services/keychain.rs': 0,
  'src-tauri/src/services/data_transfer/import.rs': 15,
};

function collectProdTsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectProdTsFiles(full, out);
    } else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !entry.name.includes('.test.') &&
      !entry.name.includes('.spec.')
    ) {
      out.push(full);
    }
  }
  return out;
}

describe('No unreviewed silent catches in prod src/ or Rust security/data paths', () => {
  const rootDir = path.resolve(__dirname, '../..');

  it('enforces exact silent-catch ratchet counts in prod src/', () => {
    const srcDir = path.join(rootDir, 'src');
    const files = collectProdTsFiles(srcDir);
    const seen = new Set<string>();
    const violations: string[] = [];

    for (const filePath of files) {
      const rel = path.relative(rootDir, filePath).replace(/\\/g, '/');
      seen.add(rel);
      const lines = fs.readFileSync(filePath, 'utf8').split('\n');
      let unannotatedCount = 0;

      lines.forEach((line, idx) => {
        if (!SILENT_CATCH_RE.test(line)) return;
        const prevLine = idx > 0 ? lines[idx - 1] : '';
        if (INTENTIONAL_REASON_RE.test(line) || INTENTIONAL_REASON_RE.test(prevLine)) {
          return;
        }
        unannotatedCount++;
      });

      const expected = ALLOWED_SILENT_CATCH_COUNTS[rel] ?? 0;
      if (unannotatedCount !== expected) {
        violations.push(`${rel}: found ${unannotatedCount}, expected ${expected}`);
      }
    }

    for (const rel of Object.keys(ALLOWED_SILENT_CATCH_COUNTS)) {
      if (!seen.has(rel)) {
        violations.push(`${rel}: missing allowlisted file`);
      }
    }

    expect(
      violations,
      `Silent-catch ratchet mismatch:\n${violations.join('\n')}`
    ).toEqual([]);
  });

  it('enforces exact let _ = baseline in Rust security and data-transfer paths', () => {
    const violations: string[] = [];

    for (const [rel, expected] of Object.entries(RUST_LET_UNDERSCORE_BASELINES)) {
      const fullPath = path.join(rootDir, rel);
      const lines = fs.readFileSync(fullPath, 'utf8').split('\n');
      let count = 0;

      for (const line of lines) {
        if (line.trimStart().startsWith('#[cfg(test)]')) break;
        if (/^\s*let\s+_\s*=/.test(line)) {
          count++;
        }
      }

      if (count !== expected) {
        violations.push(`${rel}: found ${count}, expected ${expected}`);
      }
    }

    expect(
      violations,
      `Rust let _ = baseline mismatch:\n${violations.join('\n')}`
    ).toEqual([]);
  });
});
