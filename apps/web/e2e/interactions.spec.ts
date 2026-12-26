import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * The seven interactions of the design (section 8), each driven on the real page the way people use it: mouse and
 * keyboard on the desktop project, touch on the phone project, and once more with reduced motion.
 */
const API = process.env.E2E_API_URL!;
const ADMIN = { authorization: `Bearer ${process.env.E2E_ADMIN_TOKEN}` };

test.beforeEach(async ({ request }) => {
  const eventId = (await (await request.get(`${API}/events/midnight-signal-live`)).json()).id;
  expect((await request.post(`${API}/events/${eventId}/reset`, { headers: ADMIN })).status()).toBe(200);
});

const touch = (name: string) => name === 'phone';

/** A press held for `ms` by a finger: Chrome turns the touch into the pointer events the button listens to. */
async function holdTouch(page: Page, target: Locator, ms: number) {
  const b = (await target.boundingBox())!;
  const point = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  await page.waitForTimeout(ms);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

/**
 * A quick tap, stamped with the moments it really happened, sent without waiting for the page in between. Through the
 * test driver a press otherwise lasts as long as a busy page takes to acknowledge it, which is no tap at all.
 */
async function tap(page: Page, target: Locator, ms: number, finger: boolean) {
  const b = (await target.boundingBox())!;
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  const cdp = await page.context().newCDPSession(page);
  const t = Date.now() / 1000;
  if (finger) {
    await Promise.all([
      cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }], timestamp: t }),
      cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [], timestamp: t + ms / 1000 }),
    ]);
  } else {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await Promise.all([
      cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1, timestamp: t }),
      cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1, timestamp: t + ms / 1000 }),
    ]);
  }
  await cdp.detach();
}

async function holdMouse(page: Page, target: Locator, ms: number) {
  await target.hover();
  await page.mouse.down();
  await page.waitForTimeout(ms);
  await page.mouse.up();
}

async function holdKey(page: Page, target: Locator, ms: number) {
  await target.focus();
  await page.keyboard.down('Space');
  await page.waitForTimeout(ms);
  await page.keyboard.up('Space');
}

