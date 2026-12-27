use super::*;
use crate::models::CellValue;

fn make_result_with_rows(count: usize) -> QueryResult {
    let mut res = QueryResult::new(vec![], vec![], 1, None);
    res.rows = (0..count)
        .map(|i| vec![CellValue::Integer(i as i64)])
        .collect();
    res
}

#[test]
fn reconcile_uses_exact_count_when_first_page_fewer_than_limit() {
    let mut res = make_result_with_rows(76);
    reconcile_page_row_count(&mut res, Some(45), true, 100, 0);
    assert_eq!(res.rows_affected, Some(76));
    assert_eq!(res.is_approximate_count, None);
}

#[test]
fn reconcile_uses_exact_count_when_later_page_partial_non_empty() {
    let mut res = make_result_with_rows(23);
    reconcile_page_row_count(&mut res, Some(100), true, 100, 100);
    assert_eq!(res.rows_affected, Some(123));
    assert_eq!(res.is_approximate_count, None);
}

#[test]
fn reconcile_clamps_underestimated_approx_when_full_page_fetched() {
    let mut res = make_result_with_rows(100);
    reconcile_page_row_count(&mut res, Some(45), true, 100, 0);
    assert_eq!(res.rows_affected, Some(100));
    assert_eq!(res.is_approximate_count, Some(true));
}

#[test]
fn reconcile_preserves_large_approx_when_full_page_fetched() {
    let mut res = make_result_with_rows(100);
    reconcile_page_row_count(&mut res, Some(12_500_000), true, 100, 0);
    assert_eq!(res.rows_affected, Some(12_500_000));
    assert_eq!(res.is_approximate_count, Some(true));
}

#[test]
fn reconcile_preserves_exact_count_when_not_approx() {
    let mut res = make_result_with_rows(100);
    reconcile_page_row_count(&mut res, Some(500), false, 100, 0);
    assert_eq!(res.rows_affected, Some(500));
    assert_eq!(res.is_approximate_count, None);
}

#[test]
fn read_only_sql_blocks_bypass_vectors() {
    assert!(is_read_only_blocked_sql("SELECT 1; DELETE FROM users;"));
    assert!(is_read_only_blocked_sql(
        "WITH d AS (DELETE FROM users RETURNING *) SELECT * FROM d"
    ));
    assert!(is_read_only_blocked_sql(
        "WITH u AS (UPDATE users SET a = 1) SELECT 1"
    ));
    assert!(is_read_only_blocked_sql(
        "SELECT * INTO backup_users FROM users"
    ));
    assert!(is_read_only_blocked_sql("PRAGMA query_only = OFF;"));
    assert!(is_read_only_blocked_sql(
        "EXEC sp_executesql N'DROP TABLE users'"
    ));
    assert!(is_read_only_blocked_sql("CALL dangerous_proc()"));
    assert!(is_read_only_blocked_sql("COPY users TO '/tmp/out.csv'"));
    assert!(is_read_only_blocked_sql(
        "EXPLAIN ANALYZE DELETE FROM users"
    ));

    // Safe queries including keywords inside string literals or comments
    assert!(!is_read_only_blocked_sql(
        "SELECT 'DELETE FROM users; PRAGMA query_only = OFF' AS msg"
    ));
    assert!(!is_read_only_blocked_sql(
        "-- INSERT INTO users\n/* DROP TABLE x */ SELECT id, name FROM users WHERE note = 'INTO'"
    ));
    assert!(!is_read_only_blocked_sql(
        "WITH cte AS (SELECT id FROM users) SELECT * FROM cte"
    ));
}

