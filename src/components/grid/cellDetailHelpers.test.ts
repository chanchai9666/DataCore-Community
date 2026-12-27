import { describe, it, expect, vi } from 'vitest';
import { detectDateTime, detectImage, decodeBase64ToUtf8, pickAndReadTextFile, formatFileSizeLimitError, isTruncatedCellValue } from './cellDetailHelpers';
import * as tauriDialog from '@tauri-apps/plugin-dialog';
import * as dataTransferApi from '../../api/dataTransferApi';

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(),
  save: vi.fn(),
}));

vi.mock('../../api/dataTransferApi', () => ({
  readFileAsBase64: vi.fn(),
  readTextFile: vi.fn(),
  saveBase64BinaryFile: vi.fn(),
  saveTextFile: vi.fn(),
}));

describe('detectDateTime', () => {
  it('detects ISO 8601 strings and formats local, utc, and relative times', () => {
    const iso = '2026-11-16T09:00:00.000Z';
    const result = detectDateTime(iso);
    expect(result).not.toBeNull();
    expect(result?.isDateTime).toBe(true);
    expect(result?.utcFormatted).toBe('2026-11-16T09:00:00.000Z');
    expect(result?.localFormatted).toContain('2026');
    expect(typeof result?.relativeFormatted).toBe('string');
  });

  it('detects 10-digit unix timestamps in seconds', () => {
    const unixSeconds = 1731747600; // 2024-11-16T09:00:00Z
    const result = detectDateTime(unixSeconds);
    expect(result).not.toBeNull();
    expect(result?.isDateTime).toBe(true);
    expect(result?.utcFormatted).toContain('2024');
  });

  it('detects 13-digit unix timestamps in milliseconds', () => {
    const unixMs = 1731747600000;
    const result = detectDateTime(unixMs);
    expect(result).not.toBeNull();
    expect(result?.isDateTime).toBe(true);
    expect(result?.utcFormatted).toContain('2024');
  });

  it('returns null for non-datetime strings or numbers', () => {
    expect(detectDateTime('Hello world')).toBeNull();
    expect(detectDateTime(42)).toBeNull();
    expect(detectDateTime(null)).toBeNull();
    expect(detectDateTime(true)).toBeNull();
  });
});

describe('detectImage', () => {
  it('detects base64 data image URIs', () => {
    const dataUri = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const result = detectImage(dataUri);
    expect(result).not.toBeNull();
    expect(result?.isImage).toBe(true);
    expect(result?.src).toBe(dataUri);
  });

  it('blocks remote http(s) image URLs by default and allows them when opt-in', () => {
    const url = 'https://example.com/images/avatar.png';
    expect(detectImage(url)).toBeNull();
    expect(detectImage(url, undefined, false)).toBeNull();

    const result = detectImage(url, undefined, true);
    expect(result).not.toBeNull();
    expect(result?.isImage).toBe(true);
    expect(result?.src).toBe(url);
  });

  it('returns null for non-image strings', () => {
    expect(detectImage('https://example.com/index.html')).toBeNull();
    expect(detectImage('just some text')).toBeNull();
    expect(detectImage(12345)).toBeNull();
  });

  it('decodeBase64ToUtf8 decodes ASCII and multi-byte UTF-8 JSON', () => {
    const json = '{"msg":"สวัสดี JSON"}';
    const bytes = new TextEncoder().encode(json);
    let bin = '';
    bytes.forEach((b) => { bin += String.fromCharCode(b); });
    const b64 = btoa(bin);
    expect(decodeBase64ToUtf8(b64)).toBe(json);
  });

  it('pickAndReadTextFile returns null when dialog is cancelled and decoded text when selected', async () => {
    vi.mocked(tauriDialog.open).mockResolvedValueOnce(null);
    expect(await pickAndReadTextFile()).toBeNull();

    vi.mocked(tauriDialog.open).mockResolvedValueOnce('/tmp/large_data.json');
    vi.mocked(dataTransferApi.readTextFile).mockResolvedValueOnce('{"ok":true}');
    expect(await pickAndReadTextFile()).toEqual({
      filePath: '/tmp/large_data.json',
      text: '{"ok":true}',
    });
    expect(dataTransferApi.readTextFile).toHaveBeenCalledWith(
      '/tmp/large_data.json',
      25 * 1024 * 1024
    );

    // Even if caller passes 100 MB, text reads are clamped at 25 MB
    vi.mocked(tauriDialog.open).mockResolvedValueOnce('/tmp/huge.txt');
    vi.mocked(dataTransferApi.readTextFile).mockResolvedValueOnce('ok');
    await pickAndReadTextFile(100 * 1024 * 1024);
    expect(dataTransferApi.readTextFile).toHaveBeenCalledWith(
      '/tmp/huge.txt',
      25 * 1024 * 1024
    );
  });

  it('formatFileSizeLimitError formats byte-limit errors into readable MB', () => {
    const rawErr = new Error(
      "File '/tmp/big.json' (41943040 bytes) exceeds maximum allowed size (26214400 bytes)"
    );
    expect(formatFileSizeLimitError(rawErr)).toBe(
      'File is too large (40.0 MB). Maximum allowed is 25 MB.'
    );
    expect(formatFileSizeLimitError(new Error('Other error'))).toBe('Other error');
  });

  it('isTruncatedCellValue detects backend truncated cell suffix', () => {
    expect(isTruncatedCellValue('hello… [truncated 1024 bytes]')).toBe(true);
    expect(isTruncatedCellValue('hello world')).toBe(false);
    expect(isTruncatedCellValue(null)).toBe(false);
  });
});
