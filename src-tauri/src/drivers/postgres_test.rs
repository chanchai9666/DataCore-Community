use super::*;

#[test]
fn test_resolve_pg_ssl_mode_defaults_to_require() {
    assert!(matches!(
        resolve_pg_ssl_mode(None),
        sqlx::postgres::PgSslMode::Require
    ));
    assert!(matches!(
        resolve_pg_ssl_mode(Some("unknown")),
        sqlx::postgres::PgSslMode::Require
    ));
    assert!(matches!(
        resolve_pg_ssl_mode(Some("disable")),
        sqlx::postgres::PgSslMode::Disable
    ));
    assert!(matches!(
        resolve_pg_ssl_mode(Some("allow")),
        sqlx::postgres::PgSslMode::Allow
    ));
    assert!(matches!(
        resolve_pg_ssl_mode(Some("prefer")),
        sqlx::postgres::PgSslMode::Prefer
    ));
    assert!(matches!(
        resolve_pg_ssl_mode(Some("require")),
        sqlx::postgres::PgSslMode::Require
    ));
}

fn build_pg_numeric_wire(
    ndigits: u16,
    weight: i16,
    sign: u16,
    dscale: u16,
    digits: &[u16],
) -> Vec<u8> {
    let mut buf = Vec::with_capacity(8 + digits.len() * 2);
    buf.extend_from_slice(&ndigits.to_be_bytes());
    buf.extend_from_slice(&weight.to_be_bytes());
    buf.extend_from_slice(&sign.to_be_bytes());
    buf.extend_from_slice(&dscale.to_be_bytes());
    for &d in digits {
        buf.extend_from_slice(&d.to_be_bytes());
    }
    buf
}

#[test]
fn test_decode_pg_numeric_binary_handles_decimals_negatives_and_specials() {
    // 0 and 0.00
    assert_eq!(
        decode_pg_numeric_binary(&build_pg_numeric_wire(0, 0, 0x0000, 0, &[])),
        Some("0".to_string())
    );
    assert_eq!(
        decode_pg_numeric_binary(&build_pg_numeric_wire(0, 0, 0x0000, 2, &[])),
        Some("0.00".to_string())
    );
    // 12345.67 => weight=1, digits=[1, 2345, 6700], dscale=2
    assert_eq!(
        decode_pg_numeric_binary(&build_pg_numeric_wire(3, 1, 0x0000, 2, &[1, 2345, 6700])),
        Some("12345.67".to_string())
    );
    // -0.0005 => weight=-1, sign=0x4000, digits=[5], dscale=4
    assert_eq!(
        decode_pg_numeric_binary(&build_pg_numeric_wire(1, -1, 0x4000, 4, &[5])),
        Some("-0.0005".to_string())
    );
    // 0.00000123 => weight=-2, digits=[123], dscale=8
    assert_eq!(
        decode_pg_numeric_binary(&build_pg_numeric_wire(1, -2, 0x0000, 8, &[123])),
        Some("0.00000123".to_string())
    );
    // 1000000000000.50 => weight=3, digits=[1, 0, 0, 0, 5000], dscale=2
    assert_eq!(
        decode_pg_numeric_binary(&build_pg_numeric_wire(5, 3, 0x0000, 2, &[1, 0, 0, 0, 5000])),
        Some("1000000000000.50".to_string())
    );
    // NaN, Infinity, -Infinity
    assert_eq!(
        decode_pg_numeric_binary(&build_pg_numeric_wire(0, 0, 0xC000, 0, &[])),
        Some("NaN".to_string())
    );
    assert_eq!(
        decode_pg_numeric_binary(&build_pg_numeric_wire(0, 0, 0xD000, 0, &[])),
        Some("Infinity".to_string())
    );
    assert_eq!(
        decode_pg_numeric_binary(&build_pg_numeric_wire(0, 0, 0xF000, 0, &[])),
        Some("-Infinity".to_string())
    );
    // Truncated/corrupted buffer
    assert_eq!(decode_pg_numeric_binary(&[0, 1, 2]), None);
}