#[test]
fn dialect_specific_parser_differential_tests() {
    // 1. Backslash-quote (\') differential: NOT an escape in PG/SQLite/DuckDB/MSSQL!
    let backslash_sqli = r"SELECT '\'; DROP TABLE users; --'";
    assert!(is_read_only_blocked_sql_for_dialect(
        backslash_sqli,
        SqlDialect::Postgres
    ));
    assert!(is_read_only_blocked_sql_for_dialect(
        backslash_sqli,
        SqlDialect::Sqlite
    ));
    assert!(is_read_only_blocked_sql_for_dialect(
        backslash_sqli,
        SqlDialect::Duckdb
    ));
    assert!(is_read_only_blocked_sql_for_dialect(
        backslash_sqli,
        SqlDialect::Mssql
    ));
    // On MySQL, \' IS an escaped quote inside a string literal
    assert!(!is_read_only_blocked_sql_for_dialect(
        r"SELECT 'it\'s safe' AS msg",
        SqlDialect::Mysql
    ));

    // 2. PostgreSQL dollar-quoted strings ($$...$$, $tag$...$tag$) and DO blocks
    assert!(is_read_only_blocked_sql_for_dialect(
        "DO $$ BEGIN DELETE FROM users; END $$;",
        SqlDialect::Postgres
    ));
    assert!(is_read_only_blocked_sql_for_dialect(
        "SELECT $$unbalanced'quote$$; DELETE FROM users;",
        SqlDialect::Postgres
    ));
    assert!(is_read_only_blocked_sql_for_dialect(
        "SELECT $tag$unbalanced'quote$tag$; DROP TABLE users;",
        SqlDialect::Postgres
    ));
    assert!(!is_read_only_blocked_sql_for_dialect(
        "SELECT $$DELETE FROM users$$ AS sample;",
        SqlDialect::Postgres
    ));

    // 3. MySQL # line comments and executable conditional comments /*! ... */
    assert!(is_read_only_blocked_sql_for_dialect(
        "SELECT 1 # '\n; DROP TABLE users;",
        SqlDialect::Mysql
    ));
    assert!(is_read_only_blocked_sql_for_dialect(
        "SELECT 1; /*!50000 DELETE FROM users */",
        SqlDialect::Mysql
    ));
    assert!(!is_read_only_blocked_sql_for_dialect(
        "SELECT 1 # DELETE FROM users",
        SqlDialect::Mysql
    ));

    // 4. MSSQL bracketed identifiers [...] with ]] escaping and semicolon-less batches
    assert!(is_read_only_blocked_sql_for_dialect(
        "SELECT [col'name] FROM t DELETE FROM users",
        SqlDialect::Mssql
    ));
    assert!(is_read_only_blocked_sql_for_dialect(
        "SELECT [col]]'name] FROM t\nDROP TABLE users",
        SqlDialect::Mssql
    ));
    assert!(is_read_only_blocked_sql_for_dialect(
        "SELECT 1\nGO\nINSERT INTO users VALUES (1)",
        SqlDialect::Mssql
    ));
    assert!(is_read_only_blocked_sql_for_dialect(
        "SELECT 1 EXEC sp_executesql N'DROP TABLE users'",
        SqlDialect::Mssql
    ));
    assert!(!is_read_only_blocked_sql_for_dialect(
        "SELECT [delete], [set] FROM [users]",
        SqlDialect::Mssql
    ));

    // 5. Nested block comments /* /* ... */ */
    assert!(is_read_only_blocked_sql_for_dialect(
        "/* outer /* inner */ */ DELETE FROM users",
        SqlDialect::Postgres
    ));
    assert!(!is_read_only_blocked_sql_for_dialect(
        "/* outer /* inner */ DELETE FROM users */ SELECT 1",
        SqlDialect::Postgres
    ));

    // 6. SET, BEGIN READ WRITE, START TRANSACTION READ WRITE, and EXPLAIN ANALYZE
    for dialect in [
        SqlDialect::Postgres,
        SqlDialect::Mysql,
        SqlDialect::Sqlite,
        SqlDialect::Duckdb,
        SqlDialect::Mssql,
    ] {
        assert!(is_read_only_blocked_sql_for_dialect(
            "SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE;",
            dialect
        ));
        assert!(is_read_only_blocked_sql_for_dialect(
            "SET transaction_read_only = 0;",
            dialect
        ));
        assert!(is_read_only_blocked_sql_for_dialect(
            "BEGIN READ WRITE;",
            dialect
        ));
        assert!(is_read_only_blocked_sql_for_dialect(
            "BEGIN TRANSACTION READ WRITE;",
            dialect
        ));
        assert!(is_read_only_blocked_sql_for_dialect(
            "START TRANSACTION READ WRITE;",
            dialect
        ));
        assert!(is_read_only_blocked_sql_for_dialect(
            "EXPLAIN ANALYZE SELECT * FROM users;",
            dialect
        ));
        assert!(is_read_only_blocked_sql_for_dialect(
            "EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM users;",
            dialect
        ));
        // Plain EXPLAIN and plain BEGIN/COMMIT/ROLLBACK remain permitted
        assert!(!is_read_only_blocked_sql_for_dialect(
            "EXPLAIN SELECT * FROM users;",
            dialect
        ));
        assert!(!is_read_only_blocked_sql_for_dialect("BEGIN;", dialect));
        assert!(!is_read_only_blocked_sql_for_dialect("COMMIT;", dialect));
        assert!(!is_read_only_blocked_sql_for_dialect("ROLLBACK;", dialect));

        // 7. WITH ... SELECT ... INTO / INTO OUTFILE / INTO DUMPFILE read-only bypasses
        assert!(is_read_only_blocked_sql_for_dialect(
            "WITH cte AS (SELECT 1 AS id) SELECT * INTO dbo.pwn_table FROM cte;",
            dialect
        ));
        assert!(is_read_only_blocked_sql_for_dialect(
            "WITH cte AS (SELECT 1 AS id) SELECT * INTO OUTFILE '/tmp/pwn.csv' FROM cte;",
            dialect
        ));
        assert!(is_read_only_blocked_sql_for_dialect(
            "SELECT * INTO DUMPFILE '/tmp/pwn.bin' FROM users;",
            dialect
        ));
        assert!(!is_read_only_blocked_sql_for_dialect(
            "WITH cte AS (SELECT 1 AS id) SELECT * FROM cte;",
            dialect
        ));
    }

    // 8. SQLite read-only PRAGMA table_info / foreign_key_list allowlist vs blocked pragmas
    assert!(!is_read_only_blocked_sql_for_dialect(
        "PRAGMA table_info('users');",
        SqlDialect::Sqlite
    ));
    assert!(!is_read_only_blocked_sql_for_dialect(
        "PRAGMA main.table_info(\"users\");",
        SqlDialect::Sqlite
    ));
    assert!(!is_read_only_blocked_sql_for_dialect(
        "PRAGMA \"main\".table_info('users');",
        SqlDialect::Sqlite
    ));
    assert!(!is_read_only_blocked_sql_for_dialect(
        "PRAGMA foreign_key_list('orders');",
        SqlDialect::Sqlite
    ));
    assert!(!is_read_only_blocked_sql_for_dialect(
        "PRAGMA database_list;",
        SqlDialect::Sqlite
    ));
    assert!(!is_read_only_blocked_sql_for_dialect(
        "/* comment */ PRAGMA table_info('a=b');",
        SqlDialect::Sqlite
    ));
    // Bypass vectors MUST be strictly blocked
    for bypass in [
        "PRAGMA query_only = OFF;",
        "PRAGMA query_only = table_info;",
        "PRAGMA \"query_only\" = table_info;",
        "PRAGMA \"main\".\"query_only\" = table_list;",
        "PRAGMA [query_only] = table_info;",
        "PRAGMA table_info = 1;",
        "PRAGMA table_info = 'users';",
        "PRAGMA table_info('users') = 1;",
        "PRAGMA table_info('users', 'extra');",
        "PRAGMA table_info('users') EXTRA;",
        "PRAGMA table_info('users'); DELETE FROM users;",
    ] {
        assert!(
            is_read_only_blocked_sql_for_dialect(bypass, SqlDialect::Sqlite),
            "SQLite read-only guard must block PRAGMA bypass: {bypass}"
        );
    }
    assert!(is_read_only_blocked_sql_for_dialect(
        "PRAGMA table_info('users');",
        SqlDialect::Postgres
    ));
}

