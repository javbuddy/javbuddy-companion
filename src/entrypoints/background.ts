import { browser, type Browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { ApiError, addMovie, getStatuses, resolveServerUrl, type CodeStatus, type Connection } from '@/lib/api';
import type { BackgroundRequest, BackgroundResponses, CodeInfo, PageSummary, Result } from '@/lib/messages';
import { getConnection, getPrefs, isConnectionChange } from '@/lib/settings';
import { CONTENT_SCRIPT_FILE, getEnabledSites, syncContentScriptRegistration } from '@/lib/sites';

/**
 * The only context that talks to Javbuddy. MV3 stops this worker whenever it's idle, so nothing important lives in
 * globals: the status cache is in storage.session, and the in-flight map only dedupes concurrent requests.
 */

const STATUS_TTL_MS = 5 * 60_000;
const CACHE_PREFIX = 'status:';
const MAX_POSTER_BYTES = 2 * 1024 * 1024;

interface CachedStatus {
  info: CodeInfo;
  at: number;
}

const inFlight = new Map<string, Promise<CodeInfo>>();

function toInfo(conn: Connection, s: CodeStatus): CodeInfo {
  return {
    code: s.code,
    matchedCode: s.matchedCode,
    status: s.status,
    title: s.title,
    webUrl: resolveServerUrl(conn.baseUrl, s.webUrl),
    jellyfinUrl: s.jellyfinUrl,
    primary: s.primary,
    versionCount: s.versionCount,
  };
}

function fail(e: unknown): { ok: false; error: string; kind?: string } {
  if (e instanceof ApiError) return { ok: false, error: e.message, kind: e.kind };
  return { ok: false, error: (e as Error)?.message ?? String(e) };
}

/** Statuses for the codes, from the session cache where fresh, else in one batched request. */
async function statuses(codes: string[]): Promise<Result<CodeInfo[]>> {
  const unique = [...new Set(codes.map((c) => c.toUpperCase()))];
  const conn = await getConnection();
  if (!conn) return { ok: false, error: 'Javbuddy is not set up yet: open the extension options.', kind: 'not-configured' };

  const cached = (await browser.storage.session.get(unique.map((c) => CACHE_PREFIX + c))) as Record<string, CachedStatus>;
  const now = Date.now();
  const result = new Map<string, Promise<CodeInfo> | CodeInfo>();
  const toFetch: string[] = [];

  for (const code of unique) {
    const hit = cached[CACHE_PREFIX + code];
    if (hit && now - hit.at < STATUS_TTL_MS) result.set(code, hit.info);
    else if (inFlight.has(code)) result.set(code, inFlight.get(code)!);
    else toFetch.push(code);
  }

  if (toFetch.length > 0) {
    const batch = getStatuses(conn, toFetch).then(async (items) => {
      const infos = items.map((s) => toInfo(conn, s));
      await browser.storage.session.set(
        Object.fromEntries(infos.map((info) => [CACHE_PREFIX + info.code.toUpperCase(), { info, at: Date.now() } satisfies CachedStatus])),
      );
      return infos;
    });
    toFetch.forEach((code, i) => {
      const p = batch.then((infos) => infos[i]!);
      inFlight.set(code, p);
      result.set(code, p);
      p.finally(() => inFlight.delete(code)).catch(() => {});
    });
  }

  try {
    const infos = await Promise.all(unique.map((c) => result.get(c)!));
    return { ok: true, value: infos };
  } catch (e) {
    return fail(e);
  }
}

async function add(code: string): Promise<Result<CodeInfo>> {
  const prefs = await getPrefs();
  if (prefs.readOnly) return { ok: false, error: 'Read-only mode is on: adding is turned off in the options.' };
  try {
    await addMovie(await getConnection(), code);
  } catch (e) {
    return fail(e);
  }
  await browser.storage.session.remove(CACHE_PREFIX + code.toUpperCase());
  const fresh = await statuses([code]);
  return fresh.ok ? { ok: true, value: fresh.value[0]! } : fresh;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * The poster thumbnail as a data: URL. Fetched here rather than by an <img> in the page: the page's CSP or mixed
 * content (an https page, an http Javbuddy) would block a direct load. When Javbuddy has no local image it redirects
 * to the remote cover; without access to that host the fetch fails and the card shows no poster.
 */
async function poster(code: string): Promise<string | null> {
  const conn = await getConnection();
  if (!conn) return null;
  // The image routes sit outside /api and need no key. The configured address already holds any path base.
  const url = `${conn.baseUrl}/image-cache/${encodeURIComponent(code)}/poster/thumb`;
  try {
    const response = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(10_000) });
    const type = response.headers.get('content-type') ?? '';
    if (!response.ok || !type.startsWith('image/')) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > MAX_POSTER_BYTES) return null;
    return `data:${type.split(';')[0]};base64,${toBase64(bytes)}`;
  } catch {
    return null;
  }
}

