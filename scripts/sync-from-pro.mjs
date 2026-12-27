#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const communityDir = path.resolve(__dirname, '..');
const manifestPath = path.join(__dirname, 'community-manifest.json');
const statePath = path.join(__dirname, '.pro-sync-state.json');

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const proDir = path.resolve(communityDir, manifest.proRepoRelativePath);

if (!fs.existsSync(path.join(proDir, '.git'))) {
  console.error(`Pro repository not found at ${proDir}`);
  process.exit(1);
}

const isInit = process.argv.includes('--init');

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function matchesPrefix(relPath, list) {
  const norm = toPosix(relPath).replace(/\/+$/, '');
  return list.some((entry) => {
    const clean = entry.replace(/\/+$/, '');
    return norm === clean || norm.startsWith(clean + '/');
  });
}

function isIgnored(relPath) {
  const norm = toPosix(relPath);
  const parts = norm.split('/');
  if (parts.includes('.DS_Store')) return true;
  return matchesPrefix(norm, manifest.ignoreFromPro);
}

function isExcluded(relPath) {
  return matchesPrefix(relPath, manifest.excludePaths);
}

function isPreserved(relPath) {
  return matchesPrefix(relPath, manifest.preserveInCommunity);
}

const TEXT_TRANSFORM_FILES = new Set([
  'src-tauri/tauri.conf.json',
  'src-tauri/Cargo.toml',
  'src/components/dialogs/AboutModal.tsx',
  'src/components/dialogs/AboutModal.test.tsx',
  'SECURITY.md',
  'src/locales/en.json',
  'src/locales/th.json',
]);

function deleteNestedKey(obj, dotPath) {
  const parts = dotPath.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur || typeof cur !== 'object') return;
    cur = cur[parts[i]];
  }
  if (cur && typeof cur === 'object') {
    delete cur[parts[parts.length - 1]];
  }
}

function transformContent(relPath, content) {
  const norm = toPosix(relPath);

  if (norm === 'src-tauri/tauri.conf.json') {
    const conf = JSON.parse(content);
    conf.productName = 'DataCore Community';
    conf.identifier = 'com.datacore.community';
    if (conf.app?.windows?.[0]) {
      conf.app.windows[0].title = 'DataCore Community';
    }
    if (conf.plugins?.updater) {
      conf.plugins.updater.endpoints = [
        'https://github.com/chanchai9666/DataCore-Community/releases/latest/download/latest.json',
      ];
    }
    return JSON.stringify(conf, null, 2) + '\n';
  }

  if (norm === 'src-tauri/Cargo.toml') {
    return content.replaceAll('"bundled-sqlcipher"', '"bundled"');
  }

  if (
    norm === 'src/components/dialogs/AboutModal.tsx' ||
    norm === 'src/components/dialogs/AboutModal.test.tsx' ||
    norm === 'SECURITY.md'
  ) {
    return content.replaceAll('chanchai9666/DataCore-Pro', 'chanchai9666/DataCore-Community');
  }

  if (norm === 'src/locales/en.json' || norm === 'src/locales/th.json') {
    const locale = JSON.parse(content);
    for (const key of manifest.proLocaleKeys) {
      deleteNestedKey(locale, key);
    }
    return JSON.stringify(locale, null, 2) + '\n';
  }

  return content;
}

function isBinaryBuffer(buf) {
  const len = Math.min(buf.length, 8192);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function writeFileEnsuringDir(destPath, data) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, data);
}

function writeFromBuffer(relPath, buf) {
  const destPath = path.join(communityDir, relPath);
  if (TEXT_TRANSFORM_FILES.has(toPosix(relPath))) {
    const transformed = transformContent(relPath, buf.toString('utf8'));
    writeFileEnsuringDir(destPath, transformed);
  } else {
    writeFileEnsuringDir(destPath, buf);
  }
}

function removeExcludedOnDisk() {
  let removed = 0;
  for (const entry of manifest.excludePaths) {
    const full = path.join(communityDir, entry);
    if (fs.existsSync(full)) {
      fs.rmSync(full, { recursive: true, force: true });
      removed++;
    }
  }
  return removed;
}

