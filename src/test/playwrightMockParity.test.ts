import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('Playwright tauri-mock IPC parity', () => {
  it('handles every IPC command registered in define_ipc_commands!', () => {
    const rootDir = process.cwd();
    const libRs = fs.readFileSync(path.join(rootDir, 'src-tauri/src/lib.rs'), 'utf8');
    const mockTs = fs.readFileSync(path.join(rootDir, 'tests/playwright/tauri-mock.ts'), 'utf8');

    const blockMatch = libRs.match(/define_ipc_commands!\[([\s\S]*?)\];/);
    expect(blockMatch).not.toBeNull();

    const rustCommands = blockMatch![1]
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && !s.startsWith('//'));

    expect(rustCommands.length).toBe(45);

    const mockCases = new Set(
      Array.from(mockTs.matchAll(/case\s+'([a-z0-9_]+)'\s*:/g), (m) => m[1])
    );

    const missing = rustCommands.filter((cmd) => !mockCases.has(cmd));
    expect(missing).toEqual([]);
  });
});