/** Held in the line at place 38 of 180, so the line page and its controls stay up. */
async function inLine(page: Page) {
  const waiting = (pos: number) => ({ state: 'waiting', position: pos, ahead: pos - 1, etaSeconds: Math.ceil(pos / 25), queueSize: 180, letInPerSec: 25 });
  await page.route('**/events/*/queue', (r) => (r.request().method() === 'POST' ? r.fulfill({ json: { queueToken: 'held.token', ...waiting(120) } }) : r.continue()));
  await page.route('**/events/*/queue/status', (r) => r.fulfill({ json: waiting(38) }));
  await page.route('**/events/*/queue/leave', (r) => r.fulfill({ json: { released: 0 } }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Get in line' }).click();
  await expect(page).toHaveURL(/\/queue$/);
  const hold = page.getByRole('button', { name: 'Hold to leave the line' });
  await expect(hold).toBeVisible({ timeout: 20_000 });
  await settled(hold);
}

/** Waits until a control stops moving: the line's words rise into place with the cloth before they can be pressed. */
async function settled(target: Locator) {
  let last = '';
  await expect
    .poll(async () => {
      const now = JSON.stringify(await target.boundingBox());
      const same = now === last;
      last = now;
      return same;
    }, { intervals: [250], timeout: 15_000 })
    .toBe(true);
}

/** Counts every squash the switch's knob plays from now on (its CSS keyframes start a moment after the press). */
async function countSquashes(sw: Locator) {
  await sw.evaluate((el) => {
    const w = window as unknown as { squashes: number };
    w.squashes = 0;
    el.closest('.sq')!.addEventListener('animationstart', (e) => {
      if ((e as AnimationEvent).animationName.startsWith('squash')) w.squashes++;
    });
  });
  return () => sw.page().evaluate(() => (window as unknown as { squashes: number }).squashes);
}

test('toggle squash: the square knob squashes as it crosses, by mouse, keyboard or touch', async ({ page }, info) => {
  await inLine(page);
  const sw = page.getByRole('switch', { name: 'Ring when it’s my turn' });
  await expect(sw).toHaveAttribute('aria-checked', 'false');
  const squashes = await countSquashes(sw);
  if (touch(info.project.name)) {
    await sw.tap();
    await expect(sw).toHaveAttribute('aria-checked', 'true');
    await expect.poll(squashes).toBe(1);
    await sw.tap();
    await expect(sw).toHaveAttribute('aria-checked', 'false');
    await expect.poll(squashes).toBe(2);
  } else {
    await sw.click();
    await expect(sw).toHaveAttribute('aria-checked', 'true');
    await expect.poll(squashes).toBe(1);
    await sw.focus();
    await page.keyboard.press('Space');
    await expect(sw).toHaveAttribute('aria-checked', 'false');
    await expect.poll(squashes).toBe(2);
  }
});

test('hold to confirm: a short press drains and says keep holding; a full hold leaves the line', async ({ page }, info) => {
  await inLine(page);
  const hold = page.locator('button.hold');
  const fill = hold.locator('.hold-fill');
  const press = touch(info.project.name) ? holdTouch : holdMouse;

  // Let go early (well inside the 260 ms that counts as a tap): nothing happens except the hint, and the fill drains.
  await tap(page, hold, 40, touch(info.project.name));
  await expect(hold).toContainText('Keep holding');
  await expect(page).toHaveURL(/\/queue$/);
  await expect.poll(() => fill.evaluate((el) => el.getAnimations().length)).toBe(0);

  // A screen reader's bare click asks once more instead of asking for a hold.
  await hold.evaluate((el) => (el as HTMLButtonElement).click());
  await expect(hold).toContainText('Press again to confirm');

  // Hold the whole 0.9 s: out of the line.
  await press(page, hold, 1200);
  await expect(page).not.toHaveURL(/\/queue$/, { timeout: 10_000 });

  if (!touch(info.project.name)) {
    // And with the keyboard: hold Space.
    await inLine(page);
    await holdKey(page, page.locator('button.hold'), 1200);
    await expect(page).not.toHaveURL(/\/queue$/, { timeout: 10_000 });
  }
});

test('magnetic button: the yellow button leans toward a mouse within 70 px and never moves its clickable area', async ({ page }, info) => {
  await page.goto('/');
  const go = page.getByRole('button', { name: 'Get in line' });
  await expect(go).toBeVisible();
  const before = (await go.boundingBox())!;
  const lean = () => go.evaluate((el) => [parseFloat(el.style.getPropertyValue('--mx') || '0'), parseFloat(el.style.getPropertyValue('--my') || '0')]);
  if (touch(info.project.name)) {
    // Touch has no hover: nothing leans, the tap just presses.
    await page.touchscreen.tap(before.x - 30, before.y - 30);
    await page.waitForTimeout(400);
    expect(await lean()).toEqual([0, 0]);
    return;
  }
  // 40 px to the left of the button, level with its middle.
  await page.mouse.move(before.x - 40, before.y + before.height / 2, { steps: 4 });
  await expect.poll(async () => (await lean())[0]).toBeLessThan(-1);
  const [x] = await lean();
  expect(x).toBeGreaterThanOrEqual(-9); // never further than 9 px
  expect(await go.boundingBox()).toEqual(before); // the button itself stays put
  // Far away it settles back.
  await page.mouse.move(5, before.y + before.height / 2, { steps: 4 });
  await expect.poll(async () => Math.abs((await lean())[0]!)).toBeLessThan(0.05);
  // The keyboard never moves it.
  await go.focus();
  await page.waitForTimeout(300);
  expect(Math.abs((await lean())[0]!)).toBeLessThan(0.05);
});

/** Through the empty line to the seats, with the panel opened on a phone. */
async function toSeats(page: Page, phone: boolean) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Get in line' }).click();
  await expect(page).toHaveURL(/\/seats$/, { timeout: 30_000 });
  await expect(page.getByRole('heading', { level: 1, name: 'Choose your seats' })).toBeVisible({ timeout: 20_000 });
  if (phone) await page.getByRole('button', { name: 'Show everything' }).tap();
}

test('tab pill glide: the yellow swallowtail slides to the chosen tab, by mouse, keyboard or touch', async ({ page }, info) => {
  const phone = touch(info.project.name);
  await toSeats(page, phone);
  const list = page.getByRole('tablist', { name: 'How to see the seats' });
  const tab = (name: string) => list.getByRole('tab', { name });
  const ind = list.locator('.gt-ind');
  const left = () => ind.evaluate((el) => getComputedStyle(el).getPropertyValue('--active-tab-left'));
  await expect(tab('Arena')).toHaveAttribute('aria-selected', 'true');
  const start = await left();

  if (phone) await tab('Plan').tap();
  else await tab('Plan').click();
  await expect(tab('Plan')).toHaveAttribute('aria-selected', 'true');
  await expect.poll(left).not.toBe(start);

  if (!phone) {
    await tab('Plan').focus();
    await page.keyboard.press('ArrowRight');
    await expect(tab('List')).toHaveAttribute('aria-selected', 'true');
    await expect(tab('List')).toBeFocused();
    await page.keyboard.press('Home');
    await expect(tab('Arena')).toHaveAttribute('aria-selected', 'true');
  }
});

test('search expand: the square opens into a field without moving anything, finds seats, and picks them', async ({ page }, info) => {
  const phone = touch(info.project.name);
  await toSeats(page, phone);
  const open = page.getByRole('button', { name: 'Find a seat' });
  const tabs = page.getByRole('tablist', { name: 'How to see the seats' });
  const around = await tabs.boundingBox();
  if (phone) await open.tap();
  else await open.click();
  const field = page.getByRole('combobox', { name: 'Find a seat' });
  await expect(field).toBeFocused();
  expect(await tabs.boundingBox()).toEqual(around); // nothing around it moves
  await field.fill('cheapest pair');
  const found = page.getByRole('listbox', { name: 'Seats found' }).getByRole('option');
  await expect(found.first()).toBeVisible();
  if (phone) await found.first().tap();
  else {
    await page.keyboard.press('ArrowDown');
    await expect(found.nth(1)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
  }
  await expect(page.getByRole('button', { name: /^Hold these 2 seats/ })).toBeVisible();
  await expect(field).not.toBeVisible();

  if (!phone) {
    // Escape closes it and gives the field back to the square.
    await open.focus();
    await page.keyboard.press('Enter');
    await expect(field).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(field).not.toBeVisible();
  }
});

test('button to progress: Hold and Pay fill one real step at a time, then draw a tick', async ({ page }, info) => {
  const phone = touch(info.project.name);
  await toSeats(page, phone);
  // Every state each yellow button passes through, recorded as it happens.
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { seen: string[] }).seen = seen;
    new MutationObserver((list) => {
      for (const m of list) {
        const el = m.target as HTMLElement;
        if (el.classList.contains('fb')) seen.push(`${el.textContent!.replace(/\s+/g, ' ').trim().slice(0, 24)}|${el.dataset.state}`);
      }
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-state'] });
  });
  const press = async (l: Locator) => (phone ? l.tap() : l.focus().then(() => page.keyboard.press('Enter')));
  await press(page.getByRole('button', { name: '2 together' }));
  const hold = page.getByRole('button', { name: /^Hold these 2 seats/ });
  if (phone) await hold.tap();
  else await hold.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Pay for your seats' })).toBeVisible({ timeout: 20_000 });
  const pay = page.getByRole('button', { name: /^Pay \$/ });
  await press(pay);
  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen);
  const states = seen.map((s) => s.split('|')[1]);
  // Each button went busy (pale, filling) and then done (the tick) before the page moved on.
  expect(states.filter((s) => s === 'busy').length).toBeGreaterThanOrEqual(2);
  expect(states.filter((s) => s === 'done').length).toBeGreaterThanOrEqual(2);
  expect(states.indexOf('busy')).toBeLessThan(states.indexOf('done'));
});

