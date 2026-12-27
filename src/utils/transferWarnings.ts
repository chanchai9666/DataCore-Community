import type { TFunction } from 'i18next';
import type { TransferWarning, TransferWarningCategory } from '../types/dataTransfer';

export interface NormalizedTransferWarning {
  id: string;
  category: TransferWarningCategory;
  code: string;
  tableName: string;
  objectName?: string;
  referencedTable?: string;
  title: string;
  summary: string;
  hint?: string;
  rawError: string;
}

function toCategory(raw: string): TransferWarningCategory {
  if (raw === 'foreign_key' || raw === 'index') return raw;
  return 'other';
}

function classifyFallbackCode(category: TransferWarningCategory, rawError: string): string {
  const lower = rawError.toLowerCase();
  if (category === 'foreign_key') {
    if (
      lower.includes('errno: 150') ||
      lower.includes('1005') ||
      lower.includes('3780') ||
      lower.includes('incompatible') ||
      lower.includes('incorrectly formed')
    ) {
      return 'fk_type_mismatch';
    }
    if (
      lower.includes('1824') ||
      lower.includes('1215') ||
      lower.includes('does not exist') ||
      lower.includes('no such table') ||
      lower.includes('not found') ||
      lower.includes('failed to open the referenced table')
    ) {
      return 'fk_missing_ref';
    }
    if (lower.includes('1452') || lower.includes('violates foreign key')) {
      return 'fk_data_mismatch';
    }
    return 'fk_skipped';
  }
  if (category === 'index') {
    if (lower.includes('1071') || lower.includes('too long') || lower.includes('key length')) {
      return 'index_key_too_long';
    }
    if (lower.includes('1170') || lower.includes('blob') || lower.includes('without a key length')) {
      return 'index_blob_no_length';
    }
    if (lower.includes('1061') || lower.includes('already exists') || lower.includes('duplicate key')) {
      return 'index_duplicate';
    }
    return 'index_skipped';
  }
  return 'other';
}

export function parseLegacyWarningString(
  raw: string,
  fallbackTableName = ''
): TransferWarning {
  // Format 1: "Foreign key 'fk_name' on 'table' skipped (ensure referenced table 'ref' exists): <err>"
  const fkMatch = raw.match(
    /^Foreign key '([^']*)' on '([^']+)' skipped(?: \(ensure referenced table '([^']*)' exists\))?(?::\s*(.*))?$/i
  );
  if (fkMatch) {
    const [, fkName, tbl, refTbl, restErr] = fkMatch;
    const rawErr = (restErr || raw).trim();
    return {
      category: 'foreign_key',
      code: classifyFallbackCode('foreign_key', rawErr),
      tableName: tbl || fallbackTableName,
      objectName: fkName || undefined,
      referencedTable: refTbl || undefined,
      rawError: raw,
    };
  }

  // Format 2: "Index creation skipped on 'table': <err>"
  const idxMatch = raw.match(/^Index creation skipped on '([^']+)':\s*(.*)$/i);
  if (idxMatch) {
    const [, tbl, restErr] = idxMatch;
    const rawErr = (restErr || raw).trim();
    return {
      category: 'index',
      code: classifyFallbackCode('index', rawErr),
      tableName: tbl || fallbackTableName,
      rawError: raw,
    };
  }

  return {
    category: 'other',
    code: 'other',
    tableName: fallbackTableName,
    rawError: raw,
  };
}

