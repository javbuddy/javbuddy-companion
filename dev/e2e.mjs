// Smoke test: loads the E2E build into Chromium, points it at the mock Javbuddy, opens the test page and checks the
// chips, the hover card, "Add to wanted" and the toolbar count.
//
//   npm run build:e2e && npm run e2e        (CHROME_PATH overrides the browser, default chromium-browser)
import { execSync, spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

// EXTENSION_PATH tests another build of the same extension (e.g. spike/scalajs/target/extension).
const extensionPath = process.env.EXTENSION_PATH ?? fileURLToPath(new URL('../.output/chrome-mv3-e2e', import.meta.url));
const mock = spawn(process.execPath, [fileURLToPath(new URL('./mock-javbuddy.mjs', import.meta.url))], { stdio: 'pipe' });
process.on('exit', () => mock.kill());
mock.stdout.on('data', (d) => process.env.E2E_VERBOSE && process.stdout.write(`[mock] ${d}`));
await sleep(500);

const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures.push(name);
};

const executablePath = process.env.CHROME_PATH ?? execSync('command -v chromium-browser || command -v chromium || command -v google-chrome', { shell: '/bin/sh' }).toString().trim();
const browser = await puppeteer.launch({
  executablePath,
  headless: process.env.HEADFUL ? false : 'new',
  enableExtensions: [extensionPath],
  // Ubuntu 24.04 runners block the user namespaces Chrome's sandbox needs, so CI runs it without.
  args: ['--no-first-run', '--no-default-browser-check', ...(process.env.CI ? ['--no-sandbox'] : [])],
});

