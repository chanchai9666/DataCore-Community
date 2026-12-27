import type { TFunction } from 'i18next';
import { open } from '@tauri-apps/plugin-dialog';
import { readTextFile } from '../../api/dataTransferApi';
import { useCellFileLimitStore } from '../../stores/cellFileLimitStore';

export interface DateTimeInfo {
  isDateTime: true;
  date: Date;
  localFormatted: string;
  utcFormatted: string;
  relativeFormatted: string;
}

export interface ImageInfo {
  isImage: true;
  src: string;
}

export function formatRelativeTime(date: Date): string {
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffSec = Math.round(diffMs / 1000);
  const diffMin = Math.round(diffSec / 60);
  const diffHour = Math.round(diffMin / 60);
  const diffDay = Math.round(diffHour / 24);

  if (Math.abs(diffSec) < 60) {
    return 'just now';
  }
  if (Math.abs(diffMin) < 60) {
    return diffMin > 0 ? `${diffMin} minute${diffMin === 1 ? '' : 's'} ago` : `in ${Math.abs(diffMin)} minutes`;
  }
  if (Math.abs(diffHour) < 24) {
    return diffHour > 0 ? `${diffHour} hour${diffHour === 1 ? '' : 's'} ago` : `in ${Math.abs(diffHour)} hours`;
  }
  return diffDay > 0 ? `${diffDay} day${diffDay === 1 ? '' : 's'} ago` : `in ${Math.abs(diffDay)} days`;
}

export function detectDateTime(val: unknown): DateTimeInfo | null {
  if (val === null || val === undefined) return null;

  let d: Date | null = null;

  if (typeof val === 'number') {
    // Check for unix seconds (10 digits ~ 1e9 to 2e9)
    if (val >= 1000000000 && val <= 2500000000) {
      d = new Date(val * 1000);
    }
    // Check for unix milliseconds (13 digits ~ 1e12 to 2.5e12)
    else if (val >= 1000000000000 && val <= 2500000000000) {
      d = new Date(val);
    }
  } else if (typeof val === 'string') {
    const s = val.trim();
    // Match ISO 8601 or common SQL datetime strings
    // e.g. 2026-11-16T09:00:00Z, 2026-11-16 09:00:00, 2026-11-16T09:00:00.123+07:00
    const isIsoOrSqlDate =
      /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(s);

    if (isIsoOrSqlDate) {
      const parsed = Date.parse(s.replace(' ', 'T'));
      if (!isNaN(parsed)) {
        d = new Date(parsed);
      }
    }
  }

  if (!d || isNaN(d.getTime())) {
    return null;
  }

  return {
    isDateTime: true,
    date: d,
    localFormatted: d.toLocaleString(),
    utcFormatted: d.toISOString(),
    relativeFormatted: formatRelativeTime(d),
  };
}

export interface BinaryInfo {
  mime: string;
  extension: string;
  byteLength: number;
  isImage: boolean;
  hexPreview: string;
}

export function formatHexPreview(bytes: Uint8Array, maxBytes = 256): string {
  const slice = bytes.subarray(0, maxBytes);
  const lines: string[] = [];
  for (let i = 0; i < slice.length; i += 16) {
    const offset = i.toString(16).padStart(4, '0');
    const chunk = slice.subarray(i, i + 16);
    const hex = Array.from(chunk)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join(' ')
      .padEnd(16 * 3 - 1, ' ');
    const ascii = Array.from(chunk)
      .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.'))
      .join('');
    lines.push(`${offset}  ${hex}  |${ascii}|`);
  }
  if (bytes.length > maxBytes) {
    lines.push(`... (${bytes.length - maxBytes} more bytes)`);
  }
  return lines.join('\n');
}

