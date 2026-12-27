import { describe, it, expect } from 'vitest';
import { redactSensitiveSql, REDACTED_PASSWORD_PLACEHOLDER } from './sqlSanitizer';

describe('redactSensitiveSql', () => {
  it('exports REDACTED_PASSWORD_PLACEHOLDER constant', () => {
    expect(REDACTED_PASSWORD_PLACEHOLDER).toBe('***REDACTED***');
  });

  it('returns empty string for null, undefined, or empty input', () => {
    expect(redactSensitiveSql('')).toBe('');
    // @ts-expect-error test invalid inputs
    expect(redactSensitiveSql(null)).toBe('');
    // @ts-expect-error test invalid inputs
    expect(redactSensitiveSql(undefined)).toBe('');
  });

  describe('IDENTIFIED BY redaction (MySQL / MariaDB / Oracle)', () => {
    it('redacts simple IDENTIFIED BY single-quoted passwords', () => {
      const sql = "CREATE USER 'alice'@'localhost' IDENTIFIED BY 'SuperSecret123!';";
      const expected = "CREATE USER 'alice'@'localhost' IDENTIFIED BY '***REDACTED***';";
      expect(redactSensitiveSql(sql)).toBe(expected);
    });

    it('redacts IDENTIFIED BY with double-quoted passwords', () => {
      const sql = 'CREATE USER "bob"@"%" IDENTIFIED BY "mypassword";';
      const expected = "CREATE USER \"bob\"@\"%\" IDENTIFIED BY '***REDACTED***';";
      expect(redactSensitiveSql(sql)).toBe(expected);
    });

    it('handles case-insensitivity in identified by', () => {
      const sql = "ALTER USER 'carol'@'localhost' identified by 'newpass456';";
      const expected = "ALTER USER 'carol'@'localhost' identified by '***REDACTED***';";
      expect(redactSensitiveSql(sql)).toBe(expected);
    });

    it('handles multi-line IDENTIFIED BY clauses', () => {
      const sql = `CREATE USER 'admin'@'localhost'
  IDENTIFIED BY
  'MultiLinePass!#';`;
      const expected = `CREATE USER 'admin'@'localhost'
  IDENTIFIED BY
  '***REDACTED***';`;
      expect(redactSensitiveSql(sql)).toBe(expected);
    });

    it('handles IDENTIFIED WITH auth_plugin BY password syntax', () => {
      const sql = "CREATE USER 'app'@'%' IDENTIFIED WITH mysql_native_password BY 'authpass';";
      const expected = "CREATE USER 'app'@'%' IDENTIFIED WITH mysql_native_password BY '***REDACTED***';";
      expect(redactSensitiveSql(sql)).toBe(expected);
    });

    it('handles IDENTIFIED BY PASSWORD hash syntax', () => {
      const sql = "GRANT ALL ON *.* TO 'user'@'%' IDENTIFIED BY PASSWORD '*HASH123456';";
      const expected = "GRANT ALL ON *.* TO 'user'@'%' IDENTIFIED BY PASSWORD '***REDACTED***';";
      expect(redactSensitiveSql(sql)).toBe(expected);
    });

    it('handles escaped quotes inside password', () => {
      const sql = "CREATE USER 'dev' IDENTIFIED BY 'p@ss\\'word''escaped';";
      const expected = "CREATE USER 'dev' IDENTIFIED BY '***REDACTED***';";
      expect(redactSensitiveSql(sql)).toBe(expected);
    });
  });

  describe('PASSWORD keyword redaction (Postgres / MySQL)', () => {
    it('redacts Postgres CREATE USER WITH PASSWORD', () => {
      const sql = "CREATE USER test_user WITH PASSWORD 'myPostgresSecret';";
      const expected = "CREATE USER test_user WITH PASSWORD '***REDACTED***';";
      expect(redactSensitiveSql(sql)).toBe(expected);
    });

    it('redacts Postgres ALTER ROLE WITH ENCRYPTED PASSWORD', () => {
      const sql = "ALTER ROLE reporting_role WITH ENCRYPTED PASSWORD 'topSecret99';";
      const expected = "ALTER ROLE reporting_role WITH ENCRYPTED PASSWORD '***REDACTED***';";
      expect(redactSensitiveSql(sql)).toBe(expected);
    });

    it('redacts Postgres CREATE ROLE PASSWORD without WITH', () => {
      const sql = "CREATE ROLE reader LOGIN PASSWORD 'reader_pass';";
      const expected = "CREATE ROLE reader LOGIN PASSWORD '***REDACTED***';";
      expect(redactSensitiveSql(sql)).toBe(expected);
    });

    it('redacts MySQL SET PASSWORD = ... syntax', () => {
      const sql = "SET PASSWORD = 'newrootpassword';";
      const expected = "SET PASSWORD = '***REDACTED***';";
      expect(redactSensitiveSql(sql)).toBe(expected);
    });

    it('redacts MySQL SET PASSWORD FOR user = ... syntax', () => {
      const sql = "SET PASSWORD FOR 'root'@'localhost' = 'rootpass123';";
      const expected = "SET PASSWORD FOR 'root'@'localhost' = '***REDACTED***';";
      expect(redactSensitiveSql(sql)).toBe(expected);
    });

    it('redacts PASSWORD() function notation', () => {
      const sql = "SELECT * FROM users WHERE pass_hash = PASSWORD('secret123');";
      const expected = "SELECT * FROM users WHERE pass_hash = PASSWORD('***REDACTED***');";
      expect(redactSensitiveSql(sql)).toBe(expected);
    });

    it('handles multi-line PASSWORD clauses', () => {
      const sql = `ALTER USER db_admin
  WITH PASSWORD
  'LineBreakedPass!';`;
      const expected = `ALTER USER db_admin
  WITH PASSWORD
  '***REDACTED***';`;
      expect(redactSensitiveSql(sql)).toBe(expected);
    });
  });

  describe('PRAGMA key / rekey redaction (SQLite / SQLCipher)', () => {
    it('redacts PRAGMA key = ...', () => {
      const sql = "PRAGMA key = 'my_sqlcipher_key';";
      const expected = "PRAGMA key = '***REDACTED***';";
      expect(redactSensitiveSql(sql)).toBe(expected);
    });

    it('redacts PRAGMA rekey = ...', () => {
      const sql = "PRAGMA rekey = 'new_sqlcipher_key';";
      const expected = "PRAGMA rekey = '***REDACTED***';";
      expect(redactSensitiveSql(sql)).toBe(expected);
    });

    it('redacts PRAGMA key without spacing around =', () => {
      const sql = "PRAGMA key='tight_key';";
      const expected = "PRAGMA key = '***REDACTED***';";
      expect(redactSensitiveSql(sql)).toBe(expected);
    });

    it('handles case-insensitivity for pragma key / rekey', () => {
      const sql = "pragma key = 'lowercase_pragma';";
      const expected = "pragma key = '***REDACTED***';";
      expect(redactSensitiveSql(sql)).toBe(expected);

      const sqlRekey = "pragma rekey = 'lowercase_rekey';";
      const expectedRekey = "pragma rekey = '***REDACTED***';";
      expect(redactSensitiveSql(sqlRekey)).toBe(expectedRekey);
    });

    it('redacts PRAGMA key with function parentheses notation', () => {
      const sql = "PRAGMA key('func_key');";
      const expected = "PRAGMA key('***REDACTED***');";
      expect(redactSensitiveSql(sql)).toBe(expected);

      const sqlRekey = "PRAGMA rekey('func_rekey');";
      const expectedRekey = "PRAGMA rekey('***REDACTED***');";
      expect(redactSensitiveSql(sqlRekey)).toBe(expectedRekey);
    });
  });

  describe('Multiple statements and unaffected queries', () => {
    it('redacts multiple statements with multiple passwords in a script', () => {
      const script = `CREATE USER 'user1'@'%' IDENTIFIED BY 'pass1';
CREATE USER 'user2'@'%' IDENTIFIED BY 'pass2';
PRAGMA key = 'key3';`;
      const result = redactSensitiveSql(script);
      expect(result).toContain("IDENTIFIED BY '***REDACTED***';");
      expect(result).not.toContain('pass1');
      expect(result).not.toContain('pass2');
      expect(result).not.toContain('key3');
      expect(result).toContain("PRAGMA key = '***REDACTED***';");
    });

    it('leaves safe standard queries completely untouched', () => {
      const queries = [
        'SELECT id, username, email FROM users WHERE status = 1;',
        "UPDATE accounts SET balance = balance + 100 WHERE account_no = 'ACC-001';",
        "INSERT INTO audit_events (action, details) VALUES ('LOGIN_ATTEMPT', 'User signed in');",
        'SELECT * FROM system_keys WHERE key_name = primary_key;',
      ];

      for (const q of queries) {
        expect(redactSensitiveSql(q)).toBe(q);
      }
    });

    it('is idempotent when re-run on already redacted queries', () => {
      const sql = "CREATE USER 'u'@'localhost' IDENTIFIED BY 'secret';";
      const redactedOnce = redactSensitiveSql(sql);
      expect(redactedOnce).toBe("CREATE USER 'u'@'localhost' IDENTIFIED BY '***REDACTED***';");
      const redactedTwice = redactSensitiveSql(redactedOnce);
      expect(redactedTwice).toBe(redactedOnce);
    });

    it('matches Rust audit_logger redaction for IDENTIFIED WITH AS, REPLACE, SET PASSWORD with spaces, OLD_PASSWORD, and trailing backslash (#293)', () => {
      expect(
        redactSensitiveSql("CREATE USER 'u'@'%' IDENTIFIED WITH caching_sha2_password AS '$A$005$secretHash';")
      ).toBe("CREATE USER 'u'@'%' IDENTIFIED WITH caching_sha2_password AS '***REDACTED***';");

      expect(
        redactSensitiveSql("ALTER USER 'u'@'localhost' IDENTIFIED BY 'newPass1' REPLACE 'oldPass1';")
      ).toBe("ALTER USER 'u'@'localhost' IDENTIFIED BY '***REDACTED***' REPLACE '***REDACTED***';");

      expect(
        redactSensitiveSql("SET PASSWORD FOR 'user with space'@'localhost' = 'newSecret' REPLACE 'oldSecret';")
      ).toBe("SET PASSWORD FOR 'user with space'@'localhost' = '***REDACTED***' REPLACE '***REDACTED***';");

      expect(
        redactSensitiveSql("ALTER LOGIN sa WITH PASSWORD = N'newMsPass' OLD_PASSWORD = N'oldMsPass';")
      ).toBe("ALTER LOGIN sa WITH PASSWORD = N'***REDACTED***' OLD_PASSWORD = N'***REDACTED***';");

      // Password ending in literal backslash before closing quote must not swallow subsequent tokens
      const trailingBackslash = "CREATE USER 'u' IDENTIFIED BY 'secret\\\\'; SELECT 'public_ok';";
      const redactedTrailing = redactSensitiveSql(trailingBackslash);
      expect(redactedTrailing).toBe("CREATE USER 'u' IDENTIFIED BY '***REDACTED***'; SELECT 'public_ok';");
      expect(redactedTrailing).not.toContain('secret');

      // PostgreSQL E'...' password literal
      expect(redactSensitiveSql("ALTER ROLE bob WITH PASSWORD E'my\\'pass';")).toBe(
        "ALTER ROLE bob WITH PASSWORD E'***REDACTED***';"
      );
    });

    it('redacts URI credentials (://user:pass@) while preserving host/port URLs without userinfo', () => {
      expect(
        redactSensitiveSql("ATTACH 'postgres://alice:s3cr3t@db.example.com:5432/prod' AS pg;")
      ).toBe("ATTACH 'postgres://alice:***REDACTED***@db.example.com:5432/prod' AS pg;");

      expect(
        redactSensitiveSql("COPY t FROM 's3://accessKey:p@ssw0rd@my-bucket/data.parquet';")
      ).toBe("COPY t FROM 's3://accessKey:***REDACTED***@my-bucket/data.parquet';");

      // Should not redact URLs with port + path/query containing @
      const safeUrl = "SELECT 'https://localhost:8080/callback?email=user@example.com';";
      expect(redactSensitiveSql(safeUrl)).toBe(safeUrl);

      // Idempotent
      const uriSql = "ATTACH 'mysql://admin:secret@127.0.0.1:3306/app';";
      expect(redactSensitiveSql(redactSensitiveSql(uriSql))).toBe(redactSensitiveSql(uriSql));
    });
  });

  describe('Phase E redaction parity (#15-FE)', () => {
    it('redacts PostgreSQL dollar-quoted passwords ($$...$$ and $tag$...$tag$)', () => {
      expect(redactSensitiveSql('ALTER ROLE alice WITH PASSWORD $$s3cr3t!Pass$$;')).toBe(
        "ALTER ROLE alice WITH PASSWORD '***REDACTED***';"
      );
      expect(redactSensitiveSql('CREATE USER bob WITH PASSWORD $pw$my$pass$pw$;')).toBe(
        "CREATE USER bob WITH PASSWORD '***REDACTED***';"
      );
      expect(redactSensitiveSql('ALTER ROLE bob WITH ENCRYPTED PASSWORD $tag_1$topSecret$tag_1$;')).toBe(
        "ALTER ROLE bob WITH ENCRYPTED PASSWORD '***REDACTED***';"
      );
    });

    it('redacts schema-qualified PRAGMA key/rekey/hexkey/hexrekey', () => {
      expect(redactSensitiveSql("PRAGMA main.key = 'cipherKey1';")).toBe(
        "PRAGMA main.key = '***REDACTED***';"
      );
      expect(redactSensitiveSql("PRAGMA main.rekey = 'cipherKey2';")).toBe(
        "PRAGMA main.rekey = '***REDACTED***';"
      );
      expect(redactSensitiveSql('PRAGMA "attached_db".hexkey = x\'010203\';')).toBe(
        'PRAGMA "attached_db".hexkey = \'***REDACTED***\';'
      );
      expect(redactSensitiveSql("PRAGMA temp.rekey('funcSecret');")).toBe(
        "PRAGMA temp.rekey('***REDACTED***');"
      );
    });

    it('redacts credentials when inline comments appear between keywords', () => {
      expect(
        redactSensitiveSql("CREATE USER 'u'@'%' IDENTIFIED /* comment */ BY /* c2 */ 'HiddenPass';")
      ).toBe("CREATE USER 'u'@'%' IDENTIFIED /* comment */ BY /* c2 */ '***REDACTED***';");

      expect(
        redactSensitiveSql("ALTER ROLE alice WITH PASSWORD /* c */ = /* c2 */ 'PgHidden';")
      ).toBe("ALTER ROLE alice WITH PASSWORD /* c */ = /* c2 */ '***REDACTED***';");

      expect(
        redactSensitiveSql("CREATE USER 'u' IDENTIFIED/*no-ws*/BY 'TightComment';")
      ).toBe("CREATE USER 'u' IDENTIFIED/*no-ws*/BY '***REDACTED***';");

      expect(
        redactSensitiveSql("PRAGMA /* c */ main.key /* c */ = /* c */ 'SqlCipherKey';")
      ).toBe("PRAGMA /* c */ main.key = '***REDACTED***';");
    });

    it('redacts DuckDB/MSSQL SECRET, SESSION_TOKEN, s3_secret_access_key, and unquoted password= pairs', () => {
      expect(
        redactSensitiveSql(
          "CREATE SECRET my_s3 (TYPE S3, KEY_ID 'AKIA123', SECRET 'wJalrXUtnFEMI', SESSION_TOKEN 'FwoGZXIv');"
        )
      ).toBe(
        "CREATE SECRET my_s3 (TYPE S3, KEY_ID 'AKIA123', SECRET '***REDACTED***', SESSION_TOKEN '***REDACTED***');"
      );

      expect(
        redactSensitiveSql("SET s3_secret_access_key = 'duckSecretKey';")
      ).toBe("SET s3_secret_access_key = '***REDACTED***';");

      expect(
        redactSensitiveSql("CREATE CREDENTIAL my_cred WITH IDENTITY = 'sa', SECRET = N'MsSqlSecret!';")
      ).toBe("CREATE CREDENTIAL my_cred WITH IDENTITY = 'sa', SECRET = N'***REDACTED***';");

      const attachSql =
        "ATTACH 'host=127.0.0.1 user=admin password=unquotedSecret123 dbname=prod' AS pg (TYPE POSTGRES);";
      const redactedAttach = redactSensitiveSql(attachSql);
      expect(redactedAttach).toBe(
        "ATTACH 'host=127.0.0.1 user=admin password=***REDACTED*** dbname=prod' AS pg (TYPE POSTGRES);"
      );
      expect(redactSensitiveSql(redactedAttach)).toBe(redactedAttach);

      const odbcSql = "ATTACH 'Server=db;Uid=sa;Password=MyOdbcPass!;Database=master;' AS ms;";
      expect(redactSensitiveSql(odbcSql)).toBe(
        "ATTACH 'Server=db;Uid=sa;Password=***REDACTED***;Database=master;' AS ms;"
      );
    });
  });
});
