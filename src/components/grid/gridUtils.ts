import { GridCell, GridCellKind, GridColumn } from '@glideapps/glide-data-grid';
import { CellValue, ColumnMeta, TableSortState, normalizeSortState } from '../../types/db';

const SUPERSCRIPT_DIGITS = ['⁰', '¹', '²', '³', '⁴', '⁵', '⁶', '⁷', '⁸', '⁹'];
const toSuperscript = (n: number): string =>
  String(n)
    .split('')
    .map((d) => SUPERSCRIPT_DIGITS[Number(d)] ?? d)
    .join('');

export function computeInitialColumnWidth(colName: string, sampleValues: unknown[]): number {
  let maxLen = colName.length;
  const limit = Math.min(sampleValues.length, 50);
  for (let i = 0; i < limit; i++) {
    const val = sampleValues[i];
    if (val === null || val === undefined || val === 'Null') continue;
    const { displayString } = extractCellValue(val as CellValue);
    if (displayString.length > maxLen) {
      maxLen = displayString.length;
    }
  }
  const estimated = Math.round(maxLen * 8 + 36);
  return Math.max(90, Math.min(300, estimated));
}

export function createGridColumns(
  columns: ColumnMeta[],
  columnWidths?: Record<string, number>,
  sortState?: TableSortState,
  sampleRows?: CellValue[][]
): GridColumn[] {
  const sortRules = normalizeSortState(sortState);
  return columns.map((col, colIdx) => {
    const defaultWidth =
      columnWidths?.[col.name] !== undefined
        ? columnWidths[col.name]
        : computeInitialColumnWidth(
            col.name,
            sampleRows ? sampleRows.slice(0, 50).map((row) => row[colIdx]) : []
          );
    const width = columnWidths?.[col.name] ?? defaultWidth;

    let title = col.name;
    const sortIdx = sortRules.findIndex((r) => r.column === col.name);
    if (sortIdx !== -1) {
      const rule = sortRules[sortIdx];
      title += rule.direction === 'ASC' ? ' ▲' : ' ▼';
      if (sortRules.length > 1) {
        title += toSuperscript(sortIdx + 1);
      }
    }

    return {
      id: col.name,
      title,
      width,
      hasMenu: false,
    };
  });
}

export interface ExtractedCellValue {
  type: 'null' | 'text' | 'number' | 'boolean' | 'json' | 'bytes';
  rawValue: unknown;
  displayString: string;
}

export function extractCellValue(val: CellValue): ExtractedCellValue {
  if (val === null || val === undefined || val === 'Null') {
    return {
      type: 'null',
      rawValue: null,
      displayString: 'NULL',
    };
  }

  if (typeof val === 'number') {
    return {
      type: 'number',
      rawValue: val,
      displayString: String(val),
    };
  }

  if (typeof val === 'boolean') {
    return {
      type: 'boolean',
      rawValue: val,
      displayString: String(val),
    };
  }

  if (typeof val === 'string') {
    return {
      type: 'text',
      rawValue: val,
      displayString: val,
    };
  }

  if (typeof val === 'object') {
    const record = val as Record<string, unknown>;

    if (typeof record.Text === 'string') {
      return {
        type: 'text',
        rawValue: record.Text,
        displayString: record.Text,
      };
    }

    if (typeof record.Integer === 'number' || typeof record.Integer === 'string') {
      return {
        type: 'number',
        rawValue: record.Integer,
        displayString: String(record.Integer),
      };
    }

    if (typeof record.Float === 'number') {
      return {
        type: 'number',
        rawValue: record.Float,
        displayString: String(record.Float),
      };
    }

    if (typeof record.Boolean === 'boolean') {
      return {
        type: 'boolean',
        rawValue: record.Boolean,
        displayString: String(record.Boolean),
      };
    }

    if ('Json' in record) {
      return {
        type: 'json',
        rawValue: record.Json,
        displayString:
          typeof record.Json === 'string'
            ? record.Json
            : JSON.stringify(record.Json),
      };
    }

    if (typeof record.Bytes === 'string') {
      return {
        type: 'bytes',
        rawValue: record.Bytes,
        displayString: `[Binary: ${record.Bytes.length} bytes]`,
      };
    }

    return {
      type: 'json',
      rawValue: val,
      displayString: JSON.stringify(val),
    };
  }

  return {
    type: 'text',
    rawValue: val,
    displayString: String(val),
  };
}

export function createCellContentFromExtracted(
  extracted: ExtractedCellValue,
  _column?: ColumnMeta
): GridCell {
  if (extracted.type === 'null') {
    return {
      kind: GridCellKind.Text,
      data: '',
      displayData: 'NULL',
      allowOverlay: false,
      readonly: true,
      themeOverride: {
        textDark: '#888888',
        textMedium: '#888888',
        textLight: '#888888',
        bgCell: 'rgba(128, 128, 128, 0.08)',
      },
    };
  }

  const finalDisplay = extracted.displayString;

  if (extracted.type === 'number') {
    const rawStr = extracted.displayString;
    const isUnsafeBigInt =
      typeof extracted.rawValue === 'string' ||
      (/^-?\d+$/.test(rawStr) && !Number.isSafeInteger(Number(rawStr)));
    if (isUnsafeBigInt) {
      return {
        kind: GridCellKind.Text,
        data: rawStr,
        displayData: rawStr,
        contentAlign: 'right',
        allowOverlay: false,
        readonly: true,
      };
    }
    const num = Number(extracted.rawValue);
    return {
      kind: GridCellKind.Number,
      data: isNaN(num) ? 0 : num,
      displayData: extracted.displayString,
      contentAlign: 'right',
      allowOverlay: false,
      readonly: true,
    };
  }

  if (extracted.type === 'boolean') {
    const isTrue = extracted.rawValue === true;
    return {
      kind: GridCellKind.Text,
      data: finalDisplay,
      displayData: finalDisplay,
      allowOverlay: false,
      readonly: true,
      themeOverride: {
        textDark: isTrue ? '#10b981' : '#ef4444',
        textMedium: isTrue ? '#10b981' : '#ef4444',
      },
    };
  }

  const MAX_GRID_DISPLAY_CHARS = 512;
  const previewSource =
    finalDisplay.length > MAX_GRID_DISPLAY_CHARS
      ? `${finalDisplay.slice(0, MAX_GRID_DISPLAY_CHARS)}…`
      : finalDisplay;
  const displayData = previewSource.replace(/[\r\n\t]+/g, ' ');

  return {
    kind: GridCellKind.Text,
    data: displayData,
    displayData,
    allowOverlay: false,
    readonly: true,
  };
}

export function createCellContent(
  val: CellValue,
  column?: ColumnMeta
): GridCell {
  const extracted = extractCellValue(val);
  return createCellContentFromExtracted(extracted, column);
}