export function detectBinaryInfo(base64Str: string): BinaryInfo | null {
  if (typeof base64Str !== 'string') return null;
  const trimmed = base64Str.trim();
  if (!trimmed) return null;

  let binary: string;
  try {
    binary = atob(trimmed);
  } catch {
    return null;
  }

  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }

  let mime = 'application/octet-stream';
  let extension = 'bin';
  let isImage = false;

  if (len >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    mime = 'image/png';
    extension = 'png';
    isImage = true;
  } else if (len >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    mime = 'image/jpeg';
    extension = 'jpg';
    isImage = true;
  } else if (len >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    mime = 'image/gif';
    extension = 'gif';
    isImage = true;
  } else if (
    len >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    mime = 'image/webp';
    extension = 'webp';
    isImage = true;
  } else if (len >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    mime = 'image/bmp';
    extension = 'bmp';
    isImage = true;
  } else if (len >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
    mime = 'application/pdf';
    extension = 'pdf';
  } else if (len >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    mime = 'application/zip';
    extension = 'zip';
  }

  return {
    mime,
    extension,
    byteLength: len,
    isImage,
    hexPreview: formatHexPreview(bytes),
  };
}

export function detectImage(
  val: unknown,
  valueType?: string,
  allowRemote = false
): ImageInfo | null {
  if (typeof val !== 'string' || val.length > 512 * 1024) return null;
  const s = val.trim();

  // Check base64 data URI
  if (/^data:image\/(?:png|jpeg|jpg|gif|svg\+xml|webp|bmp);base64,/i.test(s)) {
    return { isImage: true, src: s };
  }

  // Check image url (opt-in only to prevent unsolicited remote requests / IP leakage)
  if (allowRemote && /^https?:\/\/.*\.(?:png|jpeg|jpg|gif|svg|webp|bmp)(?:\?.*)?$/i.test(s)) {
    return { isImage: true, src: s };
  }

  // Check raw Base64 from CellValue::Bytes
  if (valueType === 'bytes') {
    const info = detectBinaryInfo(s);
    if (info?.isImage) {
      return { isImage: true, src: `data:${info.mime};base64,${s}` };
    }
  }

  return null;
}

/**
 * Decodes a Base64-encoded string into a UTF-8 string (preserving multi-byte characters).
 */
export function decodeBase64ToUtf8(base64: string): string {
  const binary = atob(base64.trim());
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

/**
 * Opens a native file dialog for text/JSON/XML files and returns the decoded UTF-8 content.
 */
export async function pickAndReadTextFile(
  maxBytes?: number
): Promise<{ filePath: string; text: string } | null> {
  const selected = await open({
    multiple: false,
    directory: false,
    filters: [{ name: 'JSON / Text / XML', extensions: ['json', 'txt', 'xml'] }],
  });
  const filePath = Array.isArray(selected) ? selected[0] : selected;
  if (!filePath) return null;
  const HARD_TEXT_READ_LIMIT_BYTES = 25 * 1024 * 1024;
  const limitBytes = Math.min(
    maxBytes ?? useCellFileLimitStore.getState().maxCellFileSizeMb * 1024 * 1024,
    HARD_TEXT_READ_LIMIT_BYTES
  );
  const text = await readTextFile(filePath, limitBytes);
  return { filePath, text };
}

export const TRUNCATED_CELL_SUFFIX_RE = /… \[truncated \d+ bytes\]$/;

/**
 * Checks whether a cell value was truncated by the backend page_byte_budget guard.
 */
export function isTruncatedCellValue(rawVal: unknown): boolean {
  return typeof rawVal === 'string' && TRUNCATED_CELL_SUFFIX_RE.test(rawVal);
}

/**
 * Formats backend file-size-limit errors from raw byte counts into human-readable MB.
 */
export function formatFileSizeLimitError(
  err: unknown,
  t?: TFunction
): string {
  const msg = err instanceof Error ? err.message : String(err);
  const match = msg.match(/\((\d+)\s+bytes\)\s+exceeds maximum allowed size\s+\((\d+)\s+bytes\)/i);
  if (match) {
    const actualMb = (Number(match[1]) / (1024 * 1024)).toFixed(1);
    const limitMb = Math.round(Number(match[2]) / (1024 * 1024));
    if (t) {
      return t('grid.fileExceedsLimit', {
        actualMb,
        limitMb,
        defaultValue: `File is too large (${actualMb} MB). Maximum allowed is ${limitMb} MB.`,
      });
    }
    return `File is too large (${actualMb} MB). Maximum allowed is ${limitMb} MB.`;
  }
  return msg;
}
