import { z } from 'zod';

const MAX_IDENTIFIER_LENGTH = 63;

function hasControlChars(val: string): boolean {
  for (let i = 0; i < val.length; i++) {
    if (val.charCodeAt(i) < 32) return true;
  }
  return false;
}

export const createDatabaseSchema = z.object({
  databaseName: z
    .string()
    .trim()
    .min(1, 'Database name is required')
    .max(MAX_IDENTIFIER_LENGTH, `Database name must be at most ${MAX_IDENTIFIER_LENGTH} characters`)
    .refine((val) => !hasControlChars(val), {
      message: 'Database name contains invalid control characters',
    }),
  ifNotExists: z.boolean().optional(),
  charset: z.string().optional(),
  collation: z.string().optional(),
  encoding: z.string().optional(),
});

export const createSchemaFormSchema = z.object({
  schemaName: z
    .string()
    .trim()
    .min(1, 'Schema name is required')
    .max(MAX_IDENTIFIER_LENGTH, `Schema name must be at most ${MAX_IDENTIFIER_LENGTH} characters`)
    .refine((val) => !hasControlChars(val), {
      message: 'Schema name contains invalid control characters',
    }),
  ifNotExists: z.boolean().optional(),
  authorization: z.string().optional(),
});
