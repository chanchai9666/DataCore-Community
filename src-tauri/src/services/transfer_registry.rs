use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use crate::drivers::DatabaseConnection;

/// Represents an active transfer job in the registry, holding both the
/// cooperative cancellation flag and one or more database connection handles
/// (e.g., both source and target for cross-DB transfers) so cancellation can
/// interrupt in-flight server queries on every participating connection.
#[derive(Clone)]
pub struct TransferJob {
    pub cancelled: Arc<AtomicBool>,
    pub conns: Vec<Arc<dyn DatabaseConnection>>,
}

/// RAII guard that automatically removes a job from `TRANSFER_JOB_REGISTRY` when dropped,
/// preventing connection/SSH-tunnel leaks on early errors, cancellations, or panics.
pub struct TransferJobGuard {
    job_id: Option<String>,
}

impl TransferJobGuard {
    pub fn new(job_id: Option<String>) -> Self {
        Self { job_id }
    }
}

impl Drop for TransferJobGuard {
    fn drop(&mut self) {
        if let Some(ref jid) = self.job_id {
            remove_cancellation_token(jid);
        }
    }
}

static TRANSFER_JOB_REGISTRY: OnceLock<Mutex<HashMap<String, TransferJob>>> = OnceLock::new();

fn get_registry() -> &'static Mutex<HashMap<String, TransferJob>> {
    TRANSFER_JOB_REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

fn lock_registry() -> std::sync::MutexGuard<'static, HashMap<String, TransferJob>> {
    get_registry().lock().unwrap_or_else(|e| e.into_inner())
}

/// Registers a cancellation token without a connection handle (legacy / unit-test helper).
pub fn register_cancellation_token(job_id: &str) -> Arc<AtomicBool> {
    let mut map = lock_registry();
    let token = Arc::new(AtomicBool::new(false));
    map.insert(
        job_id.to_string(),
        TransferJob {
            cancelled: token.clone(),
            conns: Vec::new(),
        },
    );
    token
}

/// Registers a transfer job with a single database connection handle so server-side
/// cancellation (`conn.cancel().await`) can be triggered immediately.
pub fn register_transfer_job(job_id: &str, conn: Arc<dyn DatabaseConnection>) -> Arc<AtomicBool> {
    register_transfer_job_multi(job_id, vec![conn])
}

/// Registers a transfer job with multiple database connection handles (such as both
/// source and target connections for cross-DB transfers) so cancellation interrupts all of them.
pub fn register_transfer_job_multi(
    job_id: &str,
    conns: Vec<Arc<dyn DatabaseConnection>>,
) -> Arc<AtomicBool> {
    let mut map = lock_registry();
    let token = Arc::new(AtomicBool::new(false));
    map.insert(
        job_id.to_string(),
        TransferJob {
            cancelled: token.clone(),
            conns,
        },
    );
    token
}

/// Appends an additional connection handle to an already-registered transfer job.
/// Returns `true` if the job existed in the registry.
pub fn add_transfer_job_connection(job_id: &str, conn: Arc<dyn DatabaseConnection>) -> bool {
    let mut map = lock_registry();
    if let Some(job) = map.get_mut(job_id) {
        job.conns.push(conn);
        true
    } else {
        false
    }
}

/// Returns whether `job_id` is currently present in the registry (useful for leak verification).
pub fn has_transfer_job(job_id: &str) -> bool {
    let map = lock_registry();
    map.contains_key(job_id)
}

/// Sets the cooperative cancellation flag synchronously.
/// Returns `true` if the job was found in the registry.
pub fn trigger_cancellation(job_id: &str) -> bool {
    let map = lock_registry();
    if let Some(job) = map.get(job_id) {
        job.cancelled.store(true, Ordering::SeqCst);
        true
    } else {
        false
    }
}

/// Sets the cancellation flag and, for every connection handle registered for
/// `job_id`, calls `conn.cancel().await` concurrently without holding the
/// registry lock across await points.
pub async fn cancel_transfer_job(job_id: &str) -> bool {
    let conns_to_cancel = {
        let map = lock_registry();
        if let Some(job) = map.get(job_id) {
            job.cancelled.store(true, Ordering::SeqCst);
            job.conns.clone()
        } else {
            return false;
        }
    };

    if !conns_to_cancel.is_empty() {
        let futs = conns_to_cancel.iter().map(|conn| conn.cancel());
        let _ = futures::future::join_all(futs).await;
    }
    true
}

/// Returns whether `job_id` has been marked cancelled.
pub fn is_transfer_cancelled(job_id: &str) -> bool {
    let map = lock_registry();
    if let Some(job) = map.get(job_id) {
        job.cancelled.load(Ordering::SeqCst)
    } else {
        false
    }
}

/// Removes `job_id` from the registry once the transfer completes or aborts.
pub fn remove_cancellation_token(job_id: &str) {
    let mut map = lock_registry();
    map.remove(job_id);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn be002_recovers_from_poisoned_registry_mutex() {
        let job_id = "poison-recovery-test-job";
        let _ = std::thread::spawn(|| {
            let _guard = get_registry().lock().unwrap();
            panic!("intentional poison");
        })
        .join();

        let token = register_cancellation_token(job_id);
        assert!(has_transfer_job(job_id));
        assert!(!is_transfer_cancelled(job_id));
        assert!(trigger_cancellation(job_id));
        assert!(token.load(Ordering::SeqCst));
        assert!(is_transfer_cancelled(job_id));
        remove_cancellation_token(job_id);
        assert!(!has_transfer_job(job_id));
    }
}
