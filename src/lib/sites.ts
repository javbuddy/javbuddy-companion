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

/** Grants that cover every site, from Chrome's "On all sites" site access. */
const ALL_SITES = new Set(['<all_urls>', '*://*/*', 'http://*/*', 'https://*/*']);

/** Whether a granted pattern is one site ("https://example.com/*"), as the popup grants them. */
function isSitePattern(p: string): boolean {
  return /^https?:\/\/[^*/]+\/\*$/.test(p);
}

/**
 * The granted site patterns, without the Javbuddy server's own. A wildcard grant (the user set site access to "On
 * all sites") is kept as it is: it enables the companion everywhere.
 */
export async function getEnabledSites(): Promise<string[]> {
  const granted = (await browser.permissions.getAll()).origins ?? [];
  const conn = await getConnection();
  const server = conn ? originPattern(conn.baseUrl) : null;
  return granted.filter((p) => p !== server && (isSitePattern(p) || ALL_SITES.has(p))).sort();
}

/** Whether the pattern is a grant for all sites (Chrome's "On all sites"), which is Chrome's to change, not ours. */
export function isAllSites(pattern: string): boolean {
  return ALL_SITES.has(pattern);
}

/** How a granted pattern reads in the options page. */
export function siteLabel(pattern: string): string {
  if (pattern === '<all_urls>' || pattern === '*://*/*') return 'All sites';
  if (ALL_SITES.has(pattern)) return `All ${pattern.slice(0, pattern.indexOf(':'))} sites`;
  return pattern.replace(/\/\*$/, '');
}

/** Whether the site is enabled: by its own grant ('site'), only by a grant for all sites ('all'), or not (null). */
export async function siteEnabledBy(pattern: string): Promise<'site' | 'all' | null> {
  const sites = await getEnabledSites();
  if (sites.includes(pattern)) return 'site';
  const scheme = pattern.slice(0, pattern.indexOf(':'));
  const all = sites.some((p) => p === '<all_urls>' || p === '*://*/*' || p === `${scheme}://*/*`);
  return all ? 'all' : null;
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

  // The companion never runs on Javbuddy itself, also when a grant for all sites covers its address.
  const conn = await getConnection();
  const wildcard = sites.some((p) => ALL_SITES.has(p));
  const script = {
    id: CONTENT_SCRIPT_ID,
    matches: sites,
    excludeMatches: wildcard && conn ? [originPattern(conn.baseUrl)] : [],
    js: [CONTENT_SCRIPT_FILE],
    runAt: 'document_idle' as const,
    allFrames: false,
    persistAcrossSessions: true,
  };
  if (existing.length > 0) await browser.scripting.updateContentScripts([script]);
  else await browser.scripting.registerContentScripts([script]);
}