#[test]
fn test_sql_transaction_transition_tracking() {
    assert_eq!(
        sql_transaction_transition("BEGIN;", SqlDialect::Postgres),
        Some(true)
    );
    assert_eq!(
        sql_transaction_transition("START TRANSACTION;", SqlDialect::Mysql),
        Some(true)
    );
    assert_eq!(
        sql_transaction_transition("COMMIT;", SqlDialect::Postgres),
        Some(false)
    );
    assert_eq!(
        sql_transaction_transition("ROLLBACK;", SqlDialect::Postgres),
        Some(false)
    );
    // Savepoint rollback keeps enclosing transaction open
    assert_eq!(
        sql_transaction_transition("ROLLBACK TO SAVEPOINT sp1;", SqlDialect::Postgres),
        None
    );
    assert_eq!(
        sql_transaction_transition("ROLLBACK WORK TO sp1;", SqlDialect::Mysql),
        None
    );
    assert_eq!(
        sql_transaction_transition("DELETE FROM users WHERE id = 1;", SqlDialect::Postgres),
        None
    );
    // MSSQL transaction and named savepoint rollback tracking
    assert_eq!(
        sql_transaction_transition("BEGIN TRANSACTION;", SqlDialect::Mssql),
        Some(true)
    );
    assert_eq!(
        sql_transaction_transition("ROLLBACK TRANSACTION;", SqlDialect::Mssql),
        Some(false)
    );
    assert_eq!(
        sql_transaction_transition(
            "ROLLBACK TRANSACTION _dc_impact_preview;",
            SqlDialect::Mssql
        ),
        None
    );
}