#[test]
fn test_pg_auto_reconnect_never_retries_write_dml_ddl_call_do() {
    for sql in [
        "INSERT INTO users (name) VALUES ('alice');",
        "UPDATE users SET name = 'bob' WHERE id = 1;",
        "DELETE FROM users WHERE id = 1;",
        "CREATE TABLE t (id INT);",
        "ALTER TABLE users ADD COLUMN age INT;",
        "DROP TABLE users;",
        "CALL my_proc(1);",
        "DO $$ BEGIN PERFORM 1; END $$;",
        "WITH del AS (DELETE FROM users RETURNING id) SELECT * FROM del;",
    ] {
        assert!(
            !crate::drivers::should_retry_after_disconnect(
                crate::drivers::SqlDialect::Postgres,
                true,
                false,
                true,
                sql
            ),
            "must never retry write/DML/DDL/CALL/DO on disconnect: {}",
            sql
        );
    }

    for read_sql in [
        "SELECT * FROM users WHERE id = 1;",
        "WITH cte AS (SELECT 1) SELECT * FROM cte;",
        "EXPLAIN SELECT * FROM users;",
        "SHOW server_version;",
    ] {
        assert!(
            crate::drivers::should_retry_after_disconnect(
                crate::drivers::SqlDialect::Postgres,
                true,
                false,
                true,
                read_sql
            ),
            "read-only query should still retry on disconnect when not in tx: {}",
            read_sql
        );
    }

    // Never retry when in transaction, auto_reconnect disabled, or not a disconnect error
    assert!(!crate::drivers::should_retry_after_disconnect(
        crate::drivers::SqlDialect::Postgres,
        true,
        true,
        true,
        "SELECT 1;"
    ));
    assert!(!crate::drivers::should_retry_after_disconnect(
        crate::drivers::SqlDialect::Postgres,
        false,
        false,
        true,
        "SELECT 1;"
    ));
    assert!(!crate::drivers::should_retry_after_disconnect(
        crate::drivers::SqlDialect::Postgres,
        true,
        false,
        false,
        "SELECT 1;"
    ));
}

#[test]
fn test_pg_set_autocommit_transition_plan() {
    // Enabling autocommit while in manual tx -> COMMIT, clear explicit, manual=false
    assert_eq!(
        plan_pg_autocommit_transition(true, true, false),
        PgAutocommitPlan {
            sql: Some("COMMIT;"),
            clear_explicit_tx: true,
            next_in_manual_tx: false,
        }
    );
    // Enabling autocommit while in explicit tx -> COMMIT, clear explicit, manual=false
    assert_eq!(
        plan_pg_autocommit_transition(true, false, true),
        PgAutocommitPlan {
            sql: Some("COMMIT;"),
            clear_explicit_tx: true,
            next_in_manual_tx: false,
        }
    );
    // Enabling autocommit when not in any tx -> no COMMIT
    assert_eq!(
        plan_pg_autocommit_transition(true, false, false),
        PgAutocommitPlan {
            sql: None,
            clear_explicit_tx: false,
            next_in_manual_tx: false,
        }
    );
    // Disabling autocommit when not in tx -> BEGIN, manual=true
    assert_eq!(
        plan_pg_autocommit_transition(false, false, false),
        PgAutocommitPlan {
            sql: Some("BEGIN;"),
            clear_explicit_tx: false,
            next_in_manual_tx: true,
        }
    );
    // Disabling autocommit when already in manual or explicit tx -> no nested BEGIN
    assert_eq!(
        plan_pg_autocommit_transition(false, true, false),
        PgAutocommitPlan {
            sql: None,
            clear_explicit_tx: false,
            next_in_manual_tx: true,
        }
    );
    assert_eq!(
        plan_pg_autocommit_transition(false, false, true),
        PgAutocommitPlan {
            sql: None,
            clear_explicit_tx: false,
            next_in_manual_tx: true,
        }
    );
}

