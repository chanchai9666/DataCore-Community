import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const SRC_DIR = path.resolve(__dirname, '..');

const DEAD_TAILWIND_V4_CLASSES = [
  'shadow-xs',
  'shadow-2xs',
  'backdrop-blur-xs',
  'py-0.2',
];

const MODAL_A11Y_PROVIDERS = [
  'useModalA11y',
  'AppModal',
  'TransferModalShell',
  '@radix-ui/react-dialog',
  '@radix-ui/react-alert-dialog',
];

function walkTsxFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkTsxFiles(full));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.test.ts') && !entry.name.endsWith('.test.tsx')) {
      files.push(full);
    }
  }
  return files;
}

describe('Design System Static Guard', () => {
  it('contains zero dead Tailwind v4 utility classes across src/', () => {
    const files = walkTsxFiles(SRC_DIR);
    const violations: string[] = [];
    const deadClassPatterns = DEAD_TAILWIND_V4_CLASSES.map(
      (cls) => ({ cls, re: new RegExp(`(?<![\\w-])${cls.replace('.', '\\.')}(?![\\w-])`) })
    );
    for (const file of files) {
      if (file === __filename) continue;
      const content = fs.readFileSync(file, 'utf8');
      for (const { cls, re } of deadClassPatterns) {
        if (re.test(content)) {
          violations.push(`${path.relative(SRC_DIR, file)}: ${cls}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('contains zero glow shadows (shadow-[0_0_) in src/components/sidebar/', () => {
    const sidebarDir = path.join(SRC_DIR, 'components', 'sidebar');
    const files = walkTsxFiles(sidebarDir);
    const violations: string[] = [];
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      if (content.includes('shadow-[0_0_')) {
        violations.push(path.relative(SRC_DIR, file));
      }
    }
    expect(violations).toEqual([]);
  });

  it('ensures every fixed-overlay modal in src/components/ uses an approved modal a11y provider', () => {
    const modalFiles = walkTsxFiles(path.join(SRC_DIR, 'components')).filter((f) =>
      /Modal\.tsx$/.test(f)
    );
    const missing: string[] = [];
    for (const file of modalFiles) {
      const content = fs.readFileSync(file, 'utf8');
      if (!content.includes('fixed inset-0')) continue;
      const hasProvider = MODAL_A11Y_PROVIDERS.some((provider) => content.includes(provider));
      if (!hasProvider) {
        missing.push(path.relative(SRC_DIR, file));
      }
    }
    expect(missing).toEqual([]);
  });

  it('contains zero zoom-in-95 classes across src/components/', () => {
    const files = walkTsxFiles(path.join(SRC_DIR, 'components'));
    const violations: string[] = [];
    for (const file of files) {
      const rel = path.relative(SRC_DIR, file);
      const content = fs.readFileSync(file, 'utf8');
      if (/(?<![\w-])zoom-in-95(?![\w-])/.test(content)) {
        violations.push(rel);
      }
    }
    expect(violations).toEqual([]);
  });
});
