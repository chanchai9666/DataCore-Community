import { test, expect, type Page } from '@playwright/test';
import { installTauriMock } from './tauri-mock';

async function connectSampleSqlite(page: Page, name = 'Tabs Grid SQLite') {
  await page.getByTestId('toolbar-connect-btn').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  await dialog.getByRole('tab', { name: /sqlite/i }).click();
  await dialog.getByLabel(/connection name|ชื่อการเชื่อมต่อ/i).fill(name);
  await dialog.getByLabel(/database path|ที่อยู่ไฟล์ฐานข้อมูล/i).fill('/tmp/pw-tabs-grid.db');

  await dialog.getByRole('button', { name: /^save$|^บันทึก$/i }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId(`tree-node-${name}`)).toBeVisible();
}

test.describe('Tabs, Pin & Drag Reorder E2E', () => {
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

    await installTauriMock(page);
    await page.goto('/');
  });

  test.afterEach(() => {
    expect(pageErrors, `Uncaught page errors: ${pageErrors.join(' | ')}`).toEqual([]);
    expect(consoleErrors, `Console errors: ${consoleErrors.join(' | ')}`).toEqual([]);
  });

  test('1. filters tabs in Open Tabs Switcher and drags unpinned tab to reorder', async ({ page }) => {
    await connectSampleSqlite(page);

    // Open two more query tabs so we have 3 tabs total
    await page.getByTestId('add-query-tab-btn').click();
    await page.getByTestId('add-query-tab-btn').click();
    await expect(page.getByRole('tab')).toHaveCount(3);

    // Pin first tab via context menu
    const tabs = page.getByRole('tab');
    await tabs.nth(0).click({ button: 'right' });
    await page.getByTestId('ctx-tab-pin').click();
    await expect(tabs.nth(0)).toHaveAttribute('data-pinned', 'true');

    // Open Tabs Switcher and search for a tab
    await page.getByTestId('open-tabs-switcher-btn').click();
    const switcherMenu = page.getByTestId('open-tabs-switcher-menu');
    await expect(switcherMenu).toBeVisible();
    const searchInput = switcherMenu.locator('input[type="text"]');
    await searchInput.fill('nonexistent-xyz');
    await expect(switcherMenu.getByText(/no matching tabs|ไม่พบแท็บ/i)).toBeVisible();
    await searchInput.fill('');
    await page.keyboard.press('Escape');
    await expect(switcherMenu).toBeHidden();

    // Drag tab 3 before tab 2 using pointer events
    const tab2 = tabs.nth(1);
    const tab3 = tabs.nth(2);
    const tab2TitleBefore = (await tab2.textContent())?.trim();
    const tab3TitleBefore = (await tab3.textContent())?.trim();

    const box2 = await tab2.boundingBox();
    const box3 = await tab3.boundingBox();
    expect(box2).not.toBeNull();
    expect(box3).not.toBeNull();

    if (box2 && box3) {
      await page.mouse.move(box3.x + box3.width / 2, box3.y + box3.height / 2);
      await page.mouse.down();
      await page.mouse.move(box2.x + 4, box2.y + box2.height / 2, { steps: 8 });
      await page.mouse.up();
    }

    // Verify order swapped while pinned tab remains first
    await expect(tabs.nth(0)).toHaveAttribute('data-pinned', 'true');
    if (tab2TitleBefore && tab3TitleBefore && tab2TitleBefore !== tab3TitleBefore) {
      await expect(tabs.nth(1)).toContainText(tab3TitleBefore);
    }
  });
});
