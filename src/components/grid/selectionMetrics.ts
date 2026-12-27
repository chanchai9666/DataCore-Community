import type { GridSelection } from '@glideapps/glide-data-grid';
import type { CellValue, QueryResult } from '../../types/db';

export const TELEMETRY_SYNC_CELL_THRESHOLD = 50_000;
export const TELEMETRY_CHUNK_SIZE = 50_000;

export interface SelectionTelemetry {
  cellCount: number;
  numericCount: number;
  sum: number | null;
  avg: number | null;
  isCalculating?: boolean;
}

/**
 * Zero-allocation numeric parser matching computeSelectionTelemetry semantics:
 * booleans, nulls, binary, JSON objects, and empty/non-numeric strings return null.
 */
function extractNumericFromCell(val: CellValue | undefined): number | null {
  if (val === null || val === undefined || val === 'Null' || typeof val === 'boolean') {
    return null;
  }
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return null;
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : null;
  }
  if (typeof val === 'object') {
    const record = val as Record<string, unknown>;
    if (typeof record.Integer === 'number') {
      return Number.isFinite(record.Integer) ? record.Integer : null;
    }
    if (typeof record.Integer === 'string') {
      const trimmed = record.Integer.trim();
      if (!trimmed) return null;
      const num = Number(trimmed);
      return Number.isFinite(num) ? num : null;
    }
    if (typeof record.Float === 'number') {
      return Number.isFinite(record.Float) ? record.Float : null;
    }
    if (typeof record.Text === 'string') {
      const trimmed = record.Text.trim();
      if (!trimmed) return null;
      const num = Number(trimmed);
      return Number.isFinite(num) ? num : null;
    }
  }
  return null;
}

type SelectionPlan =
  | { kind: 'empty' }
  | {
      kind: 'ranges';
      ranges: ReadonlyArray<{ x: number; y: number; width: number; height: number }>;
      needsDedupe: boolean;
      estimatedCount: number;
    }
  | { kind: 'cols'; cols: number[]; rowCount: number; estimatedCount: number }
  | { kind: 'rows'; rows: number[]; colCount: number; estimatedCount: number };

function buildSelectionPlan(data: QueryResult | null, selection: GridSelection): SelectionPlan {
  if (!data?.rows?.length || !data?.columns?.length) {
    return { kind: 'empty' };
  }
  const rowCount = data.rows.length;
  const colCount = data.columns.length;

  if (selection.current?.range) {
    const rawRanges = [
      selection.current.range,
      ...(selection.current.rangeStack ?? []),
    ];
    const ranges: Array<{ x: number; y: number; width: number; height: number }> = [];
    let estimatedCount = 0;
    for (const range of rawRanges) {
      const xStart = Math.max(0, range.x);
      const yStart = Math.max(0, range.y);
      const xEnd = Math.min(colCount, range.x + range.width);
      const yEnd = Math.min(rowCount, range.y + range.height);
      const width = xEnd - xStart;
      const height = yEnd - yStart;
      if (width > 0 && height > 0) {
        ranges.push({ x: xStart, y: yStart, width, height });
        estimatedCount += width * height;
      }
    }
    if (ranges.length === 0) return { kind: 'empty' };
    return {
      kind: 'ranges',
      ranges,
      needsDedupe: ranges.length > 1,
      estimatedCount,
    };
  }

  const selCols = selection.columns.toArray().filter((c) => c >= 0 && c < colCount);
  if (selCols.length > 0) {
    return {
      kind: 'cols',
      cols: selCols,
      rowCount,
      estimatedCount: selCols.length * rowCount,
    };
  }

  const selRows = selection.rows.toArray().filter((r) => r >= 0 && r < rowCount);
  if (selRows.length > 0) {
    return {
      kind: 'rows',
      rows: selRows,
      colCount,
      estimatedCount: selRows.length * colCount,
    };
  }

  return { kind: 'empty' };
}

/**
 * Estimates selected cell count in O(ranges) time to decide between sync and chunked execution.
 */
export function estimateSelectedCellCount(
  data: QueryResult | null,
  selection: GridSelection
): number {
  const plan = buildSelectionPlan(data, selection);
  return plan.kind === 'empty' ? 0 : plan.estimatedCount;
}

export interface ChunkedSelectionTelemetryRunner {
  /** Processes up to chunkSize cells; returns true when finished. */
  step: () => boolean;
  getResult: () => SelectionTelemetry | null;
}

/**
 * Creates a resumable chunked telemetry calculator that yields exact SUM/AVG across
 * arbitrarily large selections without blocking UI frames.
 */
