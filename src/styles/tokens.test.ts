import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('Design Tokens & CSS Variables (Phase 1)', () => {
  const tokensPath = path.resolve(__dirname, 'tokens.css');
  const tokensContent = fs.readFileSync(tokensPath, 'utf-8');

  it('defines light mode CSS variables in :root', () => {
    expect(tokensContent).toContain('--font-ui:');
    expect(tokensContent).toContain('--font-mono:');
    expect(tokensContent).toContain('--bg-toolbar: #ececee');
    expect(tokensContent).toContain('--bg-sidebar: #f4f4f6');
    expect(tokensContent).toContain('--bg-panel: #fafafb');
    expect(tokensContent).toContain('--bg-grid: #ffffff');
    expect(tokensContent).toContain('--accent: #2d6cdf');
    expect(tokensContent).toContain('--h-btn: 24px');
    expect(tokensContent).toContain('--h-row: 24px');
    expect(tokensContent).toContain('--h-toolbar: 56px');
    expect(tokensContent).toContain('--h-status: 22px');
    expect(tokensContent).toContain('--bg-secondary: var(--bg-toolbar);');
    expect(tokensContent).toContain('--bg-input: #ffffff;');
    expect(tokensContent).toContain('--border-color: var(--border);');
    expect(tokensContent).toContain('--text-primary: var(--text);');
  });

  it('defines dark mode (charcoal) CSS variables in .dark', () => {
    expect(tokensContent).toContain('.dark {');
    expect(tokensContent).toContain('--bg-toolbar: #323234');
    expect(tokensContent).toContain('--bg-sidebar: #262628');
    expect(tokensContent).toContain('--bg-panel: #2b2b2d');
    expect(tokensContent).toContain('--bg-grid: #1e1e20');
    expect(tokensContent).toContain('--accent: #4a8bf0');
    expect(tokensContent).toContain('--border: #3e3e42');
    expect(tokensContent).toContain('--bg-input: #1e1e20;');
    expect(tokensContent).toContain('--btn-bg: #3e3e42;');
  });

  it('defines Warm Paper / Sketch theme CSS variables in [data-theme="warm-paper"]', () => {
    expect(tokensContent).toContain('[data-theme=\'warm-paper\']');
    expect(tokensContent).toContain('--bg-toolbar: #ede6d8');
    expect(tokensContent).toContain('--bg-sidebar: #f6f1e7');
    expect(tokensContent).toContain('--bg-panel: #f3ede2');
    expect(tokensContent).toContain('--bg-grid: #faf6ef');
    expect(tokensContent).toContain('--row-alt: #f0e9dc');
    expect(tokensContent).toContain('--border: #c8beab');
    expect(tokensContent).toContain('--pill-active-border: #2c2a26');
    expect(tokensContent).toContain('--grid-header-bg: #dce5d5');
  });

  it('defines Midnight Cassette and Terracotta Zine indie themes in tokens.css', () => {
    expect(tokensContent).toContain("[data-theme='midnight-cassette']");
    expect(tokensContent).toContain('--bg-toolbar: #191424');
    expect(tokensContent).toContain('--bg-grid: #211a30');
    expect(tokensContent).toContain('--accent: #ff6b8b');

    expect(tokensContent).toContain("[data-theme='terracotta-zine']");
    expect(tokensContent).toContain('--bg-toolbar: #f3ede2');
    expect(tokensContent).toContain('--bg-grid: #fbf8f2');
    expect(tokensContent).toContain('--accent: #d95d39');
  });

  it('is imported by src/index.css', () => {
    const indexPath = path.resolve(__dirname, '../index.css');
    const indexContent = fs.readFileSync(indexPath, 'utf-8');
    expect(indexContent).toContain("@import './styles/tokens.css';");
    expect(indexContent).toContain('font-family: var(--font-ui);');
    expect(indexContent).toContain('#portal input');
  });

  it('includes #portal container in index.html for Glide Data Grid overlay editor (Issue #187)', () => {
    const htmlPath = path.resolve(__dirname, '../../index.html');
    const htmlContent = fs.readFileSync(htmlPath, 'utf-8');
    expect(htmlContent).toContain('id="portal"');
  });

  it('defines compact and comfortable density overrides for --h-row and --h-btn', () => {
    expect(tokensContent).toContain("[data-density='compact']");
    expect(tokensContent).toContain("[data-density='comfortable']");
    expect(tokensContent).toContain('--h-row: 22px;');
    expect(tokensContent).toContain('--h-btn: 22px;');
    expect(tokensContent).toContain('--h-tab: 30px;');
    expect(tokensContent).toContain('--h-status: 22px;');
    expect(tokensContent).toContain('--pad-cell-y: 4px;');
    expect(tokensContent).toContain('--h-row: 28px;');
    expect(tokensContent).toContain('--h-btn: 28px;');
    expect(tokensContent).toContain('--h-tab: 38px;');
    expect(tokensContent).toContain('--h-status: 28px;');
    expect(tokensContent).toContain('--pad-cell-y: 8px;');
  });
});
