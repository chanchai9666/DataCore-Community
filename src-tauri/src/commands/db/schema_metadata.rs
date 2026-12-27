use crate::drivers::{RoutineParameter, SchemaNode};
use crate::error::AppError;
use crate::models::QueryResult;
use crate::services::ConnectionStore;
use crate::session::SessionManager;

use super::connection_session::resolve_connection_credentials;
use super::query_exec::{
    enforce_query_result_cap, run_with_timeout, DEFAULT_METADATA_TIMEOUT_SECS,
    DEFAULT_QUERY_BYTE_CAP, DEFAULT_QUERY_ROW_CAP,
};

fn metadata_timeout_secs(store: &ConnectionStore, connection_id: &str) -> Option<u64> {
    store
        .get(connection_id)
        .ok()
        .flatten()
        .and_then(|cfg| cfg.query_timeout_seconds)
        .map(u64::from)
        .or(Some(DEFAULT_METADATA_TIMEOUT_SECS))
}

pub async fn get_schema_tree_impl(
    store: &ConnectionStore,
    session_mgr: &SessionManager,
    connection_id: &str,
) -> Result<Vec<SchemaNode>, AppError> {
    let _op_guard = session_mgr.begin_activity_guard();
    let timeout_secs = metadata_timeout_secs(store, connection_id);

    if let Some(conn) = session_mgr.get_cached_metadata_session(connection_id).await {
        if let Ok(tree) = run_with_timeout(&*conn, timeout_secs, conn.fetch_schema_tree()).await {
            return Ok(tree);
        }
        session_mgr.evict_metadata_session(connection_id).await;
    }

    let (config, password) =
        resolve_connection_credentials(store, session_mgr, connection_id).await?;
    let is_in_memory = matches!(
        config.driver,
        crate::models::DatabaseDriver::Sqlite | crate::models::DatabaseDriver::Duckdb
    ) && config.database.trim().eq_ignore_ascii_case(":memory:");

    if is_in_memory {
        if let Some(conn) = session_mgr.get_connection_session(connection_id).await {
            if let Ok(tree) = run_with_timeout(&*conn, timeout_secs, conn.fetch_schema_tree()).await
            {
                return Ok(tree);
            }
        }
    }

    let conn = SessionManager::create_connection(&config, password.as_deref()).await?;
    session_mgr
        .cache_metadata_session(connection_id, conn.clone())
        .await;
    run_with_timeout(&*conn, timeout_secs, conn.fetch_schema_tree()).await
}

pub async fn fetch_database_schema_tree_impl(
    store: &ConnectionStore,
    session_mgr: &SessionManager,
    connection_id: &str,
    database: &str,
) -> Result<Vec<SchemaNode>, AppError> {
    let _op_guard = session_mgr.begin_activity_guard();
    let timeout_secs = metadata_timeout_secs(store, connection_id);
    let target_db = database.trim();
    if target_db.is_empty() {
        return Err(AppError::InvalidInput(
            "Database name cannot be empty".to_string(),
        ));
    }

    let conn = if let Some(cached) = session_mgr
        .get_db_metadata_session(connection_id, target_db)
        .await
    {
        cached
    } else {
        let (mut config, password) =
            resolve_connection_credentials(store, session_mgr, connection_id).await?;
        if !matches!(
            config.driver,
            crate::models::DatabaseDriver::Sqlite | crate::models::DatabaseDriver::Duckdb
        ) {
            config.database = target_db.to_string();
        }
        let created = SessionManager::create_connection(&config, password.as_deref()).await?;
        session_mgr
            .cache_db_metadata_session(connection_id, target_db, created.clone())
            .await;
        created
    };

    let tree = match run_with_timeout(&*conn, timeout_secs, conn.fetch_schema_tree()).await {
        Ok(t) => t,
        Err(e) => {
            // Reconnect once if cached sub-connection went stale
            let (mut config, password) =
                resolve_connection_credentials(store, session_mgr, connection_id).await?;
            if !matches!(
                config.driver,
                crate::models::DatabaseDriver::Sqlite | crate::models::DatabaseDriver::Duckdb
            ) {
                config.database = target_db.to_string();
            }
            let fresh = SessionManager::create_connection(&config, password.as_deref())
                .await
                .map_err(|_| e)?;
            session_mgr
                .cache_db_metadata_session(connection_id, target_db, fresh.clone())
                .await;
            run_with_timeout(&*fresh, timeout_secs, fresh.fetch_schema_tree()).await?
        }
    };

    if let Some(db_node) = tree.into_iter().find(|n| n.name == target_db) {
        return Ok(db_node.children);
    }
    Ok(vec![])
}

