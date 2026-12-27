# DataCore — สเปคสถาปัตยกรรมและระบบหลัก

เอกสารฉบับนี้สรุปสถาปัตยกรรมและขอบเขตความสามารถปัจจุบันของ **DataCore** (macOS Apple Silicon, Tauri 2 + Rust + React 18 + TypeScript) โดยไม่เก็บ changelog ราย issue — ใช้ GitHub Issues และ Git history เป็นบันทึกการเปลี่ยนแปลงแทน

---

## 1. ภาพรวมโปรเจกต์และเป้าหมาย

- **แพลตฟอร์ม:** Desktop App สำหรับ macOS Apple Silicon (ARM64) สร้างด้วย **Tauri 2**
- **หลักการออกแบบ:** High-density Classic Desktop DB Client — Sidebar (Object Browser) + Dockable Multi-Tab Workspace + Data Grid + SQL Editor
- **ภาษา UI:** รองรับภาษาอังกฤษ (`src/locales/en.json`) และภาษาไทย (`src/locales/th.json`) พร้อมทดสอบ key parity อัตโนมัติ

---

## 2. Drivers ที่รองรับและความเข้ากันได้

รองรับ 5 เอนจินผ่าน trait `DatabaseConnection` (`src-tauri/src/drivers/`):

| Driver | Backend Crate | หมายเหตุสำคัญ |
|---|---|---|
| **SQLite** | `rusqlite` | Local file, `InterruptHandle` ยกเลิก query, PRAGMA manager |
| **DuckDB** | `duckdb` | Analytical embedded DB, `rowid` + optimistic check |
| **PostgreSQL** | `sqlx` (`postgres`) | Multi-database/schema, `pg_cancel_backend(pid)`, SSL/mTLS |
| **MySQL / MariaDB** | `sqlx` (`mysql`) | Server-level / DB-level browse, `KILL QUERY <id>`, SSL/mTLS, ถอดรหัส `*_bin` collation เป็น `Text` |
| **MSSQL** | `tiberius` | Multi-database/schema, query cancellation, `IDENTITY_INSERT` |

- **Server Version Detection & Legacy Compatibility:** ตรวจจับเวอร์ชันและ Capability Profile อัตโนมัติเมื่อ connect พร้อม Graceful Degradation, Preset Override และ Charset Fallback — ดูรายละเอียดใน [legacy-db-compatibility.md](designs/legacy-db-compatibility.md)

---

## 3. สถาปัตยกรรม Backend (Rust / `src-tauri/`)

- **โครงสร้างเลเยอร์:** `commands/` (Tauri IPC handlers) → `drivers/` (DB abstraction) → `services/` (vault, transfer) & `session/`
- **IPC Registry (`src-tauri/src/lib.rs`):**
  - ลงทะเบียนทุก IPC command ใน macro `define_ipc_commands!` (single source of truth ของ `ALL_IPC_COMMANDS`, 45 Community IPC commands)
- **การจัดการ Connection & Session:**
  - **Metadata Pool:** แยกจาก Query Editor เพื่อดึง schema tree และ metadata โดยไม่รบกวน transaction ของผู้ใช้
  - **Dedicated Tab Session:** 1 แท็บต่อ 1 session รองรับ Manual Transaction (`Auto-Commit`, `COMMIT`, `ROLLBACK`)
- **Data Contract & Query Execution:**
  - ส่งข้อมูลผ่าน `QueryResult` (`columns: Vec<ColumnMeta>`, `rows: Vec<Vec<CellValue>>`, `execution_time_ms`, `rows_affected`)
  - `CellValue` แยกชนิดชัดเจน (`Null`, `Text`, `Integer`, `Float`, `Boolean`, `Json`, `Bytes`)
  - TypeScript bindings ใน `src/types/bindings.ts` generate จาก Rust ด้วย `specta` (`pnpm bindings`)
- **Streaming & Transfer:**
  - นำเข้า/ส่งออก (CSV, TSV, JSON, SQL) แบบ streaming พร้อมตัวจำกัดขนาด payload, path guard (`O_NOFOLLOW`, ป้องกัน traversal), `scan_sql_import_security`, `csvFormula.ts` และ cancellation token

---

## 4. สถาปัตยกรรม Frontend (React 18 + TypeScript / `src/`)

- **IPC Layer:** เรียก Tauri IPC ผ่าน wrapper ใน `src/api/*.ts` เท่านั้น
- **State Management:** ใช้ **Zustand** (`src/stores/*`) เป็นหลัก (Connections, Tabs, Schema cache, Settings, Security/Lock, Query history & snippets)
- **UI & Components หลัก:**
  - **Docking & Tabs:** `DockLayout` รองรับ split pane, pin tab, tab switcher
  - **Object Browser:** `react-arborist` แสดงต้นไม้ Connection → Database → Schema → Table/View/Routine/Trigger พร้อม quick filter และ context menu (รวม New / Execute / Edit / Drop Stored Procedure พร้อม `get_routine_parameters` และ `identity_args` สำหรับ PostgreSQL overloaded routines)
  - **SQL Editor:** CodeMirror 6 + `@codemirror/lang-sql` (autocomplete จาก schema cache, `sql-formatter`, Basic `EXPLAIN`, รองรับ `DELIMITER` / `BEGIN...END` และแสดง multiple result sets ผ่าน `QueryResult.extra_results`)
  - **Data Grid:** Glide Data Grid (virtual scrolling, server-side pagination/filter/sort, Cell Detail Drawer, Record Form View, Staging Mode & Auto-Commit)
  - **Styling & A11y:** Tailwind CSS + Radix UI + semantic theme tokens (`warm-paper`, dark/light themes)

---

## 5. ความปลอดภัย (Security Summary)

- **Encrypted Vault:** เก็บรหัสผ่าน DB ใน `~/.datacore-community/vault.enc` (AES-256-GCM, 0600) รูปแบบ `DCV1` (machine-bound)
- **Trust-Boundary Guards:** `path_guard.rs` (`O_NOFOLLOW`, ป้องกัน path traversal), `scan_sql_import_security`, `csvFormula.ts`, และ Read-Only mode
- **รายละเอียดฉบับเต็ม:** ดูที่ [SECURITY.md](../SECURITY.md)

---

## 6. ความสามารถหลัก (Feature Summary)

- Connection Manager (Folders, Duplicate, TLS/SSL)
- Object Browser, Table List View (List / Grid), Table Structure Editor (Columns, Indexes, Foreign Keys, Constraints, Triggers, SQL Preview)
- Query Editor (Multi-tab, Split Panes, Saved Queries, History, Snippets, Basic `EXPLAIN`, `BEGIN`/`COMMIT`/`ROLLBACK`)
- Data Grid (Cell Detail Drawer, Record Form View, Staging Mode & Auto-Commit, Filter Builder, Multi-Column Sort, Offset/Keyset/Lazy All Pagination)
- Data Transfer (CSV/TSV/JSON/SQL Import & Export with `csvFormula.ts` & `scan_sql_import_security`)

---

## 7. เอกสารอ้างอิง

- **Design Spec ที่ใช้งานอยู่:** [SITEMAP.md](designs/SITEMAP.md) · [legacy-db-compatibility.md](designs/legacy-db-compatibility.md)
- **การติดตามงาน:** ใช้ GitHub Issues ของ repo `chanchai9666/DataCore-Community` เป็นแหล่งติดตามงานหลัก
