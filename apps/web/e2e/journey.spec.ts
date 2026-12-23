import { expect, test, type Page } from '@playwright/test';

const API = process.env.E2E_API_URL!;
const ADMIN = { authorization: `Bearer ${process.env.E2E_ADMIN_TOKEN}` };

let eventId = '';

test.beforeEach(async ({ request }) => {
  // Every journey starts from a full onsale, however many runs came before.
  eventId = (await (await request.get(`${API}/events/midnight-signal-live`)).json()).id;
  const reset = await request.post(`${API}/events/${eventId}/reset`, { headers: ADMIN });
  expect(reset.status()).toBe(200);
});

/** Console errors, uncaught errors and security policy violations, collected for the whole journey. */
function watch(page: Page) {
  const problems: string[] = [];
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  page.on('response', (r) => {
    if (r.status() >= 400) problems.push(`http ${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(`console: ${msg.text()}`);
  });
  void page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => console.error(`CSP violation: ${e.violatedDirective} ${e.blockedURI}`));
  });
  return problems;
}

test('a visitor gets in line, holds two seats, double-clicks Pay, is charged once, keeps the tickets through a refresh, finds them in My tickets and is refused on a second scan at the door', async ({ page, request }, testInfo) => {
  const phone = testInfo.project.name === 'phone';
  const problems = watch(page);

  // The landing page: the live sale, one yellow button.
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Midnight Signal' })).toBeVisible();
  await page.getByRole('button', { name: 'Get in line' }).click();

  // The line: with room in the store it is your turn at once; the cloth drops and the seats open by themselves.
  await expect(page).toHaveURL(/\/queue$/);
  await expect(page).toHaveURL(/\/seats$/, { timeout: 30_000 });

  // Two seats side by side, found for us, then held.
  await expect(page.getByRole('heading', { level: 1, name: 'Choose your seats' })).toBeVisible({ timeout: 20_000 });
  // On a phone the panel is a sheet: open it to reach the finder, as a visitor would.
  if (phone) await page.getByRole('button', { name: 'Show everything' }).click();
  await page.getByRole('button', { name: '2 together' }).click();
  await page.getByRole('button', { name: /^Hold these 2 seats/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Pay for your seats' })).toBeVisible({ timeout: 20_000 });

  // The slow card takes a few seconds, so the second click lands while the first is still in flight.
  const slow = page.getByRole('radio', { name: /Slow card/ });
  if (phone && !(await slow.isVisible())) await page.getByRole('button', { name: /^Show / }).click();
  await slow.click();
  await page.getByRole('button', { name: /^Pay \$/ }).dblclick();

  // The order: one pass per seat.
  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await expect(page.getByRole('heading', { level: 1, name: 'You’re going' })).toBeVisible({ timeout: 20_000 });
  const passes = page.getByRole('button', { name: /^Show the entry code for / });
  await expect(passes).toHaveCount(2, { timeout: 20_000 });
  const orderPath = new URL(page.url()).pathname;

  // A refresh keeps everything.
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'You’re going' })).toBeVisible({ timeout: 20_000 });
  await expect(passes).toHaveCount(2, { timeout: 20_000 });

  // My tickets: exactly one order, so the double-click charged once.
  await page.goto('/tickets');
  await expect(page.getByRole('heading', { level: 1, name: 'My tickets' })).toBeVisible();
  const rows = page.locator('li.mt-row:not(.mt-bones)');
  await expect(rows).toHaveCount(1);
  await expect(rows.getByText('Ready', { exact: true })).toBeVisible();
  await expect(rows.getByRole('link', { name: /^Show tickets/ })).toHaveAttribute('href', orderPath);

  // The server agrees: one paid order, two tickets.
  const stats = await (await request.get(`${API}/events/${eventId}/stats`)).json();
  expect(stats.sales.paidOrders).toBe(1);
  expect(stats.sales.ticketsSold).toBe(2);

  // The door: the first scan lets the ticket in, the second is refused.
  await page.goto('/door');
  const mine = page.locator('.dr-tks').getByRole('button').first();
  await expect(mine).toBeEnabled({ timeout: 20_000 });
  const seat = await mine.textContent();
  await mine.click();
  await expect(page.getByRole('heading', { name: 'Come on in' })).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Scan the next ticket' }).click();
  await page.locator('.dr-tks').getByRole('button', { name: seat! }).click();
  await expect(page.getByRole('heading', { name: 'Already scanned' })).toBeVisible({ timeout: 20_000 });

  // The refused second scan is the one answer that is meant to fail: the API says 409 already_used, and Chrome
  // prints its own network line for it. Anything else is a problem.
  const expected = ['http 409 POST /tickets/verify', 'console: Failed to load resource: the server responded with a status of 409 (Conflict)'];
  expect(problems).toEqual(expected);
});
