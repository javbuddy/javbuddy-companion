import { browser } from 'wxt/browser';
import { getQueueStatus, type CodeLibraryStatus } from '@/lib/api';
import { sendToTab, type CodeInfo } from '@/lib/messages';
import { getConnection } from '@/lib/settings';
import { CONTENT_SCRIPT_FILE, disableSite, enableSite, siteEnabledBy, sitePattern } from '@/lib/sites';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const STATUS_ORDER: CodeLibraryStatus[] = ['got', 'downloading', 'wanted', 'deleted', 'untracked'];
const GLYPH: Record<CodeLibraryStatus, string> = { got: '✓', wanted: '★', downloading: '↓', deleted: '✕', untracked: '+' };

function showError(message: string | null) {
  $('error').hidden = !message;
  $('error').textContent = message ?? '';
}

async function activeTab() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function loadPageCodes(tabId: number): Promise<boolean> {
  try {
    const { codes, error } = await sendToTab(tabId, { type: 'get-page-codes' });
    showError(error);
    renderCodes(codes);
    return true;
  } catch {
    // No content script in this tab (not enabled and not scanned).
    return false;
  }
}

function renderCodes(codes: CodeInfo[]) {
  $('codes').hidden = codes.length === 0;
  $('codes-title').textContent = `${codes.length} code${codes.length === 1 ? '' : 's'} on this page`;
  const sorted = [...codes].sort(
    (a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || a.code.localeCompare(b.code),
  );
  $('code-list').replaceChildren(
    ...sorted.map((info) => {
      const li = document.createElement('li');
      const dot = document.createElement('span');
      dot.className = `dot ${info.status}`;
      dot.textContent = GLYPH[info.status];
      dot.title = info.status;
      const code = document.createElement('span');
      code.className = 'code';
      code.textContent = info.matchedCode ?? info.code;
      const title = document.createElement('span');
      title.className = 'title';
      title.textContent = info.title ?? '';
      li.append(dot, code, title);
      if (info.webUrl) {
        li.title = 'Open in Javbuddy';
        li.addEventListener('click', () => void browser.tabs.create({ url: info.webUrl! }));
      }
      return li;
    }),
  );
}

async function main() {
  $('options').addEventListener('click', () => void browser.runtime.openOptionsPage());
  $('open-options').addEventListener('click', () => void browser.runtime.openOptionsPage());

  const conn = await getConnection();
  if (!conn) {
    $('setup').hidden = false;
    return;
  }

  const javbuddy = $<HTMLAnchorElement>('open-javbuddy');
  javbuddy.hidden = false;
  javbuddy.addEventListener('click', (e) => {
    e.preventDefault();
    void browser.tabs.create({ url: `${conn.baseUrl}/` });
  });

  getQueueStatus(conn).then(
    (q) => {
      const active = q.queued + q.downloading;
      $('queue').textContent = active > 0 ? `${active} download${active === 1 ? '' : 's'} active` : 'No active downloads';
      if (q.errors > 0) $('queue').textContent += ` · ${q.errors} with errors`;
    },
    (e: Error) => showError(e.message),
  );

  const tab = await activeTab();
  const pattern = sitePattern(tab?.url);
  if (!tab?.id || !pattern) {
    $('unsupported').hidden = false;
    return;
  }
  const tabId = tab.id;

  $('site').hidden = false;
  $('site-name').textContent = new URL(tab.url!).host;
  const enabledBy = await siteEnabledBy(pattern);
  $('enable').hidden = enabledBy !== null;
  // Access for all sites is Chrome's to change (the extension's "Site access" setting), not this site's alone.
  $('disable').hidden = enabledBy !== 'site';
  $('site-state').textContent =
    enabledBy === 'site'
      ? 'Enabled: codes are marked on every page of this site.'
      : enabledBy === 'all'
        ? 'Enabled on all sites (Chrome\'s site access for this extension): codes are marked on every page.'
        : 'Not enabled. Enable it to mark codes on every visit, or scan just this page.';

  $('enable').addEventListener('click', async () => {
    // permissions.request must run straight from the click. The background then registers the content script and
    // runs it in this tab, so nothing to do here once it's granted.
    const granted = await enableSite(pattern);
    if (granted) window.close();
  });

  $('disable').addEventListener('click', async () => {
    await disableSite(pattern);
    window.close();
  });

  $('scan').addEventListener('click', async () => {
    try {
      // activeTab grants this tab for now, so no stored permission is needed.
      await browser.scripting.executeScript({ target: { tabId }, files: [CONTENT_SCRIPT_FILE] });
      // Give the batch request a moment, then show what was found.
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 250));
        const { codes, error } = await sendToTab(tabId, { type: 'get-page-codes' });
        if (codes.length > 0 || error) {
          showError(error);
          renderCodes(codes);
          return;
        }
      }
      $('codes').hidden = false;
      $('codes-title').textContent = 'No codes found on this page';
      $('code-list').replaceChildren();
    } catch (e) {
      showError(`Couldn't scan this page: ${(e as Error).message}`);
    }
  });

  await loadPageCodes(tabId);
}

void main();
