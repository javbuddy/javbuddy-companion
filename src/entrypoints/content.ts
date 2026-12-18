import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { Scanner } from '@/content/scanner';
import { sendToBackground, type TabRequest } from '@/lib/messages';

declare global {
  // Set once per page, so injecting again ("Scan this page" on an enabled site) rescans instead of doubling badges.
  var __javbuddyCompanion: { rescan(): Promise<void> } | undefined;
}

/**
 * Registered at runtime, never in the manifest: the background registers it for the sites the user enabled, and the
 * popup injects it once into the current tab for "Scan this page".
 */
export default defineContentScript({
  registration: 'runtime',
  async main(ctx) {
    if (globalThis.__javbuddyCompanion) {
      await globalThis.__javbuddyCompanion.rescan();
      return;
    }

    let scanner: Scanner | null = null;

    const start = async () => {
      const config = await sendToBackground({ type: 'get-config' });
      if (!config.configured) return;
      scanner = new Scanner(config.prefs, {
        getStatuses: (codes) => sendToBackground({ type: 'get-statuses', codes }),
        add: (code) => sendToBackground({ type: 'add-movie', code }),
        poster: (code) => sendToBackground({ type: 'get-poster', code }),
        report: (summary) => void sendToBackground({ type: 'page-summary', summary }).catch(() => {}),
      });
      await scanner.scan(document.body);
      scanner.observe();
    };

    const rescan = async () => {
      scanner?.destroy();
      scanner = null;
      await start();
    };

    globalThis.__javbuddyCompanion = { rescan };

    const onMessage = (message: TabRequest, _sender: unknown, sendResponse: (r: unknown) => void) => {
      if (message.type === 'get-page-codes') {
        sendResponse({ codes: scanner?.pageCodes() ?? [], error: scanner?.lastError ?? null });
        return false;
      }
      if (message.type === 'rescan') {
        rescan().then(() => sendResponse(undefined));
        return true;
      }
      return false;
    };
    browser.runtime.onMessage.addListener(onMessage);

    // The extension was reloaded or updated: this copy can no longer talk to it, so clean up.
    ctx.onInvalidated(() => {
      browser.runtime.onMessage.removeListener(onMessage);
      scanner?.destroy();
      globalThis.__javbuddyCompanion = undefined;
    });

    await start();
  },
});
