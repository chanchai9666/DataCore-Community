import type { TableMetadata } from '../../types/dataTransfer';

export type SortField = 'name' | 'approxRowCount' | 'totalSizeBytes' | 'engine';
export type SortOrder = 'asc' | 'desc';
export type TableListViewMode = 'table' | 'grid';
export type TableHealthStatus = 'needs_analyze' | 'needs_vacuum' | 'index_heavy' | 'healthy';

export const VIEW_MODE_STORAGE_KEY = 'datacore-table-list-view-mode';

export { formatBytes } from '../../utils/format';

export function formatApproxRows(count: number | null | undefined): string {
  if (count == null || !Number.isFinite(count) || count < 0) return '-';
  if (count >= 1_000_000) {
    return `~${(count / 1_000_000).toFixed(1)}M`;
  }
  if (count >= 1_000) {
    return `~${(count / 1_000).toFixed(1)}K`;
  }
  return `~${count}`;
}

export function loadInitialViewMode(): TableListViewMode {
  try {
    const saved = localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    if (saved === 'table' || saved === 'grid') {
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  return 'table';
}

const INNODB_MIN_EMPTY_PAGE_BYTES = 16384;
const MIN_INDEX_HEAVY_BYTES = 64 * 1024;
const MIN_VACUUM_DEAD_ROWS = 10_000;
const MIN_VACUUM_FREE_BYTES = 1024 * 1024;
const MIN_INNODB_VACUUM_FREE_BYTES = 8 * 1024 * 1024;

export function getTableHealthStatus(
  table: TableMetadata,
  driver?: string
): TableHealthStatus {
  const d = (driver || '').toLowerCase();
  const isMysqlLike = d.includes('mysql') || d.includes('mariadb');
  const isSqlite = d.includes('sqlite');
  const isPostgres = d.includes('postgres');
  const approxRows = table.approxRowCount ?? 0;

  if (isMysqlLike) {
    if (approxRows === 0 && (table.dataSizeBytes || 0) > INNODB_MIN_EMPTY_PAGE_BYTES) {
      return 'needs_analyze';
    }
  } else if (isPostgres) {
    const dataBytes = table.dataSizeBytes || 0;
    if (approxRows < 0 && dataBytes > 0) {
      return 'needs_analyze';
    }
    if (approxRows === 0 && dataBytes > 8192) {
      return 'needs_analyze';
    }
  } else if (!isSqlite) {
    if (approxRows === 0 && (table.totalSizeBytes || 0) > 0) {
      return 'needs_analyze';
    }
  }

  const deadRows = table.deadRows || 0;
  if (isPostgres && deadRows >= MIN_VACUUM_DEAD_ROWS) {
    const liveRows = approxRows > 0 ? approxRows : 0;
    if (deadRows / Math.max(1, liveRows + deadRows) >= 0.2) {
      return 'needs_vacuum';
    }
  }

  const freeBytes = table.freeSizeBytes || 0;
  if (isMysqlLike) {
    // InnoDB pre-allocates 4 MB chunks (often 4-7 MB DATA_FREE even right after OPTIMIZE TABLE)
    const isInnoDb = !table.engine || table.engine.toLowerCase() === 'innodb';
    const minFreeBytes = isInnoDb ? MIN_INNODB_VACUUM_FREE_BYTES : MIN_VACUUM_FREE_BYTES;
    if (freeBytes >= minFreeBytes) {
      const denom = (table.dataSizeBytes || 0) + (table.indexSizeBytes || 0) + freeBytes;
      if (denom > 0 && freeBytes / denom >= 0.25) {
        return 'needs_vacuum';
      }
    }
  } else if (isSqlite && freeBytes >= MIN_VACUUM_FREE_BYTES && (table.dataSizeBytes || 0) > 0) {
    if (freeBytes / table.dataSizeBytes >= 0.25) {
      return 'needs_vacuum';
    }
  }

  if (
    (table.dataSizeBytes || 0) > 0 &&
    (table.indexSizeBytes || 0) > (table.dataSizeBytes || 0) &&
    (table.indexSizeBytes || 0) >= MIN_INDEX_HEAVY_BYTES
  ) {
    return 'index_heavy';
  }
  return 'healthy';
}

export interface TableStorageSummary {
  totalStorageBytes: number;
  totalDataBytes: number;
  totalIndexBytes: number;
  largestTable: TableMetadata | null;
  alertCount: number;
}
