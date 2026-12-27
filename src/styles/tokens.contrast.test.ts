import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

type ThemeId = 'light' | 'dark' | 'warm-paper' | 'midnight-cassette' | 'terracotta-zine';

const THEME_SELECTORS: Record<ThemeId, string> = {
  light: ':root',
  dark: '.dark',
  'warm-paper': "[data-theme='warm-paper']",
  'midnight-cassette': "[data-theme='midnight-cassette']",
  'terracotta-zine': "[data-theme='terracotta-zine']",
};

function extractBlock(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`);
  const match = css.match(regex);
  if (!match) {
    throw new Error(`Could not find CSS block for ${selector}`);
  }
  return match[1];
}

function parseHexVars(block: string): Record<string, string> {
  const vars: Record<string, string> = {};
  const lineRegex = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
  let match: RegExpExecArray | null;
  while ((match = lineRegex.exec(block)) !== null) {
    vars[match[1]] = match[2].trim();
  }
  return vars;
}

function resolveVar(vars: Record<string, string>, name: string): string {
  let val = vars[name];
  const seen = new Set<string>();
  while (val && val.startsWith('var(')) {
    const inner = val.slice(4, -1).trim();
    if (seen.has(inner)) break;
    seen.add(inner);
    val = vars[inner];
  }
  return val;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  if (clean.length === 3) {
    return [
      parseInt(clean[0] + clean[0], 16),
      parseInt(clean[1] + clean[1], 16),
      parseInt(clean[2] + clean[2], 16),
    ];
  }
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe('WCAG 2.1 AA Contrast across all 5 themes (UX-002)', () => {
  const tokensPath = path.resolve(__dirname, 'tokens.css');
  const tokensCss = fs.readFileSync(tokensPath, 'utf-8');
  // Strip @media (prefers-contrast: more) when checking base theme tokens
  const baseCss = tokensCss.split('@media (prefers-contrast: more)')[0];

  const themeIds: ThemeId[] = [
    'light',
    'dark',
    'warm-paper',
    'midnight-cassette',
    'terracotta-zine',
  ];

  for (const themeId of themeIds) {
    describe(`theme: ${themeId}`, () => {
      const vars = parseHexVars(extractBlock(baseCss, THEME_SELECTORS[themeId]));

      const backgrounds = [
        '--bg-grid',
        '--bg-panel',
        '--bg-toolbar',
        '--bg-sidebar',
        '--bg-card',
        '--bg-input',
        '--row-alt',
      ];

      it('meets >= 4.5:1 for --text on all surface backgrounds', () => {
        const fg = resolveVar(vars, '--text');
        for (const bgKey of backgrounds) {
          const bg = resolveVar(vars, bgKey);
          const ratio = contrastRatio(fg, bg);
          expect(ratio, `${themeId}: --text (${fg}) on ${bgKey} (${bg})`).toBeGreaterThanOrEqual(4.5);
        }
      });

      it('meets >= 4.5:1 for --text-muted on all surface backgrounds', () => {
        const fg = resolveVar(vars, '--text-muted');
        for (const bgKey of backgrounds) {
          const bg = resolveVar(vars, bgKey);
          const ratio = contrastRatio(fg, bg);
          expect(ratio, `${themeId}: --text-muted (${fg}) on ${bgKey} (${bg})`).toBeGreaterThanOrEqual(4.5);
        }
      });

      it('meets >= 4.5:1 for --accent-fg on --accent', () => {
        const fg = resolveVar(vars, '--accent-fg');
        const bg = resolveVar(vars, '--accent');
        const ratio = contrastRatio(fg, bg);
        expect(ratio, `${themeId}: --accent-fg (${fg}) on --accent (${bg})`).toBeGreaterThanOrEqual(4.5);
      });

      it('meets >= 4.5:1 for semantic colors (--danger, --success, --warn) on --bg-grid and --bg-panel', () => {
        for (const fgKey of ['--danger', '--success', '--warn']) {
          const fg = resolveVar(vars, fgKey);
          for (const bgKey of ['--bg-grid', '--bg-panel']) {
            const bg = resolveVar(vars, bgKey);
            const ratio = contrastRatio(fg, bg);
            expect(ratio, `${themeId}: ${fgKey} (${fg}) on ${bgKey} (${bg})`).toBeGreaterThanOrEqual(4.5);
          }
        }
      });

      it('meets >= 4.5:1 for --badge-text on --badge-bg', () => {
        const fg = resolveVar(vars, '--badge-text');
        const bg = resolveVar(vars, '--badge-bg');
        const ratio = contrastRatio(fg, bg);
        expect(ratio, `${themeId}: --badge-text (${fg}) on --badge-bg (${bg})`).toBeGreaterThanOrEqual(4.5);
      });

      it('meets >= 4.5:1 for --edition-text on --edition-bg', () => {
        const fg = resolveVar(vars, '--edition-text');
        const bg = resolveVar(vars, '--edition-bg');
        const ratio = contrastRatio(fg, bg);
        expect(ratio, `${themeId}: --edition-text (${fg}) on --edition-bg (${bg})`).toBeGreaterThanOrEqual(4.5);
      });
    });
  }

  it('keeps --danger distinct from --accent in midnight-cassette', () => {
    const vars = parseHexVars(extractBlock(baseCss, THEME_SELECTORS['midnight-cassette']));
    expect(vars['--danger'].toLowerCase()).not.toBe(vars['--accent'].toLowerCase());
  });

  it('includes [data-theme] selectors in @media (prefers-contrast: more)', () => {
    const mediaBlock = tokensCss.split('@media (prefers-contrast: more)')[1] ?? '';
    expect(mediaBlock).toContain("[data-theme='warm-paper']");
    expect(mediaBlock).toContain("[data-theme='terracotta-zine']");
    expect(mediaBlock).toContain("[data-theme='midnight-cassette']");
  });

  it('defines --border-subtle and --shadow-popover in every theme and keeps .dark --bg-card charcoal', () => {
    for (const [themeId, selector] of Object.entries(THEME_SELECTORS)) {
      const block = extractBlock(baseCss, selector);
      expect(block, `${themeId} should define --border-subtle`).toContain('--border-subtle:');
      expect(block, `${themeId} should define --shadow-popover`).toContain('--shadow-popover:');
    }
    const darkVars = parseHexVars(extractBlock(baseCss, THEME_SELECTORS.dark));
    expect(darkVars['--bg-card']).toBe('#262628');
  });
});
