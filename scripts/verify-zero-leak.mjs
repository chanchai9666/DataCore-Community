#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const communityDir = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'community-manifest.json'), 'utf8'));

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'src-tauri/target',
  'dist',
  '.vite',
  'scripts',
  'playwright-report',
  'test-results',
]);

const FORBIDDEN_TOKENS = [
  'bundled-sqlcipher',
  'SshTunnelHandle',
  'SshTunnelConfig',
  'SslCertConfig',
  'AppLockService',
  'DCV2',
  'DCV3',
  'macos_keychain',
  'AuditLogger',
  'DCK2',
  'useFastEditStore',
  'fastEditUtils',
  'copy_table_cross_db',
  'copy_tables_cross_db_batch',
  'compare_table_data_streaming',
  'sync_table_data_streaming',
  'duplicate_table',
  'start_native_backup',
  'start_native_restore',
  'simulate_query_impact',
  'export_connection_bundle',
  'collector_list_collections',
  'set_screen_protection',
  'vault_set_master_password',
  'app_lock_status',
  '@pro-start',
  '@pro-end',
  'DataCore-Pro',
  '<<<<<<<',
];

const BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.ico', '.icns', '.webp', '.woff', '.woff2', '.ttf', '.eot', '.pdf', '.zip',
]);

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function shouldSkip(rel) {
  const norm = toPosix(rel);
  for (const dir of SKIP_DIRS) {
    if (norm === dir || norm.startsWith(dir + '/')) return true;
  }
  return false;
}

function walkFiles(dir, relBase = '', out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (shouldSkip(rel)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      walkFiles(full, rel, out);
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

let violations = 0;

for (const excluded of manifest.excludePaths) {
  const full = path.join(communityDir, excluded);
  if (fs.existsSync(full)) {
    console.error(`EXCLUDED_EXISTS: ${excluded}`);
    violations++;
  }
}

const files = walkFiles(communityDir);
for (const rel of files) {
  if (BINARY_EXTS.has(path.extname(rel).toLowerCase())) continue;
  const buf = fs.readFileSync(path.join(communityDir, rel));
  if (buf.subarray(0, 8192).includes(0)) continue;

  const lines = buf.toString('utf8').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const token of FORBIDDEN_TOKENS) {
      if (line.includes(token)) {
        console.error(`${rel}:${i + 1}: forbidden token "${token}"`);
        violations++;
      }
    }
  }
}

if (violations > 0) {
  console.error(`\nZero-leak verification FAILED with ${violations} violation(s).`);
  process.exit(1);
}

console.log(`Zero-leak verification PASSED (${files.length} files scanned, 0 excluded paths, 0 leaks).`);
