# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| 0.1.x   | Yes       |

## Reporting a Vulnerability

If you discover a security vulnerability in DataCore Community, please report it responsibly by opening a private security advisory on GitHub ([Security Advisories](https://github.com/chanchai9666/DataCore-Community/security/advisories/new)) rather than filing a public issue in [chanchai9666/DataCore-Community](https://github.com/chanchai9666/DataCore-Community).

Please include:
- A clear description of the vulnerability and potential impact
- Steps to reproduce or a minimal proof of concept
- Affected version or commit hash

We aim to acknowledge reports within 48 hours and provide a remediation timeline once verified.

## Security Architecture Notes

- **Local Credential Vault (`~/.datacore-community/vault.enc`)**:
  - **DCV1:** AES-256-GCM encryption with a machine-bound key stored in `~/.datacore-community/.vault.key` (`0600` POSIX permissions). Protects against casual plaintext exposure on disk, but is not resistant to local attackers with user-level access on the same machine.
- **Trust-Boundary Guards**:
  - **Path Guard (`path_guard.rs`):** Rejects symlinks (`O_NOFOLLOW`), path traversal, and access to sensitive local directories including `~/.datacore-community/` during import/export file operations.
  - **SQL Import Security Scanner (`scan_sql_import_security`):** Scans `.sql` files before import for potentially dangerous statements and flags them for user review.
  - **CSV Formula Neutralization (`csvFormula.ts`):** Neutralizes leading formula characters (`=`, `+`, `-`, `@`, `\t`, `\r`) when exporting tabular data to CSV.
- **Read-Only Mode**:
  - Enforces server/driver read-only sessions where supported and blocks multi-statement writes, CTE writes, `SELECT ... INTO`, and mode-altering administrative statements (`PRAGMA`, `EXEC`, `CALL`, `COPY`, `ATTACH`, `DETACH`).
- **In-Transit TLS**:
  - Network connections support TLS modes (`disable`, `prefer`, `require`, `verify-ca`, `verify-full`) using `rustls` (TLS 1.2 / 1.3).
- **Local Query History (`localStorage`)**:
  - `queryHistoryStore` redacts SQL passwords and `PRAGMA key`/`rekey` secrets via `redactSensitiveSql` before persisting to WebView `localStorage`; non-credential query literals (e.g., `WHERE` filter values) are stored as plaintext in local history.

## Known Dependency Alerts (Accepted Risk / Upstream-Blocked)

- **`glib` (`0.18.5` < `0.20.0`, Cargo):** Pulled transitively by GTK bindings (`wry` / `tao`). DataCore Community targets **macOS Apple Silicon** exclusively (`src-tauri/tauri.conf.json`) and does not ship Linux/GTK binaries; Dependabot cannot auto-resolve without a breaking major bump in Tauri's upstream `wry` dependency.
- **`minimatch` (`9.0.9` < `11.0.1`, npm — `GHSA-g3hv-75wg-m249`, `GHSA-c859-jr93-m5j4`):** Pulled transitively into production `dependencies` via `@glideapps/glide-data-grid -> @linaria/*` (not a direct runtime call from DataCore Community). Both advisories are moderate ReDoS issues in glob matching; `minimatch` is only referenced inside `@linaria/*` build/CSS tooling and is never executed against untrusted user input at runtime.
