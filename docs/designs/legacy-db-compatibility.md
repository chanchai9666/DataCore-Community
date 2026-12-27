# Design Spec: Server Version Detection & Legacy Database Compatibility

- **GitHub Issue:** [#28](https://github.com/chanchai9666/DataCore-Community/issues/28)
- **สถานะ:** Implemented (ดำเนินการครบถ้วนและทดสอบแล้ว)
- **ขอบเขต:** Network Drivers (`MySQL / MariaDB`, `PostgreSQL`, `MSSQL`) + Connection Model + UI/UX + Tests

---

## 1. บริบทและปัญหาที่พบในโค้ดปัจจุบัน

ในการใช้งานจริงกับฐานข้อมูล production รุ่นเก่า (เช่น MySQL 4.1 / 5.x, PostgreSQL 9.x–10, Microsoft SQL Server 2008 / 2008 R2) ไดรเวอร์ของ DataCore ในปัจจุบันยังไม่มีชั้นตรวจจับเวอร์ชันและความสามารถของเซิร์ฟเวอร์ (Version & Capability Detection) จึงยิง SQL, Catalog Query และค่า Connection Handshake แบบสมมติว่าเซิร์ฟเวอร์เป็นรุ่นใหม่ทั้งหมด ทำให้เกิด error ทันทีในหลายจุด:

| Engine | จุดที่พบในโค้ดปัจจุบัน | สาเหตุที่พังบนเวอร์ชันเก่า |
| :--- | :--- | :--- |
| **MySQL / MariaDB** | `src-tauri/src/drivers/mysql.rs` | 1. `sqlx 0.9` ส่ง charset `utf8mb4` ตอน connect ซึ่งไม่รองรับบน MySQL `< 5.5.3`<br>2. Query schema tree, columns และ row count ยิงเข้า `information_schema.TABLES/COLUMNS/ROUTINES/TRIGGERS` ตรง ๆ (ไม่มีใน MySQL 4.1 และบางตาราง/คอลัมน์เพิ่งมีใน 5.0/5.1)<br>3. อ้างอิง `performance_schema` / `sys` ใน filter |
| **PostgreSQL** | `src-tauri/src/drivers/postgres.rs` | 1. Query `pg_catalog.pg_proc` ใช้ `p.prokind IN ('f', 'p')` ซึ่งคอลัมน์ `prokind` เพิ่งมีใน **PG 11** (พังบน PG 9.x–10)<br>2. Filter `c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')` — `'p'` (partitioned table) เพิ่งมีใน PG 10 และ `'m'` (materialized view) เพิ่งมีใน PG 9.3 |
| **MSSQL** | `src-tauri/src/drivers/mssql.rs` | 1. Pagination ใช้ `OFFSET ... FETCH NEXT ... ROWS ONLY` ซึ่งเพิ่งมีใน **SQL Server 2012** (พังบน 2008 / 2008 R2)<br>2. Schema tree query ยิงเข้า `sys.sequences` ซึ่งเพิ่งมีใน **SQL Server 2012** |

---

## 2. ขอบเขตและเวอร์ชันต่ำสุด (Minimum Version Floor)

วางสถาปัตยกรรมกลาง **Server Version & Capability Profile** ให้ครอบคลุม Network Drivers ทั้ง 3 กลุ่มพร้อมกัน:

1. **MySQL 4.1+ / 5.x** และ **MariaDB 5.5+** *(ไม่รวม MySQL 4.0 pre-4.1 protocol)*
2. **PostgreSQL 9.x+** (แยก profile ระหว่าง `9.4–10` กับ `11+`)
3. **Microsoft SQL Server 2008 / 2008 R2+** (แยก profile ระหว่าง `2008 / 2008 R2` กับ `2012+`)

### หลักการ Graceful Degradation (Core-first)
- **ฟีเจอร์หลักต้องทำงานได้ครบ:** Connect, Browse Databases/Tables/Views/Columns/Indexes, รัน SQL, ดู/แก้ไข/Filter/Sort ข้อมูล และ Export ข้อมูล ต้องทำงานได้ผ่าน SQL fallback ตามความสามารถของเซิร์ฟเวอร์
- **ฟีเจอร์เสริมที่เซิร์ฟเวอร์ไม่มีจริง ๆ:** ซ่อนหรือ disable อย่างสุภาพพร้อม **Tooltip / Banner** อธิบายข้อจำกัดของเวอร์ชันเซิร์ฟเวอร์ (ไม่ปล่อยให้พังเป็น raw SQL error และไม่ซ่อนเงียบจนผู้ใช้เข้าใจผิดว่าเป็นบั๊ก)

---

## 3. สถาปัตยกรรมกลาง (Version & Capability Profile)

เพิ่มโมดูลกลางใน `src-tauri/src/drivers/capabilities.rs` (และ export type ที่จำเป็นผ่าน `models/` + `bindings.ts`):

### 3.1 โครงสร้างข้อมูลหลัก

```rust
pub enum ServerDialect {
    MySql,
    MariaDb,
    TiDb,       // หรือ proxy ที่รายงานตัวเองชัด
    Postgres,
    Mssql,
    Sqlite,
    DuckDb,
    Unknown,
}

pub struct ServerVersionInfo {
    pub dialect: ServerDialect,
    pub major: u16,
    pub minor: u16,
    pub patch: u16,
    pub raw_version: String,
    pub is_legacy: bool,
    pub probe_failed: bool, // true เมื่อ probe ถูกบล็อกหรือ parse ไม่ได้
}

pub struct ServerCapabilities {
    // Metadata & Catalog
    pub has_information_schema: bool,
    pub has_routines_and_triggers: bool, // MySQL 5.0.2+ (triggers), 5.0+ (routines)
    pub has_pg_prokind: bool,            // PG 11+
    pub has_pg_partitioned_tables: bool, // PG 10+
    pub has_mssql_sequences: bool,       // MSSQL 2012+
    // Query & Pagination
    pub has_offset_fetch: bool,          // MSSQL 2012+ (false -> ROW_NUMBER() CTE)
    pub has_explain_json: bool,          // MySQL 5.6+, MariaDB 10.1+, PG 9.0+
    // Encoding
    pub supports_utf8mb4: bool,          // MySQL 5.5.3+, MariaDB 5.5+
}
```

### 3.2 กลไก Auto-Detect ตอน Connect & Probe Failure Fallback
1. ทันทีที่เปิด connection สำเร็จ รันคำสั่ง probe น้ำหนักเบา:
   - **MySQL / MariaDB:** `SELECT VERSION()` (หรืออ่าน server version banner จาก handshake)
   - **PostgreSQL:** `SHOW server_version` (และ `server_version_num` ถ้ามี)
   - **MSSQL:** `SELECT SERVERPROPERTY('ProductVersion'), @@VERSION`
2. แปลงผลลัพธ์เป็น `ServerVersionInfo` → คำนวณ `ServerCapabilities` (หรือใช้ค่าจาก `CompatibilityPreset` หากผู้ใช้ตั้ง Manual Override ไว้)
3. **Probe Failure Fallback:** หากคำสั่ง probe ถูกบล็อก (เช่น ผ่าน Proxy / restricted permissions) หรือคืน version string ที่ parse ไม่ได้:
   - **ห้าม fail connection**
   - ตั้ง `probe_failed = true` และใช้ **Safe Fallback Capabilities** (เลือกชุดคำสั่งที่เข้ากันได้กว้างที่สุดตาม Engine เช่น `SHOW` บน MySQL หรือโหมดปลอดภัย)
   - แสดงป้ายสถานะ `Unknown version` ใน UI เพื่อให้ผู้ใช้ทำงานต่อได้หรือกดเลือก Manual Override เอง

---

## 4. Capability & SQL Fallback Matrix ราย Engine

### 4.1 MySQL 4.1 / 5.x & MariaDB 5.5+

| ช่วงเวอร์ชัน | Charset Handshake | Schema / Metadata Strategy | ข้อจำกัด / Degradation |
| :--- | :--- | :--- | :--- |
| **MySQL 4.1** | `utf8` → `latin1` (ห้ามส่ง `utf8mb4`) | ใช้ `SHOW DATABASES`, `SHOW TABLES [FROM db]`, `SHOW FULL COLUMNS FROM tbl`, `SHOW TABLE STATUS` แทน `information_schema` | ปิด Routines / Triggers / Views node ใน schema tree (หรือซ่อนพร้อม tooltip) เนื่องจากไม่มีใน 4.1 |
| **MySQL 5.0 – 5.4** | `utf8` → `latin1` | ใช้ `information_schema` ได้เฉพาะตารางที่มี (`SCHEMATA`, `TABLES`, `COLUMNS`, `ROUTINES`, `TRIGGERS` ตาม minor version); ตัด `performance_schema`/`sys` ออกจาก assumption | `EXPLAIN FORMAT=JSON` ปิดใช้งาน (ใช้ `EXPLAIN` มาตรฐานแทน) |
| **MySQL 5.5.3 – 5.7** | `utf8mb4` → `utf8` | `information_schema` เต็มรูปแบบ | รองรับครบชุดมาตรฐาน (ยกเว้นฟีเจอร์เฉพาะ 8.0+ เช่น CTE/Window) |
| **MySQL 8.0+ / MariaDB 10+** | `utf8mb4` | `information_schema` เต็มรูปแบบ | รองรับครบ |

### 4.2 PostgreSQL 9.x+

| ช่วงเวอร์ชัน | Catalog / `pg_proc` Query | `relkind` Filter | หมายเหตุ |
| :--- | :--- | :--- | :--- |
| **PG 9.4 – 10** | ใช้ `NOT p.proisagg AND NOT p.proiswindow` แทน `p.prokind` | `9.x`: `('r', 'v', 'm', 'f', 'S')`<br>`10`: เพิ่ม `'p'` | `pg_proc.prokind` เพิ่งถูกเพิ่มใน PG 11 |
| **PG 11+** | ใช้ `p.prokind IN ('f', 'p')` | `('r', 'p', 'v', 'm', 'f', 'S')` | แยก `function` กับ `procedure` ได้สมบูรณ์ |

### 4.3 Microsoft SQL Server 2008 / 2008 R2+

| ช่วงเวอร์ชัน | Pagination Strategy | Schema Tree (`sys.*`) | หมายเหตุ |
| :--- | :--- | :--- | :--- |
| **MSSQL 2008 / 2008 R2** (Major `10`) | ใช้ `ROW_NUMBER() OVER (ORDER BY <sort_or_pk_or_(SELECT NULL)>)` ครอบด้วย CTE (`WHERE __rn BETWEEN ... AND ...`) | ข้าม `sys.sequences` ใน `fetch_schema_tree` | `OFFSET ... FETCH NEXT` และ `sys.sequences` เพิ่งมีใน SQL Server 2012 (Major `11`) |
| **MSSQL 2012+** (Major `>= 11`) | ใช้ `OFFSET ... ROWS FETCH NEXT ... ROWS ONLY` | Query `sys.sequences` ได้ตามปกติ | พฤติกรรมเดิม |

---

## 5. นโยบายความปลอดภัย, TLS และ Character Encoding

### 5.1 2-Tier Security Posture
- **Tier 1 — Auto-Adapt (ปลอดภัย):** การเปลี่ยน SQL syntax, metadata catalog fallback และการเลือก connection charset (`utf8mb4` → `utf8` → `latin1`) ให้ปรับ **อัตโนมัติ** โดยไม่ต้องถามผู้ใช้
- **Tier 2 — Opt-in Only (ลดระดับความปลอดภัย):** การปิด TLS (`SSL Mode: Disabled`) หรือยอมรับ auth แบบเก่า ต้องให้ผู้ใช้เลือกเปิดเอง **ต่อ connection** ในตั้งค่า พร้อมแสดงคำเตือนความปลอดภัยชัดเจน (ห้ามแอบ downgrade อัตโนมัติ)

### 5.2 Driver & Handshake (คง `sqlx 0.9` — ไม่เพิ่ม Driver Crate ที่สอง)
- ใช้ `sqlx 0.9` ตัวเดิมร่วมกับ **Connect-time Charset Fallback**: ลอง connect ด้วย charset ที่เหมาะสม (หรือค่าจาก preset/manual charset) หากเซิร์ฟเวอร์ปฏิเสธ charset (เช่น `Unknown character set: 'utf8mb4'`) ให้ fallback ไป `utf8` → `latin1` อัตโนมัติ
- หากเซิร์ฟเวอร์ตอบกลับ error เกี่ยวกับ `mysql_old_password` (16-byte pre-4.1 hash ซึ่ง `sqlx` ไม่รองรับ) ให้แปลง error เป็นข้อความคำแนะนำที่เข้าใจง่าย (เช่น แนะนำอัปเกรด password hash เป็น `mysql_native_password` หรือใช้ proxy/account ใหม่)

### 5.3 TLS Policy (คง `rustls` — TLS 1.2 / 1.3)
- คง `rustls` ไว้ (ไม่เพิ่ม OpenSSL หรือ `native-tls` เพื่อรักษาความปลอดภัยและเสถียรภาพ build บน macOS Apple Silicon)
- เมื่อเจอเซิร์ฟเวอร์เก่าที่รองรับเฉพาะ TLS 1.0/1.1 และ handshake ล้มเหลว ให้แสดง error guidance ที่ชัดเจน แนะนำให้ตรวจสอบการตั้งค่าเซิร์ฟเวอร์หรือเลือก `SSL Mode: Disabled` แบบ opt-in ในหน้าตั้งค่า

### 5.4 Character Encoding (`auto` + Manual Charset Override)
- ค่าเริ่มต้นของ Connection Charset คือ `auto` (เลือกตามเวอร์ชันเซิร์ฟเวอร์และ fallback อัตโนมัติ)
- เพิ่มช่อง **Manual Charset Override** ใน Advanced Settings ของ Connection (เช่น `auto`, `utf8mb4`, `utf8`, `latin1`, `tis620`)
- **ไม่ทำ client-side raw-byte re-encoding** (เช่น แปลง byte `latin1` เป็น `tis620` ในแอป) เพื่อหลีกเลี่ยงความเสี่ยงที่ข้อมูลจริงใน production จะเสียหายเวลา Edit/Update กลับ

---

## 6. UI / UX & Manual Override

1. **Manual Compatibility Override (Dropdown Preset)** ใน Advanced Settings ของ `ConnectionDialog`:
   - `auto` — Auto-detect (แนะนำ)
   - `mysql_4_1` — MySQL 4.1 (Legacy `SHOW`)
   - `mysql_5_0` — MySQL 5.0–5.4 (`utf8` + partial `information_schema`)
   - `mysql_5_5` — MySQL 5.5–5.7 (`utf8mb4`)
   - `mysql_8_0` — MySQL 8.0+ / MariaDB 10+
   - `pg_9_10` — PostgreSQL 9.x–10
   - `pg_11_plus` — PostgreSQL 11+
   - `mssql_2008` — SQL Server 2008 / 2008 R2
   - `mssql_2012_plus` — SQL Server 2012+
2. **Server Version Badge:** แสดงบนแถบสถานะ / หัว connection เมื่อเชื่อมต่อสำเร็จ เช่น `MySQL 5.1.73 · Legacy`, `PG 9.6`, `MSSQL 2008 R2`, หรือ `Unknown version`
3. **Graceful Degradation Feedback:** เมื่อฟีเจอร์ใดถูกปิดหรือ fallback (เช่น Routines ใน MySQL 4.1, Sequences ใน MSSQL 2008, `EXPLAIN FORMAT=JSON` ใน MySQL 5.1) ให้แสดง **Tooltip / Banner สั้น ๆ** อธิบายเหตุผล
4. **i18n Parity:** เพิ่มข้อความทั้งหมดลงทั้ง `src/locales/en.json` และ `src/locales/th.json` ให้ผ่าน `src/test/i18nParity.test.ts`

---

## 7. กลยุทธ์การทดสอบ 2 ชั้น (Test Strategy)

### ชั้นที่ 1: Unit & UI Tests (รันใน `make test` ปกติ 100%)
- **Version Parser Tests (`src-tauri`):** ทดสอบ parse version string ครบทุกสายพันธุ์ (MySQL 4.1.22, 5.0.96, 5.1.73, 5.5.62, 5.7.44, 8.0.36; MariaDB 5.5.68, 10.11; TiDB; PostgreSQL 9.4, 9.6, 10.23, 11.0, 16.2; MSSQL 10.0, 10.50, 11.0, 16.0; และ malformed/empty string → `probe_failed`)
- **SQL-Builder & Capability Branch Tests (`src-tauri`):** ทดสอบ SQL ที่ถูกสร้างในแต่ละ capability branch (`SHOW` vs `information_schema`, `proisagg/proiswindow` vs `prokind`, `ROW_NUMBER()` CTE vs `OFFSET FETCH`, การข้าม `sys.sequences` บน MSSQL 2008)
- **Charset Fallback & Error Mapping Tests (`src-tauri`):** ทดสอบลำดับ fallback `utf8mb4` → `utf8` → `latin1` และการตรวจจับ error `mysql_old_password` / TLS 1.0 handshake
- **Frontend UI Tests (Vitest):** ทดสอบ `ConnectionDialog` Advanced Settings (Compatibility Preset + Charset Override), Server Version Badge, และ Graceful Degradation Tooltip/Banner

### ชั้นที่ 2: Optional Real-DB Integration (Opt-in Docker)
- รองรับการทดสอบเสริมกับ Docker container รุ่นเก่า (เช่น `mysql:5.5`, `mysql:5.7`, `postgres:9.6`, `postgres:10`) ผ่าน env vars แบบ opt-in เพื่อไม่ให้ `make test` หรือ CI ปกติต้องพึ่ง Docker

---

## 8. แผนการ Implement (สำหรับรอบลงมือทำ)

1. **Backend Models & Capabilities (`src-tauri/src/`):**
   - เพิ่ม `compatibility_preset` และ `charset` ใน `models/connection.rs` (+ regenerate `src/types/bindings.ts` ด้วย `pnpm bindings`)
   - สร้าง `drivers/capabilities.rs` พร้อม parser, capability matrix และ unit tests
   - อัปเดต `DatabaseDriver` trait (`traits.rs`) และ session/connection status เพื่อส่ง `ServerVersionInfo` + `ServerCapabilities` กลับไป Frontend
2. **Driver Fallbacks (`src-tauri/src/drivers/`):**
   - `mysql.rs`: connect-time charset fallback, `SHOW` fallback สำหรับ 4.1, partial `information_schema` สำหรับ 5.0–5.4, error guidance สำหรับ `old_password` / TLS
   - `postgres.rs`: `proisagg/proiswindow` และ `relkind` ตามเวอร์ชัน
   - `mssql.rs`: `ROW_NUMBER()` CTE pagination และข้าม `sys.sequences` บนเวอร์ชัน `< 11`
3. **Frontend & i18n (`src/`):**
   - อัปเดต `ConnectionDialog` / `DriverForm` (Dropdown Compatibility Preset + Charset Override + Security warning สำหรับ TLS Disabled)
   - เพิ่ม Server Version Badge และ Graceful Degradation Tooltips/Banners ใน Explorer / Toolbar
   - อัปเดต `en.json` / `th.json` และเพิ่ม Vitest tests
4. **Verification:** รัน `cargo fmt --manifest-path src-tauri/Cargo.toml`, `make test`, `make check`, `make lint`
