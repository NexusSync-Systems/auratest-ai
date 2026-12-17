import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, devices } from 'playwright';

const [configFile, output = 'test-results/mobile-withdrawal', submitFlag] = process.argv.slice(2);
if (!configFile || (submitFlag && submitFlag !== '--submit-test-order')) {
  throw new Error('Použití: node scripts/test-mobile-withdrawal.mjs config.json [výstup] [--submit-test-order]');
}

const config = JSON.parse(await readFile(configFile, 'utf8'));
const shop = new URL(config.shopUrl);
if (!['http:', 'https:'].includes(shop.protocol) || shop.username || shop.password) {
  throw new Error('shopUrl musí být adresa testovacího e-shopu bez přihlašovacích údajů.');
}
if (!config.orderReference || !config.orderField || !config.successText) {
  throw new Error('Zadej orderReference, přístupný popisek orderField a successText.');
}
const submit = submitFlag === '--submit-test-order';
const inbox = submit ? new URL(config.inboxUrl) : null;
if (submit && (!['http:', 'https:'].includes(inbox.protocol) || inbox.username || inbox.password
  || !config.messageSelector || !config.messageText)) {
  throw new Error('Pro odeslání testovací objednávky zadej inboxUrl, messageSelector a messageText.');
}
const timeout = 10000;
await mkdir(output, { recursive: true, mode: 0o700 });
const result = { mode: submit ? 'test-submission' : 'preview', startedAt: new Date().toISOString(), steps: [] };
const browser = await chromium.launch(process.env.PLAYWRIGHT_CHROME
  ? { executablePath: process.env.PLAYWRIGHT_CHROME }
  : {});
let page;
let currentStep;

async function step(name, work) {
  currentStep = name;
  const start = Date.now();
  await work();
  result.steps.push({ name, durationMs: Date.now() - start, status: 'passed' });
}

try {
  const context = await browser.newContext({
    ...devices['Pixel 7'],
    locale: 'cs-CZ',
    serviceWorkers: 'block',
    storageState: config.storageState,
  });
  const origins = new Set([shop.origin, ...(inbox ? [inbox.origin] : [])]);
  await context.route('**/*', (route) => {
    const request = route.request();
    if (request.isNavigationRequest() && !origins.has(new URL(request.url()).origin)) {
      return route.abort();
    }
    return route.continue();
  });
  page = await context.newPage();
  page.setDefaultTimeout(timeout);

  await step('Otevření e-shopu na mobilu', () => page.goto(shop.href, { waitUntil: 'domcontentloaded', timeout }));
  await step('Otevření formuláře odstoupení', async () => {
    const name = config.entryText || 'Odstoupit od smlouvy';
    await page.getByRole('link', { name, exact: true })
      .or(page.getByRole('button', { name, exact: true })).click();
  });
  const confirmation = page.getByRole('button', {
    name: config.confirmText || 'Potvrdit odstoupení od smlouvy',
    exact: true,
  });
  await step('Vyplnění testovacího formuláře', async () => {
    await page.getByLabel(config.orderField, { exact: true }).fill(config.orderReference);
    for (const [label, value] of Object.entries(config.fields || {})) {
      await page.getByLabel(label, { exact: true }).fill(value);
    }
    await confirmation.waitFor({ state: 'visible' });
  });

  if (submit) {
    const inboxPage = await context.newPage();
    inboxPage.setDefaultTimeout(timeout);
    const message = inboxPage.locator(config.messageSelector)
      .filter({ hasText: config.messageText })
      .filter({ hasText: config.orderReference });
    const shopPage = page;
    page = inboxPage;
    await step('Ověření čisté testovací schránky', async () => {
      await inboxPage.goto(inbox.href, { waitUntil: 'domcontentloaded', timeout });
      if (config.inboxReadySelector) await inboxPage.locator(config.inboxReadySelector).waitFor({ state: 'attached' });
      if (await message.count()) throw new Error('Potvrzení pro tuto objednávku už v testovací schránce existuje.');
    });
    page = shopPage;
    await step('Odeslání a potvrzení odstoupení na webu', async () => {
      if (new URL(page.url()).origin !== shop.origin) throw new Error('Formulář není na testovacím webu.');
      await confirmation.click();
      await page.getByText(config.successText, { exact: true }).waitFor();
    });
    page = inboxPage;
    await step('Doručení potvrzení pro testovací objednávku', async () => {
      for (let attempt = 0; attempt < 12; attempt += 1) {
        await inboxPage.reload({ waitUntil: 'domcontentloaded', timeout });
        try {
          await message.first().waitFor({ state: 'visible', timeout: 5000 });
          return;
        } catch (error) {
          if (error.name !== 'TimeoutError') throw error;
        }
      }
      throw new Error('Potvrzení pro tuto testovací objednávku se ve schránce neobjevilo.');
    });
  }
  result.status = submit ? 'passed' : 'preview-only';
} catch (error) {
  result.status = 'failed';
  result.steps.push({ name: currentStep || 'Příprava prohlížeče', status: 'failed' });
  if (page) {
    await page.screenshot({ path: join(output, 'failed.png'), timeout }).catch(() => {});
  }
  console.error(`Selhal krok „${currentStep || 'Příprava prohlížeče'}“ (${error.name}).`);
  process.exitCode = 1;
} finally {
  await browser.close();
  result.finishedAt = new Date().toISOString();
  await writeFile(join(output, 'report.json'), JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
  console.log(join(output, 'report.json'));
}
