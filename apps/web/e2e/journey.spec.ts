import { expect, test } from '@playwright/test';

const API = process.env.E2E_API_URL!;

test.beforeAll(async ({ request }) => {
  // Every run starts from a full onsale, however many runs came before.
  const event = await (await request.get(`${API}/events/midnight-signal-live`)).json();
  const reset = await request.post(`${API}/events/${event.id}/reset`, {
    headers: { authorization: `Bearer ${process.env.E2E_ADMIN_TOKEN}` },
  });
  expect(reset.status()).toBe(200);
});

test('a guest queues, holds seats, double-clicks Pay, is charged once and finds the tickets in My tickets', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));

  // Continue as a guest: joining creates one, no sign-up needed.
  await page.goto('/');
  await page.getByRole('button', { name: 'Join the queue' }).click();
  await expect(page.getByText('Guest', { exact: true })).toBeVisible();

  // The queue admits straight away when the store has room; then hold two seats together.
  await expect(page).toHaveURL(/\/seats$/, { timeout: 20_000 });
  await page.getByRole('combobox', { name: 'Seats' }).selectOption('2');
  await page.getByRole('button', { name: 'Best available' }).click();
  await expect(page.getByRole('heading', { name: 'Pay for your seats' })).toBeVisible();

  // The slow card takes ~2.5 s, so the second click lands while the first is in flight.
  await page.getByRole('radio', { name: /Test Visa on a slow network/ }).check();
  await page.getByRole('button', { name: /^Pay \$/ }).dblclick();

  // Confirmation: one QR ticket per seat.
  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await expect(page.getByRole('heading', { name: 'Your tickets' })).toBeVisible();
  await expect(page.getByRole('img', { name: /Ticket QR code for/ })).toHaveCount(2);
  const orderPath = new URL(page.url()).pathname;

  // My tickets: exactly one order, so the double-click charged once.
  await page.getByText('Guest', { exact: true }).click();
  await page.getByRole('link', { name: 'My tickets' }).click();
  await expect(page.getByRole('heading', { name: 'My tickets' })).toBeVisible();
  const orders = page.locator('.ticket-list li');
  await expect(orders).toHaveCount(1);
  await expect(orders.getByText(/Paid/)).toBeVisible();
  await expect(orders.getByRole('link')).toHaveAttribute('href', orderPath);

  expect(errors).toEqual([]);
});
