import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';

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

async function journey(page: Page, request: APIRequestContext, phone: boolean, want3d: boolean) {
  const problems = watch(page);

  // The landing page: the live sale, one yellow button.
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Midnight Signal' })).toBeVisible();
  // The arena behind the page is really there, or really absent: each variant runs the path it claims to.
  if (want3d) await expect(page.locator('canvas.world')).toHaveAttribute('data-on', '', { timeout: 20_000 });
  else await expect(page.locator('img.world-still')).toBeVisible({ timeout: 20_000 });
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
  if (phone && !(await slow.isVisible())) await page.getByRole('button', { name: 'Cards and details' }).click();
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
}

const TITLE = 'gets in line, holds two seats, double-clicks Pay, is charged once, keeps the tickets through a refresh, finds them in My tickets and is refused on a second scan at the door';

test(`a visitor ${TITLE}`, async ({ page, request }, testInfo) => {
  await journey(page, request, testInfo.project.name === 'phone', true);
});

test(`with reduced motion, a visitor ${TITLE}`, async ({ page, request }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await journey(page, request, testInfo.project.name === 'phone', true);
});

test(`without 3D, a visitor ${TITLE}`, async ({ page, request }, testInfo) => {
  // A machine that cannot run WebGL 2: the page falls back to the stills and every step still works.
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
      if (kind === 'webgl2' || kind === 'webgl') return null;
      return (get as (...a: unknown[]) => unknown).call(this, kind, ...rest);
    } as typeof get;
  });
  await journey(page, request, testInfo.project.name === 'phone', false);
});

/** Presses Tab until `target` (or something inside it) has the focus. Fails if it never does. */
async function tabTo(page: Page, target: Locator, max = 80) {
  await target.waitFor();
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement || el.contains(document.activeElement))) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`Tab never reached ${target}`);
}

test('with the keyboard only, a visitor gets in line, picks two seats with the arrow keys, holds them, chooses a card, pays and opens a ticket', async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name === 'phone', 'A keyboard journey is a desktop journey; the phone runs the touch one.');
  // Dozens of single key presses, each answered while the arena draws in software on the test machine; on a busy
  // laptop that is about two seconds a press, so the walk gets the same headroom as the axe runs.
  test.setTimeout(360_000);
  const problems = watch(page);

  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Midnight Signal' })).toBeVisible();
  await tabTo(page, page.getByRole('button', { name: 'Get in line' }));
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/seats$/, { timeout: 30_000 });
  await expect(page.getByRole('heading', { level: 1, name: 'Choose your seats' })).toBeVisible({ timeout: 20_000 });

  // One tab stop into the seats; the arrows walk them, Enter picks. Two open seats side by side.
  const grid = page.getByRole('grid', { name: /^Seats\./ });
  await tabTo(page, grid);
  let picked = 0;
  for (let step = 0; step < 40 && picked < 2; step++) {
    const label = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '');
    if (label.endsWith(', open')) {
      await page.keyboard.press('Enter');
      picked++;
    }
    await page.keyboard.press('ArrowRight');
  }
  expect(picked).toBe(2);

  await tabTo(page, page.getByRole('button', { name: /^Hold these 2 seats/ }));
  await page.keyboard.press('Enter');
  const pay = page.getByRole('heading', { level: 1, name: 'Pay for your seats' });
  await expect(pay).toBeVisible({ timeout: 20_000 });
  // Section 12: when the panel turns to paying, focus goes to its heading.
  await expect(pay).toBeFocused();

  // The cards are one radio group: Tab in, arrows choose.
  const visa = page.getByRole('radio', { name: /Visa/ });
  await tabTo(page, page.getByRole('radiogroup'));
  for (let i = 0; i < 3 && !(await visa.isChecked()); i++) await page.keyboard.press('ArrowUp');
  await expect(visa).toBeChecked();
  await tabTo(page, page.getByRole('button', { name: /^Pay \$/ }));
  await page.keyboard.press('Enter');

  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await expect(page.getByRole('heading', { level: 1, name: 'You’re going' })).toBeVisible({ timeout: 20_000 });
  const pass = page.getByRole('button', { name: /^Show the entry code for / }).first();
  await tabTo(page, pass);
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(pass).toBeFocused();

  const stats = await (await request.get(`${API}/events/${eventId}/stats`)).json();
  expect(stats.sales.paidOrders).toBe(1);
  expect(problems).toEqual([]);
});
