import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { Scanner } from '@/content/scanner';
import type { BackgroundRequest, BackgroundResponses, TabRequest } from '@/lib/messages';

declare global {
  // One copy per page. Injecting again ("Scan this page" on an enabled site) stops the old copy and starts afresh.
  var __javbuddyCompanion: { destroy(): void } | undefined;
}

/** How often to check whether the extension is still there (it was reloaded, updated or removed). */
const ALIVE_CHECK_MS = 5000;

/**
 * Registered at runtime, never in the manifest: the background registers it for the sites the user enabled, and the
 * popup injects it once into the current tab for "Scan this page".
 *
 * WXT's ContentScriptContext isn't used for teardown: it listens for a DOM event the page can dispatch too (anyone who
 * knows the extension's ID can), which would let a page switch the companion off. Instead the script checks for the
 * extension itself, and a newer copy stops an older one through the isolated world's own global.
 */
export default defineContentScript({
  registration: 'runtime',
  // WXT would otherwise announce each start to the page with window.postMessage, extension ID included.
  noScriptStartedPostMessage: true,
  main() {
    globalThis.__javbuddyCompanion?.destroy();

    let scanner: Scanner | null = null;
    let stopped = false;
    /** Bumped by every (re)start, so a start that was overtaken while it waited gives up. */
    let generation = 0;

    const alive = () => !stopped && browser.runtime?.id != null;

    /** Messages to the background fail once the extension is gone; that's an answer, not an exception. */
    async function send<R extends BackgroundRequest>(message: R): Promise<BackgroundResponses[R['type']] | undefined> {
      if (!alive()) return undefined;
      try {
        return await browser.runtime.sendMessage(message);
      } catch {
        if (browser.runtime?.id == null) stop();
        return undefined;
      }
    }

    const start = async () => {
      const gen = ++generation;
      const config = await send({ type: 'get-config' });
      if (!config?.configured || !alive() || gen !== generation) return;
      const unavailable = { ok: false as const, error: 'The extension is not available: reload the page.' };
      const current = new Scanner(config.prefs, {
        getStatuses: async (codes, refresh) => (await send({ type: 'get-statuses', codes, refresh })) ?? unavailable,
        add: async (code) => (await send({ type: 'add-movie', code })) ?? unavailable,
        poster: async (code) => (await send({ type: 'get-poster', code })) ?? null,
        report: (summary) => void send({ type: 'page-summary', summary }),
      });
      scanner = current;
      current.observe(); // before the scan, so nothing added while it waits for its answer is missed
      await current.scan(document.body);
    };

    const rescan = async () => {
      scanner?.destroy();
      scanner = null;
      if (alive()) await start();
    };

    const onMessage = (message: TabRequest, _sender: unknown, sendResponse: (r: unknown) => void) => {
      if (message.type === 'get-page-codes') {
        sendResponse({ codes: scanner?.pageCodes() ?? [], error: scanner?.lastError ?? null });
        return false;
      }
      if (message.type === 'rescan') {
        rescan().then(
          () => sendResponse(undefined),
          () => sendResponse(undefined),
        );
        return true;
      }
      return false;
    };

    const timer = window.setInterval(() => {
      if (browser.runtime?.id == null) stop();
    }, ALIVE_CHECK_MS);

    function stop() {
      if (stopped) return;
      stopped = true;
      window.clearInterval(timer);
      try {
        browser.runtime.onMessage.removeListener(onMessage);
      } catch {
        // the extension is already gone
      }
      scanner?.destroy();
      scanner = null;
      if (globalThis.__javbuddyCompanion === self) globalThis.__javbuddyCompanion = undefined;
    }

    const self = { destroy: stop };
    globalThis.__javbuddyCompanion = self;
    browser.runtime.onMessage.addListener(onMessage);

    void start().catch(() => {});
  },
});