#[test]
fn test_mariadb_dialect_and_extract_use_database() {
    assert_eq!(SqlDialect::from(DatabaseDriver::Mariadb), SqlDialect::Mysql);
    assert_eq!(SqlDialect::from_driver_str("mariadb"), SqlDialect::Mysql);

    assert_eq!(
        extract_use_database("USE shop_db;", SqlDialect::Mysql).as_deref(),
        Some("shop_db")
    );
    assert_eq!(
        extract_use_database("/* switch */ USE `my``db`; SELECT 1;", SqlDialect::Mysql).as_deref(),
        Some("my`db")
    );
    assert_eq!(
        extract_use_database("USE [SalesDB]; SELECT 1;", SqlDialect::Mssql).as_deref(),
        Some("SalesDB")
    );
    assert_eq!(
        extract_use_database("SELECT 'USE fake_db';", SqlDialect::Mysql),
        None
    );
    assert_eq!(
        extract_use_database("USE mydb;", SqlDialect::Postgres),
        None
    );

    // Regression tests: comments and bracketed identifiers containing ';' must not trigger false USE matches
    assert_eq!(
        extract_use_database("SELECT 1 -- ; USE fake_db", SqlDialect::Mysql),
        None
    );
    assert_eq!(
        extract_use_database("SELECT 1 -- ; USE fake_db", SqlDialect::Mssql),
        None
    );
    assert_eq!(
        extract_use_database("SELECT 1 # ; USE fake_db", SqlDialect::Mysql),
        None
    );
    assert_eq!(
        extract_use_database("SELECT 1 /* ; USE fake_db */", SqlDialect::Mysql),
        None
    );
    assert_eq!(
        extract_use_database("SELECT 1 /* ; USE fake_db */", SqlDialect::Mssql),
        None
    );
    assert_eq!(
        extract_use_database(
            "SELECT 1 /* outer /* inner */ ; USE fake_db */",
            SqlDialect::Mssql
        ),
        None
    );
    assert_eq!(
        extract_use_database("SELECT [a; USE fake_db] FROM t", SqlDialect::Mssql),
        None
    );
    assert_eq!(
        extract_use_database("SELECT [a]]; USE fake_db] FROM t", SqlDialect::Mssql),
        None
    );

    // Unquoted USE identifier stops cleanly before --, /*, and (MySQL) # without breaking on single '-'
    assert_eq!(
        extract_use_database("USE shop_db/*note*/;", SqlDialect::Mysql).as_deref(),
        Some("shop_db")
    );
    assert_eq!(
        extract_use_database("USE shop_db/*note*/;", SqlDialect::Mssql).as_deref(),
        Some("shop_db")
    );
    assert_eq!(
        extract_use_database("USE shop_db#note", SqlDialect::Mysql).as_deref(),
        Some("shop_db")
    );
    assert_eq!(
        extract_use_database("USE shop_db--note", SqlDialect::Mysql).as_deref(),
        Some("shop_db")
    );
    assert_eq!(
        extract_use_database("USE my-db;", SqlDialect::Mysql).as_deref(),
        Some("my-db")
    );

    // Bare CR (\r) terminates -- and # single-line comments before USE and inside statements
    assert_eq!(
        extract_use_database("-- switch db\rUSE shop_db;", SqlDialect::Mysql).as_deref(),
        Some("shop_db")
    );
    assert_eq!(
        extract_use_database("-- switch db\rUSE [SalesDB];", SqlDialect::Mssql).as_deref(),
        Some("SalesDB")
    );
    assert_eq!(
        extract_use_database("# switch db\rUSE shop_db;", SqlDialect::Mysql).as_deref(),
        Some("shop_db")
    );
    assert_eq!(
        extract_use_database(
            "SELECT 1 -- ; USE fake_db\r; USE real_db;",
            SqlDialect::Mysql
        )
        .as_deref(),
        Some("real_db")
    );
    assert_eq!(
        extract_use_database(
            "SELECT 1 -- ; USE fake_db\r; USE [RealDB];",
            SqlDialect::Mssql
        )
        .as_deref(),
        Some("RealDB")
    );
    assert_eq!(
        extract_use_database(
            "SELECT 1 # ; USE fake_db\r; USE real_db;",
            SqlDialect::Mysql
        )
        .as_deref(),
        Some("real_db")
    );
}