export function createChunkedSelectionTelemetry(
  data: QueryResult | null,
  selection: GridSelection,
  maskedColumnIndices?: ReadonlySet<number>,
  chunkSize: number = TELEMETRY_CHUNK_SIZE
): ChunkedSelectionTelemetryRunner {
  const plan = buildSelectionPlan(data, selection);
  if (plan.kind === 'empty' || !data) {
    return {
      step: () => true,
      getResult: () => null,
    };
  }

  const rows = data.rows;
  const colCount = data.columns.length;
  const masked = maskedColumnIndices;

  let cellCount = 0;
  let numericCount = 0;
  let sum = 0;
  let done = false;

  // Iteration cursors
  let rangeIdx = 0;
  let rowCursor = plan.kind === 'ranges' ? plan.ranges[0].y : 0;
  let colCursor = plan.kind === 'ranges' ? plan.ranges[0].x : 0;
  let idxA = 0; // row index for 'cols', or col index for 'rows'
  let idxB = 0; // col list idx for 'cols', or row list idx for 'rows'
  const seenCoords =
    plan.kind === 'ranges' && plan.needsDedupe ? new Set<number>() : null;

  const accumulateCell = (r: number, c: number) => {
    cellCount += 1;
    if (masked?.has(c)) return;
    const num = extractNumericFromCell(rows[r]?.[c]);
    if (num !== null) {
      sum += num;
      numericCount += 1;
    }
  };

  const step = (): boolean => {
    if (done) return true;
    let processed = 0;

    if (plan.kind === 'ranges') {
      while (rangeIdx < plan.ranges.length) {
        const range = plan.ranges[rangeIdx];
        const yEnd = range.y + range.height;
        const xEnd = range.x + range.width;
        while (rowCursor < yEnd) {
          while (colCursor < xEnd) {
            if (seenCoords) {
              const key = rowCursor * colCount + colCursor;
              if (!seenCoords.has(key)) {
                seenCoords.add(key);
                accumulateCell(rowCursor, colCursor);
              }
            } else {
              accumulateCell(rowCursor, colCursor);
            }
            colCursor += 1;
            processed += 1;
            if (processed >= chunkSize) return false;
          }
          rowCursor += 1;
          colCursor = range.x;
        }
        rangeIdx += 1;
        if (rangeIdx < plan.ranges.length) {
          rowCursor = plan.ranges[rangeIdx].y;
          colCursor = plan.ranges[rangeIdx].x;
        }
      }
      done = true;
      return true;
    }

    if (plan.kind === 'cols') {
      const { cols, rowCount } = plan;
      while (idxA < rowCount) {
        while (idxB < cols.length) {
          accumulateCell(idxA, cols[idxB]);
          idxB += 1;
          processed += 1;
          if (processed >= chunkSize) return false;
        }
        idxA += 1;
        idxB = 0;
      }
      done = true;
      return true;
    }

    // plan.kind === 'rows'
    const { rows: selRows, colCount: totalCols } = plan;
    while (idxB < selRows.length) {
      const r = selRows[idxB];
      while (idxA < totalCols) {
        accumulateCell(r, idxA);
        idxA += 1;
        processed += 1;
        if (processed >= chunkSize) return false;
      }
      idxB += 1;
      idxA = 0;
    }
    done = true;
    return true;
  };

  const getResult = (): SelectionTelemetry | null => {
    if (!done) {
      if (plan.estimatedCount <= 1) return null;
      return {
        cellCount: plan.estimatedCount,
        numericCount,
        sum: numericCount > 0 ? sum : null,
        avg: numericCount > 0 ? sum / numericCount : null,
        isCalculating: true,
      };
    }
    if (cellCount <= 1) return null;
    return {
      cellCount,
      numericCount,
      sum: numericCount > 0 ? sum : null,
      avg: numericCount > 0 ? sum / numericCount : null,
      isCalculating: false,
    };
  };

  return { step, getResult };
}

/**
 * Computes exact selection telemetry (cellCount, numericCount, SUM, AVG) in a single
 * zero-allocation pass over the selected grid region.
 */
export function computeGridSelectionTelemetry(
  data: QueryResult | null,
  selection: GridSelection,
  maskedColumnIndices?: ReadonlySet<number>
): SelectionTelemetry | null {
  const runner = createChunkedSelectionTelemetry(
    data,
    selection,
    maskedColumnIndices,
    Number.MAX_SAFE_INTEGER
  );
  runner.step();
  return runner.getResult();
}
