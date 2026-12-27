import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { installTauriMock } from './tauri-mock';

const VIEWPORTS = [
  { name: 'desktop-1440x900', width: 1440, height: 900 },
  { name: 'compact-1024x700', width: 1024, height: 700 },
] as const;

const THEMES = ['dark', 'light'] as const;

async function switchTheme(page: Page, theme: (typeof THEMES)[number]) {
  await page.getByTestId('toolbar-theme-btn').click();
  await page.getByTestId(`theme-option-${theme}`).click();
  if (theme === 'dark') {
    await expect(page.locator('html')).toHaveClass(/dark/);
  } else {
    await expect(page.locator('html')).not.toHaveClass(/dark/);
  }
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
}

async function assertQualityGates(page: Page) {
  // c) Single language switcher (status bar only, none in toolbar)
  await expect(page.getByTestId('status-language-btn')).toBeVisible();
  await expect(page.getByTestId('toolbar-language-btn')).toHaveCount(0);

  // a) Zero horizontal overflow & visible toolbar buttons within viewport
  const layoutAudit = await page.evaluate(() => {
    const scrollWidth = document.documentElement.scrollWidth;
    const innerWidth = window.innerWidth;
    const clippedButtons: string[] = [];

    for (const btn of Array.from(document.querySelectorAll('header button'))) {
      const style = window.getComputedStyle(btn);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const rect = btn.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.right > innerWidth + 0.5 || rect.left < -0.5) {
        const label = btn.getAttribute('data-testid') || btn.getAttribute('aria-label') || btn.textContent?.trim() || 'button';
        clippedButtons.push(`${label} (left=${rect.left.toFixed(1)}, right=${rect.right.toFixed(1)}, vw=${innerWidth})`);
      }
    }

    // b) Zero rendered undefined, NaN, or [object Object] text nodes on DOM
    const badTextNodes: string[] = [];
    const badPattern = /\bundefined\b|\bNaN\b|\[object Object\]/;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent) continue;
      const tag = parent.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') continue;
      const style = window.getComputedStyle(parent);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const text = node.nodeValue?.trim();
      if (text && badPattern.test(text)) {
        badTextNodes.push(text.slice(0, 80));
      }
    }

    return { scrollWidth, innerWidth, clippedButtons, badTextNodes };
  });

  expect(
    layoutAudit.scrollWidth,
    `Horizontal overflow: scrollWidth=${layoutAudit.scrollWidth} > innerWidth=${layoutAudit.innerWidth}`
  ).toBeLessThanOrEqual(layoutAudit.innerWidth);
  expect(layoutAudit.clippedButtons, `Clipped toolbar buttons: ${layoutAudit.clippedButtons.join(', ')}`).toEqual([]);
  expect(layoutAudit.badTextNodes, `Invalid rendered text nodes: ${layoutAudit.badTextNodes.join(', ')}`).toEqual([]);

  // d) WCAG 2.1 AA accessibility gate (zero critical or serious violations)
  const axeResults = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  const blockingViolations = axeResults.violations.filter(
    (v) => v.impact === 'critical' || v.impact === 'serious',
  );
  expect(
    blockingViolations,
    `Axe critical/serious violations: ${blockingViolations
      .map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.html).join('; ')}`)
      .join(' | ')}`,
  ).toEqual([]);
}

test.describe('UI Quality Gate', () => {
  let consoleErrors: string[] = [];
  let pageErrors: string[] = [];

  test.beforeEach(async ({ page }) => {
    consoleErrors = [];
    pageErrors = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });
  });

  test.afterEach(() => {
    expect(pageErrors, `Uncaught page errors: ${pageErrors.join(' | ')}`).toEqual([]);
    expect(consoleErrors, `Console errors: ${consoleErrors.join(' | ')}`).toEqual([]);
  });

  for (const vp of VIEWPORTS) {
    test(`passes quality gates at ${vp.name} across dark and light themes`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await installTauriMock(page);
      await page.goto('/');

      await expect(page.getByTestId('toolbar-connect-btn')).toBeVisible();

      for (const theme of THEMES) {
        await switchTheme(page, theme);
        await assertQualityGates(page);
      }
    });
  }

  test('toast close button stays completely inside toast bounds', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await installTauriMock(page);
    await page.goto('/');

    await page.getByTestId('toolbar-connect-btn').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('tab', { name: /sqlite/i }).click();
    await dialog.getByLabel(/connection name|ชื่อการเชื่อมต่อ/i).fill('Toast Gate DB');
    await dialog.getByLabel(/database path|ที่อยู่ไฟล์ฐานข้อมูล/i).fill('/tmp/toast-gate.db');
    await dialog.getByRole('button', { name: /^save$|^บันทึก$/i }).click();
    await expect(dialog).toBeHidden();

    const toastEl = page.locator('[data-sonner-toast]').first();
    await expect(toastEl).toBeVisible();
    const closeBtn = toastEl.locator('[data-close-button]');
    await expect(closeBtn).toHaveCount(1);

    const toastBox = await toastEl.boundingBox();
    const closeBox = await closeBtn.boundingBox();
    expect(toastBox).not.toBeNull();
    expect(closeBox).not.toBeNull();
    if (toastBox && closeBox) {
      expect(closeBox.x).toBeGreaterThanOrEqual(toastBox.x);
      expect(closeBox.x + closeBox.width).toBeLessThanOrEqual(toastBox.x + toastBox.width);
      expect(closeBox.y).toBeGreaterThanOrEqual(toastBox.y);
      expect(closeBox.y + closeBox.height).toBeLessThanOrEqual(toastBox.y + toastBox.height);
    }
  });
});