#[test]
fn test_validate_postgres_copy_out_query() {
    // Valid read-only queries
    assert!(
        validate_postgres_copy_out_query("SELECT id, name FROM users WHERE id IN (1, 2)").is_ok()
    );
    assert!(
        validate_postgres_copy_out_query("WITH cte AS (SELECT 1 AS x) SELECT * FROM cte").is_ok()
    );
    assert!(validate_postgres_copy_out_query("SELECT $$) breakout$$ AS s").is_ok());
    assert!(validate_postgres_copy_out_query("SELECT 1 -- ) trailing comment").is_ok());

    // Injection & read-only bypass attempts must be rejected
    assert!(validate_postgres_copy_out_query("SELECT 1) TO '/tmp/pwn.csv' --").is_err());
    assert!(validate_postgres_copy_out_query("SELECT 1) TO PROGRAM 'id' (").is_err());
    assert!(validate_postgres_copy_out_query(
        "WITH d AS (DELETE FROM users RETURNING *) SELECT * FROM d"
    )
    .is_err());
    assert!(validate_postgres_copy_out_query("SELECT 1; DELETE FROM users").is_err());
    assert!(validate_postgres_copy_out_query("/* unterminated").is_err());
    assert!(validate_postgres_copy_out_query("SELECT $$unterminated").is_err());
    assert!(validate_postgres_copy_out_query("DELETE FROM users RETURNING *").is_err());

    // NB-01: Bare CR (\r) terminates `--` comments in PostgreSQL and MSSQL
    assert!(
        validate_postgres_copy_out_query("SELECT 1 --\r) TO PROGRAM 'id'; COPY (SELECT 1 --")
            .is_err()
    );
    assert!(validate_postgres_copy_out_query("SELECT 1 --\r; DELETE FROM users").is_err());
}

#[test]
fn test_bare_cr_comment_termination_read_only_guard() {
    assert!(is_read_only_blocked_sql_for_dialect(
        "SELECT 1 --\r; DELETE FROM users;",
        SqlDialect::Postgres
    ));
    assert!(is_read_only_blocked_sql_for_dialect(
        "SELECT 1 --\rDELETE FROM users",
        SqlDialect::Mssql
    ));
    assert!(is_read_only_blocked_sql_for_dialect(
        "SELECT 1 #\r; DELETE FROM users;",
        SqlDialect::Mysql
    ));
    assert!(is_read_only_blocked_sql_for_dialect(
        "SELECT 1 --\r; DROP TABLE users;",
        SqlDialect::Sqlite
    ));
    assert!(!is_read_only_blocked_sql_for_dialect(
        "SELECT 1 -- safe comment\rSELECT 2",
        SqlDialect::Postgres
    ));
}

