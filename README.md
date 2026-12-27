# DataCore Community

Open-source native desktop database manager for **macOS Apple Silicon** (MIT License), built with **Tauri 2**, **Rust**, **React 18**, and **TypeScript**.

## Supported Database Engines

Connect to and manage **6 database engines**:

- **PostgreSQL**
- **MySQL**
- **MariaDB**
- **SQLite** (local file and `:memory:`)
- **DuckDB**
- **Microsoft SQL Server (MSSQL)**

## Features

- **Connection & Session Management:** Dedicated database session per query tab, Read-Only mode, Idle Auto-Disconnect, connection folders, and Local Encrypted Vault (`~/.datacore-community/vault.enc`, AES-256-GCM, `0600` permissions).
- **SQL Editor (CodeMirror 6):** Dialect-aware syntax highlighting, schema-aware autocomplete/hover/diagnostics, SQL formatter, vertical/horizontal split panes, multi-result subtabs, basic `EXPLAIN` execution plan drawer, `BEGIN`/`COMMIT`/`ROLLBACK` transactions, query history, snippets, and saved queries.
- **Data Grid:** Virtualized HTML5 Canvas grid, Offset / Keyset / Lazy All pagination, multi-column sort, column filter bar, Cell Detail Drawer (`JsonTreeView` & `RecordFormView`), Add/Delete rows, Staging Mode & Auto-Commit, and clipboard copy.
- **Object Browser & Table Structure:** Tree view for databases, schemas, tables, views, routines, and triggers; Table List view; Table Structure Editor (Columns, Indexes, Foreign Keys, Constraints, Triggers, SQL Preview).
- **Import & Export:** Streaming `.csv`, `.tsv`, `.json`, and `.sql` import/export with CSV formula neutralization, `path_guard` protection, and SQL import security scanning.
- **UI & Accessibility:** English and Thai localization, 5 themes (Light, Dark, Warm Paper, Midnight Cassette, Terracotta Zine), and Command Palette (`⌘K` / `⌘P`).

## Development & Testing

Requirements: macOS Apple Silicon, Xcode Command Line Tools, Node.js, `pnpm`, and Rust toolchain (`rustc` / `cargo`).

```bash
make install          # Install frontend dependencies (pnpm)
make dev              # Run Tauri desktop app in dev mode
make dev-web          # Run Vite dev server only (port 1420)
make test             # Run Rust + Vitest tests
make check            # Run cargo check + pnpm build + tsc test check
make lint             # Run cargo clippy
make verify-community # Run zero-leak + cargo fmt --check + lint + check + test
```

## Syncing Upstream Updates

Pull compatible upstream updates from the configured upstream repository into Community Edition:

```bash
make sync-pro         # or: pnpm sync:pro
pnpm verify:zero-leak # Verify 0 excluded paths and 0 forbidden symbols
```

## License

[MIT License](./LICENSE) · Repository: [chanchai9666/DataCore-Community](https://github.com/chanchai9666/DataCore-Community) · Security Policy: [SECURITY.md](./SECURITY.md)
