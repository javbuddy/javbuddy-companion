import { browser } from 'wxt/browser';
import type { Connection } from './api';
import type { DetectOptions } from './codes';

/**
 * Where things live (docs/design.md §5 Storage):
 * - The connection (address + API key) in storage.local, which the background restricts to trusted contexts, so
 *   content scripts can't read it. Not storage.sync: the key stays off the Google account.
 * - Preferences in storage.sync: harmless, and nice to have on every computer.
 */

export type UntrackedMode = 'badge' | 'subtle' | 'hidden';

export interface Prefs extends DetectOptions {
  /** How codes Javbuddy doesn't track are shown: dotted underline, grey chip, or not at all. */
  untrackedMode: UntrackedMode;
  /** Hide and refuse every action that changes Javbuddy (Add to wanted). */
  readOnly: boolean;
}

export const DEFAULT_PREFS: Prefs = {
  ignoreCase: false,
  allowNoHyphen: false,
  untrackedMode: 'subtle',
  readOnly: false,
};

const CONNECTION_KEY = 'connection';
const PREFS_KEY = 'prefs';

export async function getConnection(): Promise<Connection | null> {
  const stored = await browser.storage.local.get(CONNECTION_KEY);
  const conn = stored[CONNECTION_KEY] as Connection | undefined;
  return conn?.baseUrl && conn.apiKey ? conn : null;
}

export async function setConnection(conn: Connection): Promise<void> {
  await browser.storage.local.set({ [CONNECTION_KEY]: conn });
}

export async function getPrefs(): Promise<Prefs> {
  const stored = await browser.storage.sync.get(PREFS_KEY);
  return { ...DEFAULT_PREFS, ...(stored[PREFS_KEY] as Partial<Prefs> | undefined) };
}

export async function setPrefs(prefs: Prefs): Promise<void> {
  await browser.storage.sync.set({ [PREFS_KEY]: prefs });
}

export function isConnectionChange(changes: Record<string, unknown>, area: string): boolean {
  return area === 'local' && CONNECTION_KEY in changes;
}

export function isPrefsChange(changes: Record<string, unknown>, area: string): boolean {
  return area === 'sync' && PREFS_KEY in changes;
}