try {
  const workerTarget = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('/background.js'));
  const worker = await workerTarget.worker();
  const extensionId = new URL(workerTarget.url()).host;

  // Configure the extension as the options page would.
  await worker.evaluate(async () => {
    await chrome.storage.local.set({ connection: { baseUrl: 'http://127.0.0.1:8099', apiKey: 'dev-key' } });
  });
  await sleep(300);
  const registered = await worker.evaluate(() => chrome.scripting.getRegisteredContentScripts());
  check('content script registered for the granted site', registered.length === 1, JSON.stringify(registered.map((r) => r.matches)));

  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:8098/', { waitUntil: 'load' });
  await page.waitForSelector('[data-javbuddy-mark]', { timeout: 8000 });
  await sleep(2500); // let the "added later" content arrive and be scanned

  const badges = await page.$$eval('[data-javbuddy-mark]', (els) =>
    els.map((e) => ({ code: e.dataset.code, text: e.textContent, status: e.dataset.status, chip: e.style.backgroundColor !== '' })),
  );
  const statusOf = (code) => badges.find((b) => b.code === code)?.status;
  check('got chip', statusOf('ABP-123') === 'got');
  check('wanted chip', statusOf('IPX-456') === 'wanted');
  check('downloading chip', statusOf('MIDV-789') === 'downloading');
  check('deleted chip', statusOf('STARS-321') === 'deleted');
  check('untracked code is plain (no chip) by default', statusOf('JUQ-999') === 'untracked' && !badges.find((b) => b.code === 'JUQ-999').chip);
  check('got code is a chip', badges.find((b) => b.code === 'ABP-123').chip);
  check('chip holds the page\'s own text', badges.find((b) => b.code === 'ABP-123').text === 'ABP-123');
  check('fuzzy code matched by server', statusOf('118ABP-0123') === 'got');
  check('FC2 spelled with spaces', badges.filter((b) => b.code === 'FC2-PPV-1234567').length === 2);
  check('codes added after load are marked', !!statusOf('SONE-200') || !!statusOf('NEW-100'), badges.map((b) => b.code).join(','));
  const falsePositives = ['UTF-8', 'COVID-19', 'SHA-256', 'ISO-9001', 'RTX-4090'].filter((c) => badges.some((b) => b.code === c));
  check('no false positives from the denylist', falsePositives.length === 0, falsePositives.join(','));
  const inTextarea = await page.$eval('textarea', (t) => t.value);
  check('textarea untouched', inTextarea === 'ABP-123 in a textarea is left alone');
  const linkText = await page.$eval('a[href="https://example.com/abp-123"]', (a) => a.textContent);
  check('link text intact around the chip', linkText === '[Group] ABP-123 1080p.mp4', linkText);

  // Hovering a chip inside a link opens the card; the link itself is left to work as a link.
  const linkChip = await page.$('a[href="https://example.com/abp-123"] [data-javbuddy-mark]');
  await linkChip.hover();
  await page.waitForSelector('[data-javbuddy-card]', { timeout: 3000 });
  const linkClickFollows = await page.$eval('a[href="https://example.com/abp-123"] [data-javbuddy-mark]', (m) => {
    // Note whether the extension blocked the click by the time it reaches the link, then stop the navigation.
    let followed = false;
    m.closest('a').addEventListener('click', (e) => { followed = !e.defaultPrevented; e.preventDefault(); }, { once: true });
    m.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    return followed;
  });
  check('a chip inside a link still follows the link', linkClickFollows);
  const card = await page.$eval('[data-javbuddy-card]', (c) => c.shadowRoot.querySelector('.card').innerText);
  check('card shows title and media info', card.includes('A movie you already have') && card.includes('1920x1080'), card.replace(/\n/g, ' | '));
  await sleep(500);
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/page-card.png` });
  const posterSet = await page.$eval('[data-javbuddy-card]', (c) => c.shadowRoot.querySelector('.poster').style.backgroundImage.startsWith('url("data:image/'));
  check('poster loaded through the background as a data URL', posterSet);
  await page.keyboard.press('Escape');

  // Add an untracked code to the wanted list from its card (click a code outside a link: pins the card).
  await page.mouse.move(0, 0);
  await sleep(500);
  const juq = await page.evaluateHandle(() => [...document.querySelectorAll('li [data-javbuddy-mark]')].find((m) => m.dataset.code === 'JUQ-999'));
  await juq.asElement().click();
  await page.waitForSelector('[data-javbuddy-card]');
  const addButton = await page.evaluateHandle(() =>
    [...document.querySelector('[data-javbuddy-card]').shadowRoot.querySelectorAll('button')].find((b) => b.textContent === 'Add to wanted'),
  );
  await addButton.asElement().click();
  await page.waitForFunction(
    () => [...document.querySelectorAll('[data-javbuddy-mark]')].filter((m) => m.dataset.code === 'JUQ-999').every((m) => m.dataset.status === 'wanted' && m.style.backgroundColor !== ''),
    { timeout: 5000 },
  );
  check('add to wanted turns every JUQ-999 into a wanted chip', true);

  // Toolbar badge text for the tab.
  const tabBadge = await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'http://127.0.0.1:8098/*' });
    return chrome.action.getBadgeText({ tabId: tab.id });
  });
  check('toolbar badge shows the number of codes', Number(tabBadge) >= 10, tabBadge);

  // Content scripts must not be able to read the API key.
  const keyVisible = await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'http://127.0.0.1:8098/*' });
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: async () => {
        try {
          return JSON.stringify(await chrome.storage.local.get(null));
        } catch (e) {
          return `error: ${e.message}`;
        }
      },
    });
    return res.result;
  });
  check('API key unreadable from content scripts', !String(keyVisible).includes('dev-key'), String(keyVisible).slice(0, 80));

  // The popup, opened as a page.
  const popup = await browser.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.waitForFunction(() => document.getElementById('queue').textContent.length > 0, { timeout: 5000 });
  if (process.env.SCREENSHOTS) {
    await popup.setViewport({ width: 360, height: 220 });
    await popup.screenshot({ path: `${process.env.SCREENSHOTS}/popup.png` });
  }
  check('popup reads the queue status', (await popup.$eval('#queue', (e) => e.textContent)).includes('download'));

  // A wrong key is reported, not swallowed.
  const options = await browser.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  await options.waitForFunction(() => document.getElementById('base-url').value !== '');
  await options.$eval('#api-key', (e) => (e.value = 'wrong'));
  await options.click('#test');
  await options.waitForFunction(() => !document.getElementById('connection-msg').hidden && !/Testing/.test(document.getElementById('connection-msg').textContent));
  const msg = await options.$eval('#connection-msg', (e) => e.textContent);
  if (process.env.SCREENSHOTS) await options.screenshot({ path: `${process.env.SCREENSHOTS}/options.png`, fullPage: true });
  check('options reports a rejected key', msg.includes('rejected the API key'), msg);
} catch (e) {
  failures.push(String(e));
  console.error(e);
} finally {
  await browser.close();
  mock.kill();
}

console.log(failures.length === 0 ? '\nAll checks passed.' : `\n${failures.length} check(s) failed.`);
process.exit(failures.length === 0 ? 0 : 1);