async function showSummary(tabId: number, summary: PageSummary): Promise<void> {
  const text = summary.total === 0 ? '' : summary.total > 999 ? '999+' : String(summary.total);
  const got = summary.byStatus.got ?? 0;
  const lines = Object.entries(summary.byStatus).map(([status, n]) => `${status}: ${n}`);
  await browser.action.setBadgeText({ tabId, text });
  await browser.action.setBadgeBackgroundColor({ tabId, color: got > 0 ? '#2e7d32' : '#5f6368' });
  await browser.action.setTitle({
    tabId,
    title: summary.total === 0 ? 'Javbuddy Companion' : `Javbuddy Companion: ${summary.total} codes\n${lines.join('\n')}`,
  });
}

/** Runs the content script in open tabs of newly enabled sites, so enabling works without a reload. */
async function injectIntoOpenTabs(patterns: string[]): Promise<void> {
  const enabled = new Set(await getEnabledSites());
  const targets = patterns.filter((p) => enabled.has(p));
  if (targets.length === 0) return;
  const tabs = await browser.tabs.query({ url: targets });
  await Promise.all(
    tabs.map((tab) =>
      tab.id === undefined
        ? undefined
        : browser.scripting.executeScript({ target: { tabId: tab.id }, files: [CONTENT_SCRIPT_FILE] }).catch(() => {}),
    ),
  );
}

async function handle(message: BackgroundRequest, sender: Browser.runtime.MessageSender): Promise<unknown> {
  switch (message.type) {
    case 'get-config':
      return { configured: (await getConnection()) !== null, prefs: await getPrefs() } satisfies BackgroundResponses['get-config'];
    case 'get-statuses':
      return statuses(message.codes.slice(0, 5000));
    case 'add-movie':
      return add(message.code);
    case 'get-poster':
      return poster(message.code);
    case 'page-summary':
      if (sender.tab?.id !== undefined) await showSummary(sender.tab.id, message.summary);
      return undefined;
    default:
      return undefined;
  }
}

export default defineBackground(() => {
  // Content scripts must not read the connection (it holds the API key). Set on every worker start: it's cheap, and
  // no install/startup event fires when the extension is merely disabled and enabled again.
  void browser.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });

  const setup = () => syncContentScriptRegistration();

  browser.runtime.onInstalled.addListener(async (details) => {
    await setup();
    if (details.reason === 'install') await browser.runtime.openOptionsPage();
  });
  browser.runtime.onStartup.addListener(() => void setup());

  browser.permissions.onAdded.addListener(async (permissions) => {
    await syncContentScriptRegistration();
    await injectIntoOpenTabs(permissions.origins ?? []);
  });
  browser.permissions.onRemoved.addListener(() => void syncContentScriptRegistration());

  browser.storage.onChanged.addListener(async (changes, area) => {
    if (!isConnectionChange(changes, area)) return;
    // Another server means other answers: drop every cached status.
    const all = await browser.storage.session.get(null);
    await browser.storage.session.remove(Object.keys(all).filter((k) => k.startsWith(CACHE_PREFIX)));
    await syncContentScriptRegistration();
  });

  browser.runtime.onMessage.addListener((message: BackgroundRequest, sender, sendResponse) => {
    if (sender.id !== browser.runtime.id) return false;
    handle(message, sender).then(sendResponse, (e) => sendResponse(fail(e)));
    return true;
  });
});