#[tokio::test]
async fn test_pk_meta_cache_ttl_and_comment_ddl_invalidation() {
    // NB-06: Leading comments and SET statements must invalidate pk_meta_cache
    assert!(should_invalidate_pk_cache_for_sql(
        "-- comment\nALTER TABLE users ADD COLUMN age INT;",
        SqlDialect::Postgres
    ));
    assert!(should_invalidate_pk_cache_for_sql(
        "/* note */ SET search_path TO analytics;",
        SqlDialect::Postgres
    ));
    assert!(should_invalidate_pk_cache_for_sql(
        "-- comment\nRENAME TABLE a TO b;",
        SqlDialect::Mysql
    ));
    assert!(!should_invalidate_pk_cache_for_sql(
        "SELECT * FROM users WHERE id = 1;",
        SqlDialect::Postgres
    ));

    // TTL expiry behavior
    let cache: PkMetaCache =
        std::sync::Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new()));
    let mut flags = PkMetaFlags::new();
    flags.insert("id".to_string(), (true, true));
    put_cached_pk_meta(&cache, "public.users".to_string(), flags.clone()).await;

    assert_eq!(
        get_cached_pk_meta(&cache, "public.users", std::time::Duration::from_secs(60)).await,
        Some(flags)
    );
    // Zero TTL forces expiration and eviction
    assert_eq!(
        get_cached_pk_meta(&cache, "public.users", std::time::Duration::ZERO).await,
        None
    );
    assert!(cache.lock().await.is_empty());
}

#[test]
fn test_analyzed_sql_single_pass_classification() {
    let sel = AnalyzedSql::analyze("SELECT * FROM users;", SqlDialect::Postgres);
    assert!(sel.is_streaming_read_eligible);
    assert!(!sel.is_write);
    assert!(!sel.is_ddl_or_session_change);
    assert_eq!(sel.tx_transition, None);

    let cte_del = AnalyzedSql::analyze(
        "WITH d AS (DELETE FROM users RETURNING *) SELECT * FROM d;",
        SqlDialect::Postgres,
    );
    assert!(!cte_del.is_streaming_read_eligible);
    assert!(cte_del.is_write);

    let use_db = AnalyzedSql::analyze("/* switch */ USE shop_db;", SqlDialect::Mysql);
    assert!(!use_db.is_streaming_read_eligible);
    assert!(use_db.is_ddl_or_session_change);
    assert_eq!(use_db.use_database.as_deref(), Some("shop_db"));
}

#[test]
fn test_mysql_tokenize_respects_no_backslash_escapes() {
    let sql = "SELECT 'a\\'; DROP TABLE users;";
    let default_mode =
        tokenize_sql_statements_for_dialect_with_options(sql, SqlDialect::Mysql, false);
    assert_eq!(default_mode.len(), 1);

    let no_bs_mode = tokenize_sql_statements_for_dialect_with_options(sql, SqlDialect::Mysql, true);
    assert_eq!(no_bs_mode.len(), 2);
    assert_eq!(no_bs_mode[1][0].0, "DROP");
}