#[test]
fn test_pg_manual_tx_recovers_after_simulated_disconnect() {
    let in_manual_tx = AtomicBool::new(true);
    let in_explicit_tx = AtomicBool::new(false);
    let disconnect = sqlx::Error::Io(std::io::Error::new(
        std::io::ErrorKind::ConnectionReset,
        "connection reset by peer",
    ));
    assert!(crate::drivers::is_sqlx_disconnect_error(&disconnect));

    let err = handle_pg_disconnect_tx_state(&in_manual_tx, &in_explicit_tx, disconnect);
    let msg = err.to_string().to_lowercase();
    assert!(
        msg.contains("transaction") && msg.contains("rolled back"),
        "Expected clear transaction-lost error, got: {}",
        err
    );
    assert!(
        !in_manual_tx.load(Ordering::SeqCst),
        "in_manual_tx must be cleared on disconnect so session is never wedged"
    );
    assert!(!in_explicit_tx.load(Ordering::SeqCst));

    // After disconnect recovery, set_autocommit(true) is a clean no-op (no COMMIT on dead socket)
    assert_eq!(
        plan_pg_autocommit_transition(
            true,
            in_manual_tx.load(Ordering::SeqCst),
            in_explicit_tx.load(Ordering::SeqCst),
        ),
        PgAutocommitPlan {
            sql: None,
            clear_explicit_tx: false,
            next_in_manual_tx: false,
        }
    );
    // Subsequent read-only queries can now auto-reconnect cleanly
    assert!(crate::drivers::should_retry_after_disconnect(
        crate::drivers::SqlDialect::Postgres,
        true,
        in_manual_tx.load(Ordering::SeqCst) || in_explicit_tx.load(Ordering::SeqCst),
        true,
        "SELECT 1;"
    ));

    // Explicit-tx disconnect also resets and reports lost transaction
    in_explicit_tx.store(true, Ordering::SeqCst);
    let explicit_err = handle_pg_disconnect_tx_state(
        &in_manual_tx,
        &in_explicit_tx,
        sqlx::Error::Io(std::io::Error::new(
            std::io::ErrorKind::BrokenPipe,
            "broken pipe",
        )),
    );
    assert!(!in_explicit_tx.load(Ordering::SeqCst));
    assert!(explicit_err
        .to_string()
        .to_lowercase()
        .contains("transaction"));

    // Non-tx disconnect preserves underlying error without falsely claiming a lost transaction
    let plain_err = handle_pg_disconnect_tx_state(
        &in_manual_tx,
        &in_explicit_tx,
        sqlx::Error::Io(std::io::Error::new(
            std::io::ErrorKind::BrokenPipe,
            "broken pipe",
        )),
    );
    assert!(!plain_err.to_string().to_lowercase().contains("rolled back"));
}

#[test]
fn test_quote_pg_ident_and_validate_copy_delimiter() {
    assert_eq!(quote_pg_ident("normal"), "\"normal\"");
    assert_eq!(quote_pg_ident("col\"name"), "\"col\"\"name\"");
    assert_eq!(quote_pg_ident("a\"\"b"), "\"a\"\"\"\"b\"");

    assert!(validate_pg_copy_delimiter(',').is_ok());
    assert!(validate_pg_copy_delimiter('\t').is_ok());
    assert!(validate_pg_copy_delimiter('|').is_ok());
    assert!(validate_pg_copy_delimiter('\n').is_err());
    assert!(validate_pg_copy_delimiter('\r').is_err());
    assert!(validate_pg_copy_delimiter('\0').is_err());
}

#[test]
fn test_build_postgres_schema_tree_sql_legacy_vs_modern() {
    use crate::drivers::capabilities::{capabilities_for_version, parse_postgres_version};

    let c96 = capabilities_for_version(&parse_postgres_version("9.6.24"));
    let sql96 = build_postgres_schema_tree_sql(&c96);
    assert!(!sql96.contains("prokind"));
    assert!(sql96.contains("NOT p.proisagg AND NOT p.proiswindow"));
    assert!(sql96.contains("('r', 'v', 'm', 'f', 'S')"));

    let c10 = capabilities_for_version(&parse_postgres_version("10.23"));
    let sql10 = build_postgres_schema_tree_sql(&c10);
    assert!(!sql10.contains("prokind"));
    assert!(sql10.contains("('r', 'p', 'v', 'm', 'f', 'S')"));

    let c16 = capabilities_for_version(&parse_postgres_version("16.2"));
    let sql16 = build_postgres_schema_tree_sql(&c16);
    assert!(sql16.contains("p.prokind IN ('f', 'p')"));
    assert!(sql16.contains("('r', 'p', 'v', 'm', 'f', 'S')"));
    assert!(sql16.contains("pg_get_function_identity_arguments(p.oid)"));
}

#[test]
fn test_pg_routine_ddl_and_parameters_sql_builders() {
    let ddl_sql = build_pg_routine_ddl_sql("public", "my_proc", Some("integer, text"));
    assert!(ddl_sql.contains("n.nspname = 'public'"));
    assert!(ddl_sql.contains("p.proname = 'my_proc'"));
    assert!(ddl_sql.contains("pg_get_function_identity_arguments(p.oid) = 'integer, text'"));

    let params_sql = build_pg_routine_parameters_sql(
        "sales",
        "sp_calc",
        "procedure",
        Some("p_id integer"),
        true,
    );
    assert!(params_sql.contains("p.prokind = 'p'"));
    assert!(params_sql.contains("pg_get_function_identity_arguments(p.oid) = 'p_id integer'"));
    assert!(params_sql.contains("format_type"));
}
