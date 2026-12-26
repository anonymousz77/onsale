import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const API = process.env.E2E_API_URL!;
const ADMIN = { authorization: `Bearer ${process.env.E2E_ADMIN_TOKEN}` };

test.beforeEach(async ({ request }) => {
  const eventId = (await (await request.get(`${API}/events/midnight-signal-live`)).json()).id;
  expect((await request.post(`${API}/events/${eventId}/reset`, { headers: ADMIN })).status()).toBe(200);
});

/** Waits until every entrance that has an end (fades, slides, the skeleton handoff) has finished, so colours are read at rest. */
const settle = (page: Page) =>
  page.evaluate(async () => {
    await new Promise((r) => setTimeout(r, 300));
    const ending = document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity);
    await Promise.race([Promise.all(ending.map((a) => a.finished.catch(() => undefined))), new Promise((r) => setTimeout(r, 8000))]);
  });

/** For a contrast finding, the colours axe measured. */
const colours = (d: unknown) => {
  const c = d as { fgColor?: string; bgColor?: string; contrastRatio?: number } | undefined;
  return c?.fgColor ? `${c.fgColor} on ${c.bgColor} = ${c.contrastRatio}` : '';
};

/** Runs axe on the page as it stands and keeps every serious or critical finding, named by where it was. */
async function scanner(page: Page, skip: string[] = []) {
  const found: string[] = [];
  const scan = async (where: string) => {
    await settle(page);
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).disableRules(skip).analyze();
    for (const v of r.violations)
      if (v.impact === 'serious' || v.impact === 'critical')
        found.push(`${where}: ${v.id} (${v.impact}) at ${v.nodes.map((n) => `${n.target.join(' ')} ${colours(n.any[0]?.data)}`).slice(0, 3).join(', ')}`);
  };
  return { found, scan };
}

const lightsOn = (page: Page, lights: 'up' | 'down') => page.addInitScript((l) => localStorage.setItem('onsale.lights', l), lights);

for (const lights of ['up', 'down'] as const) {
  test(`axe finds nothing serious on any page with the house lights ${lights}`, async ({ page }, testInfo) => {
    test.setTimeout(480_000); // eleven scans, each after the page settles; software WebGL on a slow machine needs the room
    const phone = testInfo.project.name === 'phone';
    await lightsOn(page, lights);
    const { found, scan } = await scanner(page);

    // The pages anyone can open directly.
    for (const path of ['/', '/ops', '/signin', '/signup', '/tickets', '/door', '/no-such-page']) {
      await page.goto(path);
      await expect(page.locator('h1').first()).toBeVisible({ timeout: 20_000 });
      await scan(path);
    }

    // The buying pages, reached the way a visitor reaches them.
    await page.goto('/');
    await page.getByRole('button', { name: 'Get in line' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Choose your seats' })).toBeVisible({ timeout: 30_000 });
    await scan('/seats (choosing)');
    if (phone) await page.getByRole('button', { name: 'Show everything' }).click();
    await page.getByRole('button', { name: '2 together' }).click();
    await page.getByRole('button', { name: /^Hold these 2 seats/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Pay for your seats' })).toBeVisible({ timeout: 20_000 });
    await scan('/seats (paying)');
    const visa = page.getByRole('radio', { name: /Visa/ });
    if (phone && !(await visa.isVisible())) await page.getByRole('button', { name: 'Cards and details' }).click();
    await visa.click();
    await page.getByRole('button', { name: /^Pay \$/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'You’re going' })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('button', { name: /^Show the entry code for / })).toHaveCount(2, { timeout: 20_000 });
    await page.waitForTimeout(6000); // the house lights show runs once; read the page after it
    await scan('/orders/:id');
    await page.getByRole('button', { name: /^Show the entry code for / }).first().click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await scan('/orders/:id (entry code)');
    await page.keyboard.press('Escape');
    await page.goto('/tickets');
    await expect(page.locator('li.mt-row:not(.mt-bones)')).toHaveCount(1, { timeout: 20_000 });
    await scan('/tickets (one order)');

    expect(found).toEqual([]);
  });

  test(`axe finds nothing serious in the line with the house lights ${lights}`, async ({ page }) => {
    await lightsOn(page, lights);
    // Held at place 38 of 180, as in the section 10 state: the real line lets this visitor straight in.
    const waiting = (pos: number) => ({ state: 'waiting', position: pos, ahead: pos - 1, etaSeconds: Math.ceil(pos / 25), queueSize: 180, letInPerSec: 25 });
    await page.route('**/events/*/queue', (r) => (r.request().method() === 'POST' ? r.fulfill({ json: { queueToken: 'held.token', ...waiting(120) } }) : r.continue()));
    await page.route('**/events/*/queue/status', (r) => r.fulfill({ json: waiting(38) }));
    const { found, scan } = await scanner(page, ['color-contrast']);
    await page.goto('/');
    await page.getByRole('button', { name: 'Get in line' }).click();
    await expect(page).toHaveURL(/\/queue$/);
    await expect(page.locator('h1').first()).toBeVisible({ timeout: 20_000 });
    await scan('/queue (waiting)');
    expect(found).toEqual([]);

    // Every word here is printed on the yellow cloth, which axe cannot measure: it is drawn in the canvas, and its
    // stand-in without 3D is a fixed element, which axe leaves out of its background stack. So the contrast of each
    // piece of text is computed against the cloth's own yellow, with the WCAG formula and thresholds.
    const low = await page.evaluate(() => {
      const yellow = getComputedStyle(document.documentElement).getPropertyValue('--yellow').trim();
      const rgb = (c: string) => {
        const k = document.createElement('i');
        k.style.color = c;
        document.body.append(k);
        const m = getComputedStyle(k).color.match(/[\d.]+/g)!.map(Number);
        k.remove();
        return m;
      };
      const lum = ([r, g, b]: number[]) => {
        const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!);
      };
      const bg = lum(rgb(yellow));
      const out: string[] = [];
      let checked = 0;
      const walker = document.createTreeWalker(document.querySelector('.qu')!, NodeFilter.SHOW_TEXT);
      for (let t = walker.nextNode(); t; t = walker.nextNode()) {
        const el = t.parentElement!;
        if (!t.textContent!.trim() || !el.checkVisibility() || el.closest('[aria-hidden="true"], .you, button, [role="switch"]')) continue;
        checked++;
        const s = getComputedStyle(el);
        const fg = lum(rgb(s.color));
        const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
        const px = parseFloat(s.fontSize);
        const large = px >= 24 || (px >= 18.66 && Number(s.fontWeight) >= 700);
        if (ratio < (large ? 3 : 4.5)) out.push(`${el.className || el.tagName}: ${ratio.toFixed(2)}`);
      }
      return { out, checked };
    });
    expect(low.checked).toBeGreaterThan(8); // the place, the facts, the notes: the walk really read the page
    expect(low.out).toEqual([]);
  });
}
