import { browser } from 'wxt/browser';
import type { CodeLibraryStatus, CodeStatusVersion } from './api';
import type { Prefs } from './settings';

/**
 * The typed message protocol. Content scripts never get the API key or a generic "fetch this URL" proxy: they ask
 * the background for specific things, and the background builds every request itself.
 */

/** A code's status as handed to a content script: URLs already absolute. */
export interface CodeInfo {
  code: string;
  matchedCode: string | null;
  status: CodeLibraryStatus;
  title: string | null;
  webUrl: string | null;
  jellyfinUrl: string | null;
  primary: CodeStatusVersion | null;
  versionCount: number;
}

export interface ContentConfig {
  configured: boolean;
  prefs: Prefs;
}

export interface PageSummary {
  total: number;
  byStatus: Partial<Record<CodeLibraryStatus, number>>;
}

/** Errors cross the message boundary as data, not as thrown exceptions. */
export type Result<T> = { ok: true; value: T } | { ok: false; error: string; kind?: string };

/** Content script / popup → background. */
export type BackgroundRequest =
  | { type: 'get-config' }
  /** refresh: ask Javbuddy even if a cached or in-flight answer exists (after an add changed the library). */
  | { type: 'get-statuses'; codes: string[]; refresh?: boolean }
  | { type: 'add-movie'; code: string }
  | { type: 'get-poster'; code: string }
  | { type: 'page-summary'; summary: PageSummary };

export interface BackgroundResponses {
  'get-config': ContentConfig;
  'get-statuses': Result<CodeInfo[]>;
  'add-movie': Result<CodeInfo>;
  'get-poster': string | null;
  'page-summary': void;
}

/** Popup → content script. */
export type TabRequest = { type: 'get-page-codes' } | { type: 'rescan' };

export interface TabResponses {
  'get-page-codes': { codes: CodeInfo[]; error: string | null };
  rescan: void;
}

export function sendToBackground<R extends BackgroundRequest>(message: R): Promise<BackgroundResponses[R['type']]> {
  return browser.runtime.sendMessage(message);
}

export function sendToTab<R extends TabRequest>(tabId: number, message: R): Promise<TabResponses[R['type']]> {
  return browser.tabs.sendMessage(tabId, message);
}
