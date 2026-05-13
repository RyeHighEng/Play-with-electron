import { expect, test, type Locator } from '@playwright/test';

async function clickIfVisible(locator: Locator) {
  if (await locator.isVisible().catch(() => false)) {
    await locator.click();
  }
}

test('book Crawford Lake tickets', async ({ page }) => {
  await test.step('Open the ROM exhibitions page', async () => {
    await page.goto('https://www.rom.on.ca/', { waitUntil: 'domcontentloaded' });
    await page.getByRole('link', { name: /what.?s on/i }).click();
    await page.getByRole('link', { name: /^exhibitions$/i }).click();
  });

  await test.step('Dismiss cookies if shown', async () => {
    await clickIfVisible(page.getByRole('button', { name: /accept all/i }));
  });

  await test.step('Open the Crawford Lake exhibition', async () => {
    await page.getByRole('link', { name: /crawford lake/i }).click();
    await expect(page.getByRole('link', { name: /book tickets/i })).toBeVisible();
  });

  await test.step('Start ticket booking', async () => {
    await page.getByRole('link', { name: /book tickets/i }).first().click();
    await page.waitForLoadState('domcontentloaded');
  });

  await test.step('Choose the $30 ticket and continue', async () => {
    await page.getByRole('cell', { name: /^30\s*\$/i }).click();
    await page.getByRole('button', { name: /^continue$/i }).click();
  });

  await test.step('Select the time slot', async () => {
    const timeSlot = page.getByText(/10:00 am to 5:30 pm/i);
    await expect(timeSlot).toBeVisible();
    await timeSlot.click();
  });
});
