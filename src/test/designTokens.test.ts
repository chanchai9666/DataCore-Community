import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const TOKENS_PATH = path.resolve(__dirname, '../styles/tokens.css');
const TAILWIND_PATH = path.resolve(__dirname, '../../tailwind.config.js');

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/**
 * Extract top-level CSS rule blocks (ignoring @media wrappers).
 * Returns a map from normalized selector string to a map of CSS custom properties.
 */
function parseTopLevelThemeBlocks(css: string): Map<string, Map<string, string>> {
  const cleaned = stripCssComments(css);
  const blocks = new Map<string, Map<string, string>>();

  let i = 0;
  while (i < cleaned.length) {
    const openIdx = cleaned.indexOf('{', i);
    if (openIdx === -1) break;

    const selector = cleaned.slice(i, openIdx).replace(/\s+/g, ' ').trim();
    let depth = 1;
    let j = openIdx + 1;
    while (j < cleaned.length && depth > 0) {
      if (cleaned[j] === '{') depth++;
      else if (cleaned[j] === '}') depth--;
      j++;
    }

    const body = cleaned.slice(openIdx + 1, j - 1);
    if (!selector.startsWith('@')) {
      const vars = blocks.get(selector) ?? new Map<string, string>();
      for (const match of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
        vars.set(match[1].trim(), match[2].trim());
      }
      blocks.set(selector, vars);
    }

    i = j;
  }

  return blocks;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const [rs, gs, bs] = [r, g, b].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * rs + 0.7152 * gs + 0.0722 * bs;
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexToRgb(hexA));
  const l2 = relativeLuminance(hexToRgb(hexB));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const CORE_COLOR_TOKENS = [
  '--bg-toolbar',
  '--bg-sidebar',
  '--bg-panel',
  '--bg-grid',
  '--row-alt',
  '--border',
  '--border-hover',
  '--border-subtle',
  '--text',
  '--text-muted',
  '--accent',
  '--accent-hover',
  '--accent-fg',
  '--sel',
  '--danger',
  '--success',
  '--warn',
  '--bg-card',
  '--bg-input',
  '--btn-bg',
];

const THEME_SELECTORS = [
  { name: 'light (:root)', selector: ':root' },
  { name: 'dark', selector: '.dark' },
  { name: 'warm-paper', selector: "[data-theme='warm-paper']" },
  {
    name: 'midnight-cassette',
    selector: ".dark[data-theme='midnight-cassette'], [data-theme='midnight-cassette']",
  },
  { name: 'terracotta-zine', selector: "[data-theme='terracotta-zine']" },
];

const HIGH_CONTRAST_SELECTORS = [
  { name: 'high-contrast (light)', selector: '.high-contrast' },
  {
    name: 'high-contrast (dark)',
    selector: ".dark.high-contrast, .dark.high-contrast[data-theme='midnight-cassette']",
  },
];

// Global layout/z-index/font tokens defined once on :root and inherited by all themes
const ROOT_GLOBAL_ONLY = new Set([
  '--font-ui',
  '--font-mono',
  '--h-row',
  '--h-row-sm',
  '--h-btn',
  '--h-toolbar',
  '--h-status',
  '--z-sticky',
  '--z-dropdown',
  '--z-popover',
  '--z-modal',
  '--z-portal',
]);

// Optional sketch/zine-specific decorative tokens
const DECORATIVE_THEME_ONLY = new Set([
  '--grid-header-bg',
  '--pill-active-bg',
  '--pill-active-text',
  '--pill-active-border',
]);

