import type { TFunction } from 'i18next';
import type { ServerDialect, ServerProfile } from '../types/db';

const DIALECT_LABELS: Record<ServerDialect, string> = {
  mysql: 'MySQL',
  mariadb: 'MariaDB',
  tidb: 'TiDB',
  postgres: 'PG',
  mssql: 'MSSQL',
  sqlite: 'SQLite',
  duckdb: 'DuckDB',
  unknown: 'Unknown',
};

function formatMssqlProductLabel(major: number, minor: number): string {
  if (major === 10 && minor >= 50) return 'MSSQL 2008 R2';
  if (major === 10) return 'MSSQL 2008';
  if (major === 11) return 'MSSQL 2012';
  if (major === 12) return 'MSSQL 2014';
  if (major === 13) return 'MSSQL 2016';
  if (major === 14) return 'MSSQL 2017';
  if (major === 15) return 'MSSQL 2019';
  if (major >= 16) return 'MSSQL 2022+';
  return `MSSQL ${major}.${minor}`;
}

export function formatServerVersionBadge(profile: ServerProfile, t: TFunction): string {
  const { version } = profile;
  if (version.probeFailed) {
    return t('compat.unknownVersion', 'Unknown version');
  }

  let versionLabel: string;
  if (version.dialect === 'mssql') {
    versionLabel = formatMssqlProductLabel(version.major, version.minor);
  } else {
    const engine = DIALECT_LABELS[version.dialect] || 'DB';
    const verStr =
      version.dialect === 'postgres' && version.major >= 10
        ? `${version.major}.${version.minor}`
        : `${version.major}.${version.minor}.${version.patch}`;
    versionLabel = `${engine} ${verStr}`;
  }

  if (version.isLegacy) {
    return `${versionLabel} · ${t('compat.legacyTag', 'Legacy')}`;
  }
  return versionLabel;
}

export function getDegradationNotes(profile: ServerProfile, t: TFunction): string[] {
  const notes: string[] = [];
  const { version, capabilities, presetApplied, effectiveCharset } = profile;

  if (version.probeFailed) {
    notes.push(
      t(
        'compat.noteProbeFailed',
        'Version detection failed; running in safe legacy fallback mode. You can set a Compatibility Mode preset in Connection Settings.'
      )
    );
  }
  if (!capabilities.hasInformationSchema) {
    notes.push(
      t(
        'compat.noteShowFallback',
        'Using SHOW metadata fallback (information_schema unavailable).'
      )
    );
  }
  if (!capabilities.hasRoutinesAndTriggers) {
    notes.push(
      t(
        'compat.noteNoRoutines',
        'Routines and triggers are hidden (not supported by this server version).'
      )
    );
  }
  if (version.dialect === 'mssql' && !capabilities.hasOffsetFetch) {
    notes.push(
      t(
        'compat.noteMssqlRowNumber',
        'Using ROW_NUMBER() CTE pagination (SQL Server < 2012).'
      )
    );
  }
  if (version.dialect === 'mssql' && !capabilities.hasMssqlSequences) {
    notes.push(
      t(
        'compat.noteMssqlNoSequences',
        'Sequences are hidden (SQL Server < 2012).'
      )
    );
  }
  if (!capabilities.hasExplainJson && (version.dialect === 'mysql' || version.dialect === 'mariadb')) {
    notes.push(
      t(
        'compat.noteNoExplainJson',
        'EXPLAIN FORMAT=JSON disabled; using standard tabular EXPLAIN.'
      )
    );
  }
  if (effectiveCharset) {
    notes.push(t('compat.noteCharset', { charset: effectiveCharset, defaultValue: `Charset: ${effectiveCharset}` }));
  }
  if (presetApplied) {
    notes.push(t('compat.notePreset', { preset: presetApplied, defaultValue: `Preset: ${presetApplied}` }));
  }

  return notes;
}
