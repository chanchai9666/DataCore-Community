# Agent Instructions for DataCore

## Language & Communication
- **ภาษาที่ใช้สื่อสาร:** สื่อสารด้วยภาษาไทยเป็นหลักเสมอ
- **Implementation Plan และ Walkthrough:** เขียนเป็นภาษาไทยเป็นหลัก (อนุญาตให้ใช้ภาษาอังกฤษ ศัพท์เทคนิค โค้ด คำสั่ง shell หรือชื่อไฟล์/สัญลักษณ์ได้ตามความเหมาะสม)
- **การใช้ภาษาอังกฤษ/ทับศัพท์:** อนุญาตให้ใช้ภาษาอังกฤษ ศัพท์เทคนิค โค้ด คำสั่ง shell ชื่อไฟล์ หรือคำทับศัพท์ได้หากจำเป็น เพื่อความถูกต้องและเข้าใจง่ายทางเทคนิค

## Development Workflow (ข้อปฏิบัติในการพัฒนา)
ทุกครั้งที่มีการเพิ่มฟีเจอร์ใหม่หรือแก้ไขโค้ด ให้ปฏิบัติตามลำดับนี้:
0. **เรียกใช้ skill `ponytail` เสมอ:** ทุกครั้งที่เพิ่มฟีเจอร์หรือแก้ไขโค้ด ให้โหลดและปฏิบัติตาม skill `ponytail` (ระดับ `full` เป็นค่าเริ่มต้น — เลือกการแก้ไขที่เล็กที่สุดแต่ครบถ้วน ไม่เพิ่มโค้ดหรือ abstraction ที่ไม่จำเป็น และห้ามตัด security, validation หรือ error handling)
1. **เปิด GitHub Issue ก่อนเริ่มงาน:** `gh issue create` ระบุหัวข้อ ขอบเขตงาน และรายละเอียดให้ชัดเจน
2. **อัปเดตเอกสารสเปคเมื่อจำเป็น:** แก้ `docs/db-manager-plan.md` เฉพาะเมื่อมีการเปลี่ยนสถาปัตยกรรม, IPC contract, หรือฟีเจอร์หลัก (ไม่ต้องต่อท้าย changelog ราย issue — ใช้ GitHub Issues และ commit history เป็น ledger แทน)
3. **พัฒนาแบบ TDD + ทดสอบ:** เขียน automated test ครอบคลุม แล้วรัน `make test` และ `make check` ให้ผ่าน 100%; ถ้าแตะ Rust ให้รัน `cargo fmt --manifest-path src-tauri/Cargo.toml` ด้วย เพราะ CI บังคับ `cargo fmt --check`
4. **Commit / ปิด issue / push:** ระบุ `closes #<n>` ใน commit message, ปิดด้วย `gh issue close <n> --comment "..."` สรุปงาน + commit hash, แล้ว push ขึ้น remote branch

## Architecture (Tauri 2 Desktop App)
- **สอง runtime ที่ต้องสอดคล้องกัน:** Frontend React 18 + TypeScript (`src/`) คุยกับ Backend ผ่าน Tauri IPC เท่านั้น — wrapper อยู่ที่ `src/api/*.ts`; Backend Rust (`src-tauri/`) แบ่งเป็น `commands/` (IPC handlers) → `drivers/` → `services/`, `session/`
- **เพิ่ม IPC command:** ต้องลงทะเบียนชื่อใน macro `define_ipc_commands!` ที่ `src-tauri/src/lib.rs` (single source of truth ของ `ALL_IPC_COMMANDS`, 45 Community IPC commands) แล้วเพิ่ม handler และ wrapper ฝั่ง `src/api/`
- **Data contract:** TypeScript ส่วนใหญ่ (`src/types/db.ts`, `dataTransfer.ts`) เขียนมือให้ตรงกับ Rust `src-tauri/src/models/`; `src/types/bindings.ts` เป็นไฟล์ **generated** จาก specta — regenerate ด้วย `pnpm bindings` (ห้ามแก้มือ)
- **Drivers ที่รองรับ:** SQLite, PostgreSQL, MySQL/MariaDB, DuckDB, MSSQL
- **State:** ใช้ Zustand เท่านั้น (`src/stores/*`); อย่าเพิ่มระบบ state อื่นสำหรับ global state
- **ความปลอดภัย:** รหัสผ่าน DB เก็บใน Local Encrypted Vault `~/.datacore-community/vault.enc` (AES-256-GCM, สิทธิ์ 0600, รูปแบบ `DCV1` ผูกกับเครื่อง) พร้อม Trust-Boundary Guards (`path_guard`, `scan_sql_import_security`, `csvFormula.ts`) และ Read-Only mode — รายละเอียดใน `SECURITY.md`
- **Repository:** `chanchai9666/DataCore-Community` (ออกแบบสำหรับ macOS Apple Silicon เป็นหลัก)

