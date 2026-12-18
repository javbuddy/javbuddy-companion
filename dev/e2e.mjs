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
  // Record every postMessage the page receives: the extension must not announce itself (or its ID) there.
  await page.evaluateOnNewDocument(() => {
    window.__messages = [];
    window.addEventListener('message', (e) => window.__messages.push(JSON.stringify(e.data) ?? String(e.data)));
  });
  await page.goto('http://127.0.0.1:8098/', { waitUntil: 'load' });
  await page.waitForSelector('[data-javbuddy-mark]', { timeout: 8000 });
  await sleep(2500); // let the "added later" content arrive and be scanned

  // Chips carry no data-* attributes the page could read, so a chip's status is read off its colour, as a user would.
  const chips = () =>
    page.$$eval('[data-javbuddy-mark]', (els) => {
      const byColour = {
        'rgb(227, 241, 228)': 'got',
        'rgb(251, 239, 217)': 'wanted',
        'rgb(225, 236, 249)': 'downloading',
        'rgb(236, 236, 236)': 'deleted',
        'rgb(239, 239, 239)': 'untracked',
      };
      return els.map((e) => {
        const bg = e.style.backgroundColor;
        return { text: e.textContent, status: bg ? byColour[bg] ?? bg : 'plain', title: e.title, attrs: e.getAttributeNames() };
      });
    });
  let badges = await chips();
  const statusOf = (text) => badges.find((b) => b.text === text)?.status;
  check('got chip', statusOf('ABP-123') === 'got');
  check('wanted chip', statusOf('IPX-456') === 'wanted');
  check('downloading chip', statusOf('MIDV-789') === 'downloading');
  check('deleted chip', statusOf('STARS-321') === 'deleted');
  check('untracked code is plain (no chip) by default', statusOf('JUQ-999') === 'plain');
  check('fuzzy code matched by server', statusOf('118ABP-0123') === 'got');
  check('FC2 spelled with spaces', badges.filter((b) => /^FC2.PPV.1234567$/.test(b.text) && b.status === 'got').length === 2);
  check('codes added after load are marked, though the page never stops changing', !!statusOf('SONE-200') || !!statusOf('NEW-100'), badges.map((b) => b.text).join(','));
  const rapid = Array.from({ length: 20 }, (_, i) => `RPD-${100 + i}`).filter((c) => !statusOf(c));
  check('codes added while the first lookup was under way are marked', rapid.length === 0, `missing ${rapid.join(',')}`);
  const falsePositives = ['UTF-8', 'COVID-19', 'SHA-256', 'ISO-9001', 'RTX-4090'].filter((c) => badges.some((b) => b.text === c));
  check('no false positives from the denylist', falsePositives.length === 0, falsePositives.join(','));
  const inTextarea = await page.$eval('textarea', (t) => t.value);
  check('textarea untouched', inTextarea === 'ABP-123 in a textarea is left alone');
  const linkText = await page.$eval('a[href="https://example.com/abp-123"]', (a) => a.textContent);
  check('link text intact around the chip', linkText === '[Group] ABP-123 1080p.mp4', linkText);

  // What the page can learn from the chips: their colour, but no codes, statuses or titles in attributes.
  const leaky = badges.filter((b) => b.attrs.some((a) => a !== 'data-javbuddy-mark' && a !== 'style' && a !== 'title'));
  check('chips carry no data attributes', leaky.length === 0, JSON.stringify(leaky[0]?.attrs));
  check('chip tooltips hold no movie titles', !badges.some((b) => b.title.includes('A movie you already have')), badges.find((b) => b.text === 'ABP-123')?.title);
  const messages = await page.evaluate(() => window.__messages);
  check('the page gets no postMessage naming the extension', !messages.some((m) => m.includes(extensionId)), messages.find((m) => m.includes(extensionId)));

  // The card's shadow root is closed, so the test reads and clicks it through DevTools, as a user's mouse would.
  const cdp = await page.createCDPSession();
  async function cardNodes(match) {
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const found = [];
    const walk = (n, inCard) => {
      const attrs = n.attributes ?? [];
      const isHost = attrs.includes('data-javbuddy-card');
      if (inCard && match(n)) found.push(n);
      for (const c of n.children ?? []) walk(c, inCard);
      for (const sr of n.shadowRoots ?? []) walk(sr, inCard || isHost);
    };
    walk(root, false);
    return found;
  }
  const hasClass = (cls) => (n) => {
    const a = n.attributes ?? [];
    const i = a.indexOf('class');
    return i >= 0 && a[i + 1].split(' ').includes(cls);
  };
  async function onNode(node, fn) {
    const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: node.backendNodeId });
    const { result } = await cdp.send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: fn, returnByValue: true });
    return result.value;
  }
  const cardText = async () => {
    const [card] = await cardNodes(hasClass('card'));
    return card ? onNode(card, 'function () { return this.innerText; }') : null;
  };
  const posterImage = async () => {
    const [poster] = await cardNodes(hasClass('poster'));
    return poster ? onNode(poster, 'function () { return this.style.backgroundImage; }') : null;
  };
  async function clickCardButton(label) {
    const buttons = await cardNodes((n) => n.localName === 'button');
    for (const b of buttons) {
      if ((await onNode(b, 'function () { return this.textContent; }')) !== label) continue;
      const { model } = await cdp.send('DOM.getBoxModel', { backendNodeId: b.backendNodeId });
      const [x1, y1, , , x3, y3] = model.content;
      await page.mouse.click((x1 + x3) / 2, (y1 + y3) / 2);
      return true;
    }
    return false;
  }
  // Scans wait for the page to settle, at most 1.5 s (the test page's clock never lets it), then for the lookup.
  const settled = (fn, ...args) => page.waitForFunction(fn, { timeout: 5000, polling: 100 }, ...args).catch(() => {});
  const chipHandle = (selector, text) =>
    page.evaluateHandle((sel, t) => [...document.querySelectorAll(sel)].find((m) => m.textContent === t), selector, text).then((h) => h.asElement());

  // Hovering a chip inside a link opens the card; the link itself is left to work as a link.
  await (await page.$('a[href="https://example.com/abp-123"] [data-javbuddy-mark]')).hover();
  await page.waitForSelector('[data-javbuddy-card]', { timeout: 3000 });
  check('the page cannot reach into the card', await page.$eval('[data-javbuddy-card]', (c) => c.shadowRoot === null));
  const linkClickFollows = await page.$eval('a[href="https://example.com/abp-123"] [data-javbuddy-mark]', (m) => {
    // Note whether the extension blocked the click by the time it reaches the link, then stop the navigation.
    let followed = false;
    m.closest('a').addEventListener('click', (e) => { followed = !e.defaultPrevented; e.preventDefault(); }, { once: true });
    m.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    return followed;
  });
  check('a chip inside a link still follows the link', linkClickFollows);
  const card = (await cardText()) ?? '';
  check('card shows title and media info', card.includes('A movie you already have') && card.includes('1920x1080'), card.replace(/\n/g, ' | '));
  await sleep(500);
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/page-card.png` });
  check('poster loaded through the background as a data URL', String(await posterImage()).startsWith('url("data:image/'));
  await page.keyboard.press('Escape');
  await page.mouse.move(0, 0);
  await sleep(500);

  // A poster whose content type tries to break out of the CSS url("…") is no poster.
  await (await chipHandle('li [data-javbuddy-mark]', 'EVIL-001')).hover();
  await page.waitForSelector('[data-javbuddy-card]', { timeout: 3000 });
  await sleep(800);
  const evil = await posterImage();
  check('a poster with a hostile content type is refused', evil === '' || evil === null, evil);
  await page.keyboard.press('Escape');
  await page.mouse.move(0, 0);
  await sleep(500);

  // A page script clicking a chip opens nothing (and so can't press "Add to wanted").
  await page.evaluate(() => [...document.querySelectorAll('li [data-javbuddy-mark]')].find((m) => m.textContent === 'JUQ-999').click());
  await sleep(600);
  check('a script click on a chip opens no card', (await page.$('[data-javbuddy-card]')) === null);

  // The status cache keeps answers across batches (the first one, and one for codes added later).
  const cached = await worker.evaluate(async () => Object.keys(await chrome.storage.session.get(null)));
  check('the status cache keeps earlier batches', cached.includes('status:ABP-123') && cached.includes('status:RPD-119'), `${cached.length} entries`);

  // Add an untracked code to the wanted list from its card (a real click on a code outside a link pins the card).
  await (await chipHandle('li [data-javbuddy-mark]', 'JUQ-999')).click();
  await page.waitForSelector('[data-javbuddy-card]');
  check('the add button is there', await clickCardButton('Add to wanted'));
  const allWanted = async (texts) => {
    const b = await chips();
    return texts.every((t) => b.filter((x) => x.text.startsWith(t)).length > 0 && b.filter((x) => x.text.startsWith(t)).every((x) => x.status === 'wanted'));
  };
  const deadline = Date.now() + 5000;
  while (!(await allWanted(['JUQ-999'])) && Date.now() < deadline) await sleep(100);
  check('add to wanted turns every JUQ-999 into a wanted chip', await allWanted(['JUQ-999']));
  while (!(await allWanted(['JUQ-0999'])) && Date.now() < deadline + 2000) await sleep(100);
  check('another spelling of the added code turns wanted too', await allWanted(['JUQ-0999']));
  await page.keyboard.press('Escape');

  // A framework rewrites a decorated text node in place: the chip follows, and no stale copy of the old text stays.
  await page.evaluate(() => (window.liveText.nodeValue = 'Now playing: IPX-456'));
  await settled(() => document.querySelectorAll('#live [data-javbuddy-mark]').length > 0);
  const live = await page.$eval('#live', (el) => ({
    text: el.textContent,
    first: el.firstChild === window.liveText,
    chips: [...el.querySelectorAll('[data-javbuddy-mark]')].map((m) => m.textContent),
  }));
  check('text rewritten in place is shown once, with a new chip', live.text === 'Now playing: IPX-456' && live.chips.join() === 'IPX-456' && live.first, JSON.stringify(live));

  // A forged WXT "newer script started" event must not switch the companion off.
  await page.evaluate((id) => {
    document.dispatchEvent(new CustomEvent(`${id}:content:wxt:content-script-started`, { detail: { contentScriptName: 'content', messageId: 'forged' } }));
  }, extensionId);
  await sleep(300);
  await page.evaluate(() => {
    const p = document.createElement('p');
    p.textContent = 'After the forged event: SSIS-001';
    p.id = 'after-forged';
    document.body.append(p);
  });
  await settled(() => document.querySelectorAll('#after-forged [data-javbuddy-mark]').length > 0);
  badges = await chips();
  const afterForged = await page.$$eval('#after-forged [data-javbuddy-mark]', (els) => els.length);
  check('a forged script-started event leaves the chips working', badges.length > 10 && afterForged === 1, `${badges.length} chips, ${afterForged} new`);

  // Rescanning takes the chips out and puts the page's own text nodes back exactly (nothing merged), then marks again.
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'http://127.0.0.1:8098/*' });
    await chrome.tabs.sendMessage(tab.id, { type: 'rescan' });
  });
  await sleep(1000);
  const pair = await page.evaluate(() => ({
    a: window.pairA.data,
    // normalize() would merge the page's two nodes into one, dropping the second.
    together: window.pairA.isConnected && window.pairB.isConnected && window.pairA.nextSibling === window.pairB,
    liveFirst: document.getElementById('live').firstChild === window.liveText,
    text: document.getElementById('pair').textContent,
    chips: document.querySelectorAll('[data-javbuddy-mark]').length,
  }));
  check('a rescan keeps the page\'s own text nodes', pair.a === 'Pair: ' && pair.together && pair.liveFirst && pair.text === 'Pair: SSIS-001 here', JSON.stringify(pair));
  check('a rescan marks the page again', pair.chips > 10, String(pair.chips));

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

  // Last, since it replaces the worker: when the extension goes away (reload, update, removal), the copy left in the
  // page notices on its own and takes its chips out, leaving the page's text as it was.
  await worker.evaluate(() => chrome.runtime.reload()).catch(() => {});
  await sleep(7000);
  const after = await page.evaluate(() => ({
    chips: document.querySelectorAll('[data-javbuddy-mark]').length,
    link: document.querySelector('a[href="https://example.com/abp-123"]').textContent,
    live: document.getElementById('live').textContent,
  }));
  check(
    'the page is restored once the extension is gone',
    after.chips === 0 && after.link === '[Group] ABP-123 1080p.mp4' && after.live === 'Now playing: IPX-456',
    JSON.stringify(after),
  );
} catch (e) {
  failures.push(String(e));
  console.error(e);
} finally {
  await browser.close();
  mock.kill();
}

console.log(failures.length === 0 ? '\nAll checks passed.' : `\n${failures.length} check(s) failed.`);
process.exit(failures.length === 0 ? 0 : 1);
