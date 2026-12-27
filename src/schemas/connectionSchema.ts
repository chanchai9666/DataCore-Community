import { z } from 'zod';

export const baseConnectionSchema = z.object({
  name: z.string().trim().min(1, 'Connection name is required'),
  driver: z.enum(['sqlite', 'postgres', 'mysql', 'mariadb', 'duckdb', 'mssql']),
  folder: z.string().optional(),
  rememberPassword: z.boolean().optional(),
  password: z.string().optional(),
  sslMode: z.string().optional(),
  readOnly: z.boolean().optional(),
  read_only: z.boolean().optional(),
  timeoutSeconds: z
    .union([z.number(), z.string()])
    .optional()
    .refine((val) => {
      if (val === '' || val === undefined || val === null) return true;
      const num = Number(val);
      return !isNaN(num) && num >= 0;
    }, 'Timeout must be 0 or greater'),
});

export const sqliteConnectionSchema = baseConnectionSchema.extend({
  driver: z.literal('sqlite'),
  database: z.string().trim().min(1, 'Database path is required'),
  host: z.string().optional(),
  port: z.union([z.number(), z.string()]).optional(),
  user: z.string().optional(),
});

export const duckdbConnectionSchema = baseConnectionSchema.extend({
  driver: z.literal('duckdb'),
  database: z.string().trim().min(1, 'Database file path or :memory: is required'),
  host: z.string().optional(),
  port: z.union([z.number(), z.string()]).optional(),
  user: z.string().optional(),
});

const portFieldSchema = z
  .union([z.number(), z.string()])
  .refine((val) => {
    if (val === '' || val === undefined || val === null) return false;
    const num = Number(val);
    return !isNaN(num) && num > 0 && Number.isInteger(num);
  }, 'Port must be a valid positive integer')
  .refine((val) => {
    const num = Number(val);
    return num <= 65535;
  }, 'Port must be 65535 or less');

export const postgresConnectionSchema = baseConnectionSchema.extend({
  driver: z.literal('postgres'),
  host: z.string().trim().min(1, 'Host is required'),
  port: portFieldSchema,
  database: z.string().trim().min(1, 'Database name is required'),
  user: z.string().trim().min(1, 'User is required'),
});

export const optionalDatabaseNetworkConnectionSchema = baseConnectionSchema.extend({
  driver: z.enum(['mysql', 'mariadb', 'mssql']),
  host: z.string().trim().min(1, 'Host is required'),
  port: portFieldSchema,
  database: z.string().optional(),
  user: z.string().trim().min(1, 'User is required'),
});

export const connectionSchema = z
  .discriminatedUnion('driver', [
    sqliteConnectionSchema,
    duckdbConnectionSchema,
    postgresConnectionSchema,
    optionalDatabaseNetworkConnectionSchema,
  ]);

export const testSqliteConnectionSchema = sqliteConnectionSchema.extend({
  name: z.string().optional(),
});

export const testDuckdbConnectionSchema = duckdbConnectionSchema.extend({
  name: z.string().optional(),
});

export const testPostgresConnectionSchema = postgresConnectionSchema.extend({
  name: z.string().optional(),
});

export const testOptionalDatabaseNetworkConnectionSchema =
  optionalDatabaseNetworkConnectionSchema.extend({
    name: z.string().optional(),
  });

export const testConnectionSchema = z
  .discriminatedUnion('driver', [
    testSqliteConnectionSchema,
    testDuckdbConnectionSchema,
    testPostgresConnectionSchema,
    testOptionalDatabaseNetworkConnectionSchema,
  ]);

export function validateConnectionForm(
  data: unknown,
  isTesting: boolean = false
): {
  success: boolean;
  errors: Partial<Record<string, string>>;
} {
  const schema = isTesting ? testConnectionSchema : connectionSchema;
  const result = schema.safeParse(data);
  if (result.success) {
    return { success: true, errors: {} };
  }
  const errors: Partial<Record<string, string>> = {};
  for (const issue of result.error.issues) {
    const field = String(issue.path[0]);
    if (field && !errors[field]) {
      errors[field] = issue.message;
    }
  }
  return { success: false, errors };
}
