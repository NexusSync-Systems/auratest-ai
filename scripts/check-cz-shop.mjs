import { readFile } from 'node:fs/promises';
import { chromium, devices } from 'playwright';
import AxeBuilder from '@axe-core/playwright';

const file = process.argv[2];
if (!file) throw new Error('Zadej JSON konfiguraci testovacího prostředí.');
const { consent, checkout, storageState } = JSON.parse(await readFile(file, 'utf8'));
if (!consent && !checkout?.length) throw new Error('Nastav consent nebo alespoň jednu stránku checkout.');
const browser = await chromium.launch(process.env.PLAYWRIGHT_CHROME
  ? { executablePath: process.env.PLAYWRIGHT_CHROME }
  : {});
const mobile = { ...devices['Pixel 7'], locale: 'cs-CZ' };
const timeout = 10000;
const report = {};

async function load(page, target, reload = false) {
  const options = { waitUntil: 'domcontentloaded', timeout };
  const response = reload ? await page.reload(options) : await page.goto(target, options);
  if (!response?.ok()) throw new Error('Testovací stránka se nenačetla.');
}

try {
  if (consent) {
    const { url, accept, settings, withdraw, trackers, waitMs = 3000 } = consent;
    if (![url, accept, settings, withdraw].every((value) => typeof value === 'string' && value)
      || !Array.isArray(trackers) || !trackers.length
      || trackers.some((host) => !/^[a-z0-9.-]+$/i.test(host))
      || !Number.isInteger(waitMs) || waitMs < 250 || waitMs > 15000) {
      throw new Error('Nastav URL, tři selektory, domény volitelných trackerů a dobu čekání 250–15000 ms.');
    }
    const context = await browser.newContext({ ...mobile, serviceWorkers: 'block' });
    const page = await context.newPage();
    page.setDefaultTimeout(timeout);
    const observed = new Set();
    context.on('request', (request) => {
      const host = new URL(request.url()).hostname.toLowerCase();
      if (trackers.some((value) => host === value.toLowerCase() || host.endsWith('.' + value.toLowerCase()))) {
        observed.add(host);
      }
    });
    try {
      await load(page, url);
      await page.locator(accept).click();
      observed.clear();
      await load(page, url, true);
      await page.waitForTimeout(waitMs);
      const afterAccept = [...observed];
      await page.locator(settings).click();
      observed.clear();
      await page.locator(withdraw).click();
      await page.waitForTimeout(waitMs);
      const afterWithdraw = [...observed];
      observed.clear();
      await load(page, url, true);
      await page.waitForTimeout(waitMs);
      const afterReload = [...observed];
      report.cookies = {
        afterAccept, afterWithdraw, afterReload, waitMs,
        status: afterWithdraw.length || afterReload.length ? 'review'
          : afterAccept.length ? 'no-matching-requests' : 'inconclusive',
      };
    } finally {
      await context.close();
    }
  }

  if (checkout?.length) {
    const context = await browser.newContext({ ...mobile, storageState });
    const page = await context.newPage();
    page.setDefaultTimeout(timeout);
    report.checkout = [];
    for (const { url, name, tabTargets = [] } of checkout) {
      await load(page, url);
      const remaining = new Set(tabTargets);
      const reachable = [];
      for (let step = 0; step < 60 && remaining.size; step += 1) {
        await page.keyboard.press('Tab');
        for (const selector of remaining) {
          if (await page.locator(':focus').and(page.locator(selector)).count()) {
            reachable.push(selector);
            remaining.delete(selector);
          }
        }
      }
      const { violations } = await new AxeBuilder({ page }).analyze();
      report.checkout.push({
        name: name || new URL(url).pathname,
        reachable,
        notReachedByTab: [...remaining],
        axe: violations.map(({ id, impact, nodes }) => ({ id, impact, affectedNodes: nodes.length })),
      });
    }
  }
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