function gitPro(args) {
  return execFileSync('git', ['-C', proDir, ...args], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
}

function gitProBuffer(args) {
  return execFileSync('git', ['-C', proDir, ...args], {
    maxBuffer: 64 * 1024 * 1024,
  });
}

function walkProDir(dir, relBase = '', out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (isIgnored(rel) || isExcluded(rel)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      walkProDir(full, rel, out);
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

const headCommit = gitPro(['rev-parse', 'HEAD']);

if (isInit) {
  const files = walkProDir(proDir);
  let synced = 0;
  let preserved = 0;

  for (const rel of files) {
    const dest = path.join(communityDir, rel);
    if (isPreserved(rel) && fs.existsSync(dest)) {
      preserved++;
      continue;
    }
    const buf = fs.readFileSync(path.join(proDir, rel));
    writeFromBuffer(rel, buf);
    synced++;
  }

  const excludedRemoved = removeExcludedOnDisk();
  fs.writeFileSync(
    statePath,
    JSON.stringify({ lastSyncedProCommit: headCommit, syncedAt: new Date().toISOString() }, null, 2) + '\n'
  );
  console.log(
    `[sync:init] Synced ${synced} files from Pro@${headCommit.slice(0, 8)} (preserved ${preserved}, removed ${excludedRemoved} excluded).`
  );
  process.exit(0);
}

if (!fs.existsSync(statePath)) {
  console.error('Missing scripts/.pro-sync-state.json. Run with --init first.');
  process.exit(1);
}

const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
const lastCommit = state.lastSyncedProCommit;

if (lastCommit === headCommit) {
  const excludedRemoved = removeExcludedOnDisk();
  console.log(`[sync] Already up to date at ${headCommit.slice(0, 8)} (removed ${excludedRemoved} excluded).`);
  process.exit(0);
}

const diffRaw = gitPro(['diff', '--name-status', '--no-renames', lastCommit, headCommit]);
const lines = diffRaw ? diffRaw.split('\n').filter(Boolean) : [];
const DIRECT_OVERWRITE_FILES = new Set([
  'src-tauri/tauri.conf.json',
  'src/locales/en.json',
  'src/locales/th.json',
]);

let added = 0;
let deleted = 0;
let merged = 0;
let conflicts = 0;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'datacore-sync-'));

try {
  for (const line of lines) {
    const tabIdx = line.indexOf('\t');
    if (tabIdx === -1) continue;
    const status = line.slice(0, tabIdx).trim();
    const rel = toPosix(line.slice(tabIdx + 1).trim());

    if (isIgnored(rel) || isExcluded(rel) || isPreserved(rel)) continue;

    const dest = path.join(communityDir, rel);

    if (status === 'D') {
      if (fs.existsSync(dest)) {
        fs.rmSync(dest, { force: true });
        deleted++;
      }
      continue;
    }

    if (status === 'A') {
      const buf = gitProBuffer(['show', `${headCommit}:${rel}`]);
      writeFromBuffer(rel, buf);
      added++;
      continue;
    }

    if (status === 'M') {
      const theirsBuf = gitProBuffer(['show', `${headCommit}:${rel}`]);
      if (DIRECT_OVERWRITE_FILES.has(rel) || !fs.existsSync(dest) || isBinaryBuffer(theirsBuf)) {
        writeFromBuffer(rel, theirsBuf);
        merged++;
        continue;
      }

      const baseBuf = gitProBuffer(['show', `${lastCommit}:${rel}`]);
      const baseText = transformContent(rel, baseBuf.toString('utf8'));
      const theirsText = transformContent(rel, theirsBuf.toString('utf8'));

      const tmpBase = path.join(tmpDir, 'base');
      const tmpTheirs = path.join(tmpDir, 'theirs');
      fs.writeFileSync(tmpBase, baseText);
      fs.writeFileSync(tmpTheirs, theirsText);

      const res = spawnSync('git', ['merge-file', dest, tmpBase, tmpTheirs], { encoding: 'utf8' });
      if (res.status !== 0) {
        console.warn(`[sync] Conflict in ${rel} (exit ${res.status})`);
        conflicts++;
      }
      merged++;
    }
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

const excludedRemoved = removeExcludedOnDisk();
fs.writeFileSync(
  statePath,
  JSON.stringify({ lastSyncedProCommit: headCommit, syncedAt: new Date().toISOString() }, null, 2) + '\n'
);

console.log(
  `[sync] ${lastCommit.slice(0, 8)}..${headCommit.slice(0, 8)}: +${added} ~${merged} -${deleted} (excluded removed: ${excludedRemoved}, conflicts: ${conflicts})`
);
if (conflicts > 0) {
  process.exit(1);
}
