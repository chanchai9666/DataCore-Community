import { test, expect, type Page } from '@playwright/test';
import { installTauriMock } from './tauri-mock';

async function connectSampleSqlite(page: Page, name = 'Lazy Export SQLite') {
  await page.getByTestId('toolbar-connect-btn').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  await dialog.getByRole('tab', { name: /sqlite/i }).click();
  await dialog.getByLabel(/connection name|ชื่อการเชื่อมต่อ/i).fill(name);
  await dialog.getByLabel(/database path|ที่อยู่ไฟล์ฐานข้อมูล/i).fill('/tmp/pw-lazy-export.db');

  await dialog.getByRole('button', { name: /^save$|^บันทึก$/i }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId(`tree-node-${name}`)).toBeVisible();
}

test.describe('Query Lazy Load & Truncation Export E2E', () => {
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

  test('1. executes query in default Lazy Load (500/chunk) mode and displays background total count', async ({ page }) => {
    await installTauriMock(page, { largeLazyDataset: { totalRows: 1200 } });
    await page.goto('/');
    await connectSampleSqlite(page, 'Lazy SQLite');

    const editor = page.locator('.cm-content').first();
    await expect(editor).toBeVisible();
    await editor.click();
    await page.keyboard.type('SELECT id, name, email FROM users;');

    await page.getByRole('button', { name: /run query|รันคิวรี|^run$|รัน/i }).click();
    await expect(page.getByTestId('data-grid-container')).toBeVisible();

    const totalBadge = page.getByTestId('query-result-total-badge');
    await expect(totalBadge).toBeVisible();
    await expect(totalBadge).toContainText(/1,200/);
    await expect(totalBadge).toContainText(/500/);
  });

  test('2. shows truncation banner and opens ExportModal in Query Mode with SQL (INSERT) option', async ({ page }) => {
    await installTauriMock(page, { truncatedQueryResult: true });
    await page.goto('/');
    await connectSampleSqlite(page, 'Truncated SQLite');

    const editor = page.locator('.cm-content').first();
    await expect(editor).toBeVisible();
    await editor.click();
    await page.keyboard.type('SELECT id, name, email FROM users;');

    await page.getByRole('button', { name: /run query|รันคิวรี|^run$|รัน/i }).click();

    const banner = page.getByTestId('query-truncation-banner');
    await expect(banner).toBeVisible();

    await page.getByTestId('truncation-export-btn').click();
    const exportDialog = page.getByRole('dialog');
    await expect(exportDialog).toBeVisible();
    await expect(exportDialog.getByText(/SQL \(INSERT\)/i)).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(exportDialog).toBeHidden();
  });
});