test('origin-aware menu: it grows out of the corner it was opened from, by mouse, keyboard or touch', async ({ page }, info) => {
  const phone = touch(info.project.name);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Midnight Signal' })).toBeVisible();
  const trigger = phone ? page.getByRole('button', { name: 'Menu' }) : page.getByRole('button', { name: /My tickets/ }).first();
  if (phone) await trigger.tap();
  else await trigger.click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  // Base UI hands the popup the point it was opened from; the popup scales from there.
  const geo = await menu.evaluate((el) => ({ origin: getComputedStyle(el).transformOrigin, box: el.getBoundingClientRect().toJSON() }));
  const t = (await trigger.boundingBox())!;
  expect(geo.box.top).toBeGreaterThanOrEqual(t.y + t.height - 1); // it opens below the trigger
  expect(Math.abs(geo.box.right - (t.x + t.width))).toBeLessThan(24); // lined up with the trigger's end
  const [ox, oy] = geo.origin.split(' ').map(parseFloat);
  expect(oy).toBeLessThan(12); // grows from its top edge, where the trigger is
  expect(ox).toBeGreaterThan(geo.box.width / 2); // and from its right-hand side, under the trigger
  if (phone) {
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    return;
  }
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  // Keyboard: Enter opens it with the first item ready, Escape gives focus back.
  await page.keyboard.press('Enter');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
});

test('with reduced motion every interaction still works, and nothing squashes, leans or glides', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const phone = touch(info.project.name);
  await page.goto('/');
  const go = page.getByRole('button', { name: 'Get in line' });
  if (!phone) {
    const b = (await go.boundingBox())!;
    await page.mouse.move(b.x - 30, b.y + b.height / 2, { steps: 4 });
    await page.waitForTimeout(400);
    expect(await go.evaluate((el) => el.style.getPropertyValue('--mx'))).toBe('');
  }
  await inLine(page);
  const sw = page.getByRole('switch', { name: 'Ring when it’s my turn' });
  const squashes = await countSquashes(sw);
  if (phone) await sw.tap();
  else await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', 'true');
  await page.waitForTimeout(500);
  expect(await squashes()).toBe(0);
  await (phone ? holdTouch : holdMouse)(page, page.locator('button.hold'), 1200);
  await expect(page).not.toHaveURL(/\/queue$/, { timeout: 10_000 });
});