## Commands
ใช้ **pnpm** เสมอ (ไม่ใช่ npm/yarn) และ `make` เป็นจุดเริ่มต้นสำหรับงานทั่วไป:
- `make dev` — รันแอป desktop (Tauri) | `make dev-web` — รันเฉพาะ Vite dev server
- `make test` — Rust + Vitest (ไม่รวม Playwright และ real-DB integration)
- `make test-backend` / `make test-frontend` — รันแยกฝั่ง
- `make check` — `cargo check` + `pnpm build` (tsc + vite build) + `tsc -p tsconfig.test.json --noEmit` (repo นี้ไม่มี ESLint/Prettier)
- `make lint` — cargo clippy `--all-targets -- -D warnings`
- `make build` — build .app/.dmg | `make clean` / `make clean-junk` — ลบ artifacts
- `pnpm bindings` — regenerate `src/types/bindings.ts` (รันจาก root)

**รันเทสเฉพาะ (ประหยัดเวลามาก):**
- Front ไฟล์เดียว: `pnpm test src/stores/tabStore.test.ts`
- Front ตามชื่อเทส: `pnpm test -t "ชื่อเทส"`
- Back: `cargo test --manifest-path src-tauri/Cargo.toml <ชื่อเทส>`

**ชั้นของเทส (อย่าสับสน):**
- **Vitest (jsdom):** colocated `src/**/*.test.ts(x)` + workflow ใหญ่ที่ `tests/e2e/workflow.test.tsx` (mock IPC เอง) — รันด้วย `pnpm test`
- **Playwright:** `tests/playwright/*.spec.ts` รันด้วย `pnpm test:e2e`; config สตาร์ท `pnpm dev` บน port 1420 เอง และ inject Tauri mock จาก `tests/playwright/tauri-mock.ts` (ไม่ใช้ Rust backend) — ต้อง `pnpm exec playwright install chromium` ครั้งแรก
- **Real-DB integration:** `src-tauri/tests/real_db_integration.rs` จะ **skip เงียบ ๆ** ถ้าไม่ได้ตั้ง `DATACORE_TEST_{PG,MYSQL,MSSQL}_*` — อย่านับว่าผ่านจริงถ้าไม่ได้ตั้ง env
- `src-tauri/tests/real_db_e2e.rs` ใช้ SQLite ชั่วคราว จึงรันใน `cargo test` ปกติ

## Gotchas
- **Vite dev server ต้องใช้ port 1420 เท่านั้น** (`strictPort: true` ตามที่ Tauri กำหนด) — อย่าเปลี่ยน port
- `pnpm test` ไม่รันฝั่ง Rust; แก้ Rust ต้อง verify ด้วย `cargo test --manifest-path src-tauri/Cargo.toml` เอง
- เพิ่มข้อความ UI ต้องใส่ทั้ง `src/locales/en.json` และ `th.json` พร้อม interpolation variables ให้ตรงกัน — `src/test/i18nParity.test.ts` บังคับ key parity และห้ามค่าว่าง
- อย่าแก้ไฟล์ generated: `src-tauri/gen/` (Tauri) และ `src/types/bindings.ts` (specta)
- Vite ตั้งใจ ignore `src-tauri/**` เพื่อไม่ให้ HMR ปนกับ Rust — การ rebuild/restart ฝั่ง Rust เป็นหน้าที่ Tauri CLI
- ทุก IPC ผ่าน App Lock gate ที่ `src-tauri/src/lib.rs`; command ที่ต้องเรียกได้ตอนล็อกหน้าจอต้องอยู่ใน `LOCK_SCREEN_ALLOWLIST`
- ห้ามแก้ไขไฟล์ใน `.github/workflows/` (เช่น ห้ามเพิ่ม `push` หรือ `schedule` trigger) จนกว่าจะมีคำสั่งจากผู้ใช้โดยตรง — ใช้ local git hooks (`.githooks/`) ตรวจสอบแทนเพื่อประหยัดโควต้า GitHub Actions