export function formatTransferWarning(
  warning: TransferWarning,
  t: TFunction,
  index = 0
): NormalizedTransferWarning {
  const category = toCategory(warning.category);
  const tbl = warning.tableName || '-';
  const obj = warning.objectName;
  const refTbl = warning.referencedTable;

  let title = tbl;
  if (category === 'foreign_key') {
    if (obj && refTbl) {
      title = `${tbl} · ${obj} → ${refTbl}`;
    } else if (obj) {
      title = `${tbl} · ${obj}`;
    } else if (refTbl) {
      title = `${tbl} → ${refTbl}`;
    }
  } else if (category === 'index' && obj) {
    title = `${tbl} · ${obj}`;
  }

  let summary = warning.rawError;
  let hint: string | undefined;

  switch (warning.code) {
    case 'fk_type_mismatch':
      summary = t('transfer.warnFkTypeMismatch', {
        defaultValue: 'Skipped Foreign Key "{{name}}" because column type or key index does not match "{{ref}}".',
        name: obj || 'FK',
        ref: refTbl || '-',
      });
      hint = t('transfer.warnHintFkTypeMismatch', {
        defaultValue: 'Check that the referenced column in "{{ref}}" is a Primary/Unique Key with a matching data type.',
        ref: refTbl || '-',
      });
      break;
    case 'fk_missing_ref':
      summary = t('transfer.warnFkMissingRef', {
        defaultValue: 'Skipped Foreign Key "{{name}}" because referenced table "{{ref}}" was not found on target.',
        name: obj || 'FK',
        ref: refTbl || '-',
      });
      hint = t('transfer.warnHintFkMissingRef', {
        defaultValue: 'Copy or create table "{{ref}}" on the target database, then add this Foreign Key.',
        ref: refTbl || '-',
      });
      break;
    case 'fk_data_mismatch':
      summary = t('transfer.warnFkDataMismatch', {
        defaultValue: 'Skipped Foreign Key "{{name}}" because existing rows violate the reference to "{{ref}}".',
        name: obj || 'FK',
        ref: refTbl || '-',
      });
      hint = t('transfer.warnHintFkDataMismatch', {
        defaultValue: 'Ensure all foreign key values in "{{table}}" exist in "{{ref}}" before enabling this constraint.',
        table: tbl,
        ref: refTbl || '-',
      });
      break;
    case 'fk_skipped':
      summary = t('transfer.warnFkSkipped', {
        defaultValue: 'Skipped Foreign Key "{{name}}" referencing "{{ref}}".',
        name: obj || 'FK',
        ref: refTbl || '-',
      });
      break;
    case 'index_key_too_long':
      summary = t('transfer.warnIndexTooLong', {
        defaultValue: 'Skipped index{{name}} because the indexed column(s) exceed the target key length limit.',
        name: obj ? ` "${obj}"` : '',
      });
      hint = t('transfer.warnHintIndexTooLong', {
        defaultValue: 'Create a prefix index manually on the target table if needed.',
      });
      break;
    case 'index_blob_no_length':
      summary = t('transfer.warnIndexBlobNoLength', {
        defaultValue: 'Skipped index{{name}} because TEXT/BLOB columns require a prefix length in target.',
        name: obj ? ` "${obj}"` : '',
      });
      break;
    case 'index_duplicate':
      summary = t('transfer.warnIndexDuplicate', {
        defaultValue: 'Index{{name}} already exists on target table.',
        name: obj ? ` "${obj}"` : '',
      });
      break;
    case 'index_skipped':
      summary = t('transfer.warnIndexSkipped', {
        defaultValue: 'Skipped index creation{{name}} on "{{table}}".',
        name: obj ? ` "${obj}"` : '',
        table: tbl,
      });
      break;
    default:
      summary = warning.rawError;
      break;
  }

  return {
    id: `${tbl}-${warning.code}-${obj || index}-${index}`,
    category,
    code: warning.code,
    tableName: tbl,
    objectName: obj,
    referencedTable: refTbl,
    title,
    summary,
    hint,
    rawError: warning.rawError,
  };
}

export function normalizeWarningsList(
  structured: TransferWarning[] | undefined,
  legacyStrings: string[] | undefined,
  t: TFunction,
  fallbackTableName = ''
): NormalizedTransferWarning[] {
  const source: TransferWarning[] =
    structured && structured.length > 0
      ? structured
      : (legacyStrings || []).map((s) => parseLegacyWarningString(s, fallbackTableName));

  return source.map((w, idx) => formatTransferWarning(w, t, idx));
}

export function formatWarningsForClipboard(warnings: NormalizedTransferWarning[]): string {
  return warnings
    .map((w) => {
      const lines = [`[${w.tableName}] ${w.summary}`];
      if (w.hint) lines.push(`  Hint: ${w.hint}`);
      if (w.rawError && w.rawError !== w.summary) lines.push(`  Raw: ${w.rawError}`);
      return lines.join('\n');
    })
    .join('\n\n');
}