pub async fn get_object_ddl_impl(
    store: &ConnectionStore,
    session_mgr: &SessionManager,
    connection_id: &str,
    schema: Option<&str>,
    object_name: &str,
    object_type: &str,
) -> Result<String, AppError> {
    get_object_ddl_for_db_impl(
        store,
        session_mgr,
        connection_id,
        schema,
        object_name,
        object_type,
        None,
    )
    .await
}

pub async fn get_object_ddl_for_db_impl(
    store: &ConnectionStore,
    session_mgr: &SessionManager,
    connection_id: &str,
    schema: Option<&str>,
    object_name: &str,
    object_type: &str,
    database: Option<&str>,
) -> Result<String, AppError> {
    get_object_ddl_for_db_with_identity_impl(
        store,
        session_mgr,
        connection_id,
        schema,
        object_name,
        object_type,
        database,
        None,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn get_object_ddl_for_db_with_identity_impl(
    store: &ConnectionStore,
    session_mgr: &SessionManager,
    connection_id: &str,
    schema: Option<&str>,
    object_name: &str,
    object_type: &str,
    database: Option<&str>,
    identity_args: Option<&str>,
) -> Result<String, AppError> {
    let _op_guard = session_mgr.begin_activity_guard();
    let timeout_secs = metadata_timeout_secs(store, connection_id);
    let target_db = database.map(str::trim).filter(|d| !d.is_empty());
    if let Some(db) = target_db {
        if let Some(conn) = session_mgr.get_db_metadata_session(connection_id, db).await {
            if let Ok(ddl) = run_with_timeout(
                &*conn,
                timeout_secs,
                conn.get_object_ddl_with_identity(schema, object_name, object_type, identity_args),
            )
            .await
            {
                return Ok(ddl);
            }
        }
        let (mut config, password) =
            resolve_connection_credentials(store, session_mgr, connection_id).await?;
        if !matches!(
            config.driver,
            crate::models::DatabaseDriver::Sqlite | crate::models::DatabaseDriver::Duckdb
        ) {
            config.database = db.to_string();
        }
        let conn = SessionManager::create_connection(&config, password.as_deref()).await?;
        session_mgr
            .cache_db_metadata_session(connection_id, db, conn.clone())
            .await;
        return run_with_timeout(
            &*conn,
            timeout_secs,
            conn.get_object_ddl_with_identity(schema, object_name, object_type, identity_args),
        )
        .await;
    }

    if let Some(conn) = session_mgr.get_connection_session(connection_id).await {
        if let Ok(ddl) = run_with_timeout(
            &*conn,
            timeout_secs,
            conn.get_object_ddl_with_identity(schema, object_name, object_type, identity_args),
        )
        .await
        {
            return Ok(ddl);
        }
    }
    let (config, password) =
        resolve_connection_credentials(store, session_mgr, connection_id).await?;
    let conn = SessionManager::create_connection(&config, password.as_deref()).await?;
    run_with_timeout(
        &*conn,
        timeout_secs,
        conn.get_object_ddl_with_identity(schema, object_name, object_type, identity_args),
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn get_routine_parameters_impl(
    store: &ConnectionStore,
    session_mgr: &SessionManager,
    connection_id: &str,
    schema: Option<&str>,
    name: &str,
    routine_type: &str,
    identity_args: Option<&str>,
    database: Option<&str>,
) -> Result<Vec<RoutineParameter>, AppError> {
    let _op_guard = session_mgr.begin_activity_guard();
    let timeout_secs = metadata_timeout_secs(store, connection_id);
    let target_db = database.map(str::trim).filter(|d| !d.is_empty());
    if let Some(db) = target_db {
        if let Some(conn) = session_mgr.get_db_metadata_session(connection_id, db).await {
            if let Ok(params) = run_with_timeout(
                &*conn,
                timeout_secs,
                conn.get_routine_parameters(schema, name, routine_type, identity_args),
            )
            .await
            {
                return Ok(params);
            }
        }
        let (mut config, password) =
            resolve_connection_credentials(store, session_mgr, connection_id).await?;
        if !matches!(
            config.driver,
            crate::models::DatabaseDriver::Sqlite | crate::models::DatabaseDriver::Duckdb
        ) {
            config.database = db.to_string();
        }
        let conn = SessionManager::create_connection(&config, password.as_deref()).await?;
        session_mgr
            .cache_db_metadata_session(connection_id, db, conn.clone())
            .await;
        return run_with_timeout(
            &*conn,
            timeout_secs,
            conn.get_routine_parameters(schema, name, routine_type, identity_args),
        )
        .await;
    }

    if let Some(conn) = session_mgr.get_connection_session(connection_id).await {
        if let Ok(params) = run_with_timeout(
            &*conn,
            timeout_secs,
            conn.get_routine_parameters(schema, name, routine_type, identity_args),
        )
        .await
        {
            return Ok(params);
        }
    }
    let (config, password) =
        resolve_connection_credentials(store, session_mgr, connection_id).await?;
    let conn = SessionManager::create_connection(&config, password.as_deref()).await?;
    run_with_timeout(
        &*conn,
        timeout_secs,
        conn.get_routine_parameters(schema, name, routine_type, identity_args),
    )
    .await
}

/// Executes a read-only metadata query (e.g. pg_catalog / information_schema / PRAGMA)
/// reusing an already-open session for `connection_id` before falling back to a new connection.
pub async fn execute_metadata_query_impl(
    store: &ConnectionStore,
    session_mgr: &SessionManager,
    connection_id: &str,
    sql: &str,
) -> Result<QueryResult, AppError> {
    execute_metadata_query_for_db_impl(store, session_mgr, connection_id, sql, None).await
}

pub async fn execute_metadata_query_for_db_impl(
    store: &ConnectionStore,
    session_mgr: &SessionManager,
    connection_id: &str,
    sql: &str,
    database: Option<&str>,
) -> Result<QueryResult, AppError> {
    let _op_guard = session_mgr.begin_activity_guard();
    let timeout_secs = metadata_timeout_secs(store, connection_id);
    let dialect = store
        .get(connection_id)
        .ok()
        .flatten()
        .map(|cfg| crate::drivers::SqlDialect::from(cfg.driver));
    let is_blocked = match dialect {
        Some(d) => crate::drivers::is_read_only_blocked_sql_for_dialect(sql, d),
        None => crate::drivers::is_read_only_blocked_sql(sql),
    };
    if is_blocked {
        return Err(AppError::InvalidInput(
            "execute_metadata_query only permits read-only metadata queries.".to_string(),
        ));
    }

    let target_db = database.map(str::trim).filter(|d| !d.is_empty());
    let mut res = if let Some(db) = target_db {
        if let Some(conn) = session_mgr.get_db_metadata_session(connection_id, db).await {
            if let Ok(res) = run_with_timeout(&*conn, timeout_secs, conn.execute_query(sql)).await {
                let mut res = res;
                enforce_query_result_cap(&mut res, DEFAULT_QUERY_ROW_CAP, DEFAULT_QUERY_BYTE_CAP);
                return Ok(res);
            }
        }
        let (mut config, password) =
            resolve_connection_credentials(store, session_mgr, connection_id).await?;
        if !matches!(
            config.driver,
            crate::models::DatabaseDriver::Sqlite | crate::models::DatabaseDriver::Duckdb
        ) {
            config.database = db.to_string();
        }
        let conn = SessionManager::create_connection(&config, password.as_deref()).await?;
        session_mgr
            .cache_db_metadata_session(connection_id, db, conn.clone())
            .await;
        run_with_timeout(&*conn, timeout_secs, conn.execute_query(sql)).await?
    } else if let Some(conn) = session_mgr.get_connection_session(connection_id).await {
        if let Ok(res) = run_with_timeout(&*conn, timeout_secs, conn.execute_query(sql)).await {
            let mut res = res;
            enforce_query_result_cap(&mut res, DEFAULT_QUERY_ROW_CAP, DEFAULT_QUERY_BYTE_CAP);
            return Ok(res);
        }
        session_mgr.evict_metadata_session(connection_id).await;
        let (config, password) =
            resolve_connection_credentials(store, session_mgr, connection_id).await?;
        let conn = SessionManager::create_connection(&config, password.as_deref()).await?;
        session_mgr
            .cache_metadata_session(connection_id, conn.clone())
            .await;
        run_with_timeout(&*conn, timeout_secs, conn.execute_query(sql)).await?
    } else {
        let (config, password) =
            resolve_connection_credentials(store, session_mgr, connection_id).await?;
        let conn = SessionManager::create_connection(&config, password.as_deref()).await?;
        session_mgr
            .cache_metadata_session(connection_id, conn.clone())
            .await;
        run_with_timeout(&*conn, timeout_secs, conn.execute_query(sql)).await?
    };

    enforce_query_result_cap(&mut res, DEFAULT_QUERY_ROW_CAP, DEFAULT_QUERY_BYTE_CAP);
    Ok(res)
}