#[test]
fn test_read_only_blocks_table_values_outfile_and_mysql_no_backslash_escapes() {
    // (a) TABLE / VALUES / parenthesized INTO OUTFILE / DUMPFILE must be blocked
    for sql in [
        "TABLE users INTO OUTFILE '/tmp/pwn.csv';",
        "TABLE users INTO DUMPFILE '/tmp/pwn.bin';",
        "VALUES ROW(1, 'pwn') INTO OUTFILE '/tmp/pwn.csv';",
        "(TABLE users) INTO OUTFILE '/tmp/pwn.csv';",
    ] {
        assert!(
            is_read_only_blocked_sql_for_dialect(sql, SqlDialect::Mysql),
            "Expected MySQL read-only guard to block: {sql}"
        );
        assert!(
            is_read_only_blocked_sql(sql),
            "Expected dialect-agnostic read-only guard to block: {sql}"
        );
    }
    assert!(!is_read_only_blocked_sql_for_dialect(
        "TABLE users LIMIT 10;",
        SqlDialect::Mysql
    ));
    assert!(!is_read_only_blocked_sql_for_dialect(
        "VALUES ROW(1, 2);",
        SqlDialect::Mysql
    ));

    // (b) MySQL NO_BACKSLASH_ESCAPES differential bypasses must fail closed in both directions
    assert!(is_read_only_blocked_sql_for_dialect(
        r"SELECT 'a\'; SET SESSION transaction_read_only = 0; DROP TABLE users; -- '",
        SqlDialect::Mysql
    ));
    assert!(is_read_only_blocked_sql_for_dialect(
        r"SELECT 'a\''; DROP TABLE users; -- '",
        SqlDialect::Mysql
    ));
    assert!(is_read_only_blocked_sql_for_dialect(
        r"SELECT 'a\' INTO OUTFILE '/tmp/pwn.csv' -- '",
        SqlDialect::Mysql
    ));
    // Benign MySQL SELECT with escaped quote remains allowed
    assert!(!is_read_only_blocked_sql_for_dialect(
        r"SELECT 'it\'s safe' AS msg;",
        SqlDialect::Mysql
    ));
}

#[test]
fn test_read_only_blocks_pg_set_config_and_admin_keywords() {
    // (c) PostgreSQL set_config() bypasses (unqualified, schema-qualified, CTE, quoted)
    for sql in [
        "SELECT set_config('default_transaction_read_only', 'off', false);",
        "SELECT pg_catalog.set_config('default_transaction_read_only', 'off', false);",
        "WITH x AS (SELECT set_config('default_transaction_read_only', 'off', 'false')) SELECT * FROM x;",
        "SELECT \"set_config\"('default_transaction_read_only', 'off', false);",
    ] {
        assert!(
            is_read_only_blocked_sql_for_dialect(sql, SqlDialect::Postgres),
            "Expected Postgres read-only guard to block: {sql}"
        );
    }
    // Benign string literal mentioning set_config remains allowed
    assert!(!is_read_only_blocked_sql_for_dialect(
        "SELECT 'set_config' AS fn_name;",
        SqlDialect::Postgres
    ));

    // (d) Newly blocked leading keywords across dialects
    let blocked_cmds = [
        ("INSTALL httpfs;", SqlDialect::Duckdb),
        ("INSTALL PLUGIN evil SONAME 'evil.so';", SqlDialect::Mysql),
        ("UNINSTALL PLUGIN evil;", SqlDialect::Mysql),
        ("DENY SELECT ON dbo.users TO guest;", SqlDialect::Mssql),
        ("ENABLE TRIGGER trg_audit ON dbo.users;", SqlDialect::Mssql),
        ("DISABLE TRIGGER trg_audit ON dbo.users;", SqlDialect::Mssql),
        ("WRITETEXT dbo.docs.body 0x01 'pwn';", SqlDialect::Mssql),
        (
            "UPDATETEXT dbo.docs.body 0x01 0 0 'pwn';",
            SqlDialect::Mssql,
        ),
        ("RECEIVE TOP(1) * FROM dbo.my_queue;", SqlDialect::Mssql),
        (
            "SELECT 1\nRECEIVE TOP(1) * FROM dbo.my_queue",
            SqlDialect::Mssql,
        ),
    ];
    for (sql, dialect) in blocked_cmds {
        assert!(
            is_read_only_blocked_sql_for_dialect(sql, dialect),
            "Expected {:?} read-only guard to block: {sql}",
            dialect
        );
    }
    // Benign SELECT queries remain allowed
    assert!(!is_read_only_blocked_sql_for_dialect(
        "SELECT id, status FROM orders WHERE status = 'RECEIVE';",
        SqlDialect::Mssql
    ));
}
