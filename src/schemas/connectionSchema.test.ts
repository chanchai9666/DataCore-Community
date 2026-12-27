import { describe, it, expect } from 'vitest';
import { validateConnectionForm } from './connectionSchema';

describe('connectionSchema validation', () => {
  describe('SQLite validation', () => {
    it('fails when connection name is empty for save', () => {
      const res = validateConnectionForm({
        name: '',
        driver: 'sqlite',
        database: ':memory:',
      });
      expect(res.success).toBe(false);
      expect(res.errors.name).toMatch(/connection name is required/i);
    });

    it('fails when database path is empty', () => {
      const res = validateConnectionForm({
        name: 'My SQLite',
        driver: 'sqlite',
        database: '   ',
      });
      expect(res.success).toBe(false);
      expect(res.errors.database).toMatch(/database path is required/i);
    });

    it('passes for valid SQLite config', () => {
      const res = validateConnectionForm({
        name: 'My SQLite',
        driver: 'sqlite',
        database: ':memory:',
      });
      expect(res.success).toBe(true);
      expect(res.errors).toEqual({});
    });

    it('allows empty name when isTesting is true', () => {
      const res = validateConnectionForm(
        {
          name: '',
          driver: 'sqlite',
          database: ':memory:',
        },
        true
      );
      expect(res.success).toBe(true);
      expect(res.errors).toEqual({});
    });
  });

  describe('PostgreSQL / MySQL validation', () => {
    it('fails when host, database, or user is empty', () => {
      const res = validateConnectionForm({
        name: 'Prod DB',
        driver: 'postgres',
        host: '',
        port: 5432,
        database: '',
        user: '',
      });
      expect(res.success).toBe(false);
      expect(res.errors.host).toMatch(/host is required/i);
      expect(res.errors.database).toMatch(/database name is required/i);
      expect(res.errors.user).toMatch(/user is required/i);
    });

    it('fails when port is invalid (negative, zero, or non-numeric)', () => {
      const invalidPorts = ['-1', '0', 'abc', '', -5, 3.14];
      for (const p of invalidPorts) {
        const res = validateConnectionForm({
          name: 'Prod DB',
          driver: 'postgres',
          host: '127.0.0.1',
          port: p,
          database: 'mydb',
          user: 'postgres',
        });
        expect(res.success).toBe(false);
        expect(res.errors.port).toMatch(/port must be a valid positive integer/i);
      }
    });

    it('passes for valid postgres config', () => {
      const res = validateConnectionForm({
        name: 'Prod DB',
        driver: 'postgres',
        host: '127.0.0.1',
        port: 5432,
        database: 'mydb',
        user: 'postgres',
      });
      expect(res.success).toBe(true);
      expect(res.errors).toEqual({});
    });

    it('passes for valid mysql config with string port', () => {
      const res = validateConnectionForm({
        name: 'Prod MySQL',
        driver: 'mysql',
        host: '127.0.0.1',
        port: '3306',
        database: 'shop',
        user: 'root',
      });
      expect(res.success).toBe(true);
      expect(res.errors).toEqual({});
    });

    it('allows empty or omitted database for MySQL, MariaDB, and MSSQL (save and test)', () => {
      for (const driver of ['mysql', 'mariadb', 'mssql'] as const) {
        const defaultPort = driver === 'mssql' ? 1433 : 3306;
        const defaultUser = driver === 'mssql' ? 'sa' : 'root';

        const emptyDbSave = validateConnectionForm({
          name: `Server ${driver}`,
          driver,
          host: '127.0.0.1',
          port: defaultPort,
          database: '',
          user: defaultUser,
        });
        expect(emptyDbSave.success).toBe(true);
        expect(emptyDbSave.errors).toEqual({});

        const whitespaceDbSave = validateConnectionForm({
          name: `Server ${driver} ws`,
          driver,
          host: '127.0.0.1',
          port: defaultPort,
          database: '   ',
          user: defaultUser,
        });
        expect(whitespaceDbSave.success).toBe(true);
        expect(whitespaceDbSave.errors).toEqual({});

        const omittedDbTest = validateConnectionForm(
          {
            driver,
            host: '127.0.0.1',
            port: defaultPort,
            user: defaultUser,
          },
          true
        );
        expect(omittedDbTest.success).toBe(true);
        expect(omittedDbTest.errors).toEqual({});
      }
    });

    it('still requires host, port, and user for MariaDB', () => {
      const res = validateConnectionForm({
        name: 'Bad MariaDB',
        driver: 'mariadb',
        host: '',
        port: '',
        database: '',
        user: '',
      });
      expect(res.success).toBe(false);
      expect(res.errors.host).toMatch(/host is required/i);
      expect(res.errors.port).toMatch(/port must be a valid positive integer/i);
      expect(res.errors.user).toMatch(/user is required/i);
      expect(res.errors.database).toBeUndefined();
    });

    it('fails when port exceeds 65535', () => {
      const res = validateConnectionForm({
        name: 'Too High Port',
        driver: 'postgres',
        host: '127.0.0.1',
        port: 70000,
        database: 'mydb',
        user: 'postgres',
      });
      expect(res.success).toBe(false);
      expect(res.errors.port).toMatch(/65535/);
    });

    it('fails when timeoutSeconds is negative', () => {
      const res = validateConnectionForm({
        name: 'Negative Timeout',
        driver: 'postgres',
        host: '127.0.0.1',
        port: 5432,
        database: 'mydb',
        user: 'postgres',
        timeoutSeconds: -1,
      });
      expect(res.success).toBe(false);
      expect(res.errors.timeoutSeconds).toMatch(/0 or greater/i);
    });
  });
});
