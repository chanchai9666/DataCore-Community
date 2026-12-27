import { describe, it, expect } from 'vitest';
import { createDatabaseSchema, createSchemaFormSchema } from './databaseSchema';

describe('databaseSchema', () => {
  describe('createDatabaseSchema', () => {
    it('accepts valid database names', () => {
      expect(createDatabaseSchema.safeParse({ databaseName: 'analytics_prod' }).success).toBe(true);
      expect(
        createDatabaseSchema.safeParse({
          databaseName: 'shop',
          ifNotExists: true,
          charset: 'utf8mb4',
          collation: 'utf8mb4_unicode_ci',
        }).success
      ).toBe(true);
    });

    it('rejects empty or whitespace-only database names', () => {
      expect(createDatabaseSchema.safeParse({ databaseName: '' }).success).toBe(false);
      expect(createDatabaseSchema.safeParse({ databaseName: '   ' }).success).toBe(false);
    });

    it('rejects overly long names or control characters', () => {
      expect(createDatabaseSchema.safeParse({ databaseName: 'a'.repeat(64) }).success).toBe(false);
      expect(createDatabaseSchema.safeParse({ databaseName: 'bad\u0000db' }).success).toBe(false);
    });
  });

  describe('createSchemaFormSchema', () => {
    it('accepts valid schema names', () => {
      expect(createSchemaFormSchema.safeParse({ schemaName: 'billing' }).success).toBe(true);
      expect(
        createSchemaFormSchema.safeParse({
          schemaName: 'reporting',
          ifNotExists: true,
          authorization: 'postgres',
        }).success
      ).toBe(true);
    });

    it('rejects empty or invalid schema names', () => {
      expect(createSchemaFormSchema.safeParse({ schemaName: '' }).success).toBe(false);
      expect(createSchemaFormSchema.safeParse({ schemaName: 'a'.repeat(64) }).success).toBe(false);
    });
  });
});
