import { browser } from 'wxt/browser';
import { originPattern } from './api';
import { getConnection } from './settings';

/**
 * Sites the companion runs on. There is no separate list: a site is enabled exactly when the user has granted the
 * extension access to its origin (from the popup, or from Chrome's own "Site access" menu). The Javbuddy server's
 * own origin is also granted, for API calls, and is never treated as a site.
 */

export const CONTENT_SCRIPT_ID = 'javbuddy-companion-sites';
export const CONTENT_SCRIPT_FILE = '/content-scripts/content.js';

/** "https://example.com/path" → "https://example.com/*"; null for pages the extension can't run on. */
export function sitePattern(pageUrl: string | undefined): string | null {
  if (!pageUrl) return null;
  try {
    const url = new URL(pageUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return `${url.origin}/*`;
  } catch {
    return null;
  }
}

/** The granted site patterns, without the Javbuddy server's own. */
export async function getEnabledSites(): Promise<string[]> {
  const granted = (await browser.permissions.getAll()).origins ?? [];
  const conn = await getConnection();
  const server = conn ? originPattern(conn.baseUrl) : null;
  return granted.filter((p) => p !== server && /^https?:\/\/[^*]+\/\*$/.test(p)).sort();
}

export async function isSiteEnabled(pattern: string): Promise<boolean> {
  return (await getEnabledSites()).includes(pattern);
}

/** Must run in a user gesture (a click in the popup or options page). */
export function enableSite(pattern: string): Promise<boolean> {
  return browser.permissions.request({ origins: [pattern] });
}

export function disableSite(pattern: string): Promise<boolean> {
  return browser.permissions.remove({ origins: [pattern] });
}

let syncChain: Promise<void> = Promise.resolve();

/**
 * Keeps the one dynamically registered content script in step with the enabled sites. Calls are queued, so two
 * events arriving together (a permission grant and a settings change) can't both try to register it, and the last
 * one works from the latest state.
 */
export function syncContentScriptRegistration(): Promise<void> {
  syncChain = syncChain.then(syncNow, syncNow);
  return syncChain;
}

async function syncNow(): Promise<void> {
  const sites = await getEnabledSites();
  const existing = await browser.scripting.getRegisteredContentScripts({ ids: [CONTENT_SCRIPT_ID] });

  if (sites.length === 0) {
    if (existing.length > 0) await browser.scripting.unregisterContentScripts({ ids: [CONTENT_SCRIPT_ID] });
    return;
  }

  const script = {
    id: CONTENT_SCRIPT_ID,
    matches: sites,
    js: [CONTENT_SCRIPT_FILE],
    runAt: 'document_idle' as const,
    allFrames: false,
    persistAcrossSessions: true,
  };
  if (existing.length > 0) await browser.scripting.updateContentScripts([script]);
  else await browser.scripting.registerContentScripts([script]);
}
