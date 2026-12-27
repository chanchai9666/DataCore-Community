import { describe, it, expect } from 'vitest';
import type { TFunction } from 'i18next';
import {
  parseLegacyWarningString,
  formatTransferWarning,
  normalizeWarningsList,
  formatWarningsForClipboard,
} from './transferWarnings';

const mockT = ((_key: string, opts?: { defaultValue?: string; [k: string]: unknown } | string) => {
  if (typeof opts === 'string') return opts;
  let msg = opts?.defaultValue || _key;
  if (opts) {
    for (const [k, v] of Object.entries(opts)) {
      if (k !== 'defaultValue') {
        msg = msg.split(`{{${k}}}`).join(String(v));
      }
    }
  }
  return msg;
}) as unknown as TFunction;

describe('transferWarnings', () => {
  it('parses legacy foreign key and index warning strings accurately', () => {
    const fk = parseLegacyWarningString(
      "Foreign key 'app_configurations_branch_id_fkey' on 'app_configurations' skipped (ensure referenced table 'branches' exists): Database error: 1005 (HY000) errno: 150"
    );
    expect(fk.category).toBe('foreign_key');
    expect(fk.code).toBe('fk_type_mismatch');
    expect(fk.tableName).toBe('app_configurations');
    expect(fk.objectName).toBe('app_configurations_branch_id_fkey');
    expect(fk.referencedTable).toBe('branches');

    const idx = parseLegacyWarningString(
      "Index creation skipped on 'logs': 1071 (42000): Specified key was too long"
    );
    expect(idx.category).toBe('index');
    expect(idx.code).toBe('index_key_too_long');
    expect(idx.tableName).toBe('logs');
  });

  it('prefers structuredWarnings over legacy strings and formats clipboard output', () => {
    const normalized = normalizeWarningsList(
      [
        {
          category: 'foreign_key',
          code: 'fk_missing_ref',
          tableName: 'orders',
          objectName: 'fk_orders_user',
          referencedTable: 'users',
          rawError: '1824: Failed to open the referenced table users',
        },
      ],
      ['ignored legacy string'],
      mockT
    );

    expect(normalized).toHaveLength(1);
    expect(normalized[0].title).toBe('orders · fk_orders_user → users');
    expect(normalized[0].summary).toContain('fk_orders_user');
    expect(normalized[0].hint).toContain('users');

    const clip = formatWarningsForClipboard(normalized);
    expect(clip).toContain('[orders]');
    expect(clip).toContain('Hint:');
    expect(clip).toContain('Raw: 1824: Failed to open the referenced table users');
  });

  it('formats unknown warning codes safely', () => {
    const res = formatTransferWarning(
      {
        category: 'other',
        code: 'custom_code',
        tableName: 'items',
        rawError: 'Custom warning detail',
      },
      mockT
    );
    expect(res.category).toBe('other');
    expect(res.summary).toBe('Custom warning detail');
  });
});