describe('Design Tokens & WCAG Contrast CI Gate', () => {
  const tokensCss = fs.readFileSync(TOKENS_PATH, 'utf8');
  const tailwindConfig = fs.readFileSync(TAILWIND_PATH, 'utf8');
  const blocks = parseTopLevelThemeBlocks(tokensCss);

  it('has 100% CSS variable key parity across all 5 themes', () => {
    const darkVars = blocks.get('.dark');
    expect(darkVars, 'Missing .dark theme block').toBeDefined();

    const expectedKeys = [...darkVars!.keys()].sort();

    for (const { name, selector } of THEME_SELECTORS) {
      const themeVars = blocks.get(selector);
      expect(themeVars, `Missing theme block for ${name}`).toBeDefined();

      const themeKeys = [...themeVars!.keys()]
        .filter((k) => !ROOT_GLOBAL_ONLY.has(k) && !DECORATIVE_THEME_ONLY.has(k))
        .sort();

      const missing = expectedKeys.filter((k) => !themeKeys.includes(k));
      const extra = themeKeys.filter((k) => !expectedKeys.includes(k));

      expect(missing, `Theme "${name}" is missing CSS vars: ${missing.join(', ')}`).toEqual([]);
      expect(extra, `Theme "${name}" has unexpected extra CSS vars: ${extra.join(', ')}`).toEqual([]);
    }
  });

  it('defines all core surface/semantic tokens and -rgb counterparts in .high-contrast blocks', () => {
    const requiredKeys = [
      ...CORE_COLOR_TOKENS,
      ...CORE_COLOR_TOKENS.map((k) => `${k}-rgb`),
      '--border-color',
      '--text-primary',
      '--text-secondary',
    ];

    for (const { name, selector } of HIGH_CONTRAST_SELECTORS) {
      const vars = blocks.get(selector);
      expect(vars, `Missing block for ${name}`).toBeDefined();
      const missing = requiredKeys.filter((k) => !vars!.has(k));
      expect(missing, `${name} is missing tokens: ${missing.join(', ')}`).toEqual([]);
    }
  });

  it('keeps every tailwind.config.js --*-rgb token defined and matching its hex token across all themes', () => {
    const rgbTokensInTailwind = [
      ...new Set([...tailwindConfig.matchAll(/var\((--[a-z0-9-]+-rgb)\)/g)].map((m) => m[1])),
    ];
    expect(rgbTokensInTailwind.length).toBeGreaterThan(0);

    for (const { name, selector } of [...THEME_SELECTORS, ...HIGH_CONTRAST_SELECTORS]) {
      const vars = blocks.get(selector)!;
      for (const rgbVar of rgbTokensInTailwind) {
        const hexVar = rgbVar.replace(/-rgb$/, '');
        const rgbVal = vars.get(rgbVar);
        const hexVal = vars.get(hexVar);

        expect(rgbVal, `Missing ${rgbVar} in ${name}`).toBeDefined();
        expect(hexVal, `Missing ${hexVar} in ${name}`).toBeDefined();

        const expectedRgb = hexToRgb(hexVal!).join(' ');
        expect(rgbVal, `${rgbVar} (${rgbVal}) does not match ${hexVar} (${hexVal}) in ${name}`).toBe(
          expectedRgb
        );
      }
    }
  });

  it('meets WCAG 2.1 AA (>= 4.5:1) for all 5 themes on core foreground/background pairs', () => {
    const pairs: Array<[string, string]> = [
      ['--text', '--bg-grid'],
      ['--text', '--bg-sidebar'],
      ['--text', '--bg-panel'],
      ['--text-muted', '--bg-grid'],
      ['--accent-fg', '--accent'],
      ['--accent-fg', '--accent-hover'],
    ];

    for (const { name, selector } of THEME_SELECTORS) {
      const vars = blocks.get(selector)!;
      for (const [fg, bg] of pairs) {
        const fgHex = vars.get(fg)!;
        const bgHex = vars.get(bg)!;
        const ratio = contrastRatio(fgHex, bgHex);
        expect(
          ratio,
          `${name}: ${fg} (${fgHex}) on ${bg} (${bgHex}) contrast ${ratio.toFixed(2)}:1 < 4.5:1`
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('meets WCAG 2.1 AAA (>= 7.0:1) for .high-contrast themes on core foreground/background pairs', () => {
    const pairs: Array<[string, string]> = [
      ['--text', '--bg-grid'],
      ['--text', '--bg-sidebar'],
      ['--text', '--bg-panel'],
      ['--text-muted', '--bg-grid'],
      ['--accent-fg', '--accent'],
      ['--accent-fg', '--accent-hover'],
    ];

    for (const { name, selector } of HIGH_CONTRAST_SELECTORS) {
      const vars = blocks.get(selector)!;
      for (const [fg, bg] of pairs) {
        const fgHex = vars.get(fg)!;
        const bgHex = vars.get(bg)!;
        const ratio = contrastRatio(fgHex, bgHex);
        expect(
          ratio,
          `${name}: ${fg} (${fgHex}) on ${bg} (${bgHex}) contrast ${ratio.toFixed(2)}:1 < 7.0:1`
        ).toBeGreaterThanOrEqual(7.0);
      }
    }
  });
});
