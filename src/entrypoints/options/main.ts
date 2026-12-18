import { browser } from 'wxt/browser';
import { ApiError, getQueueStatus, getSystemStatus, normalizeBaseUrl, originPattern, type Connection } from '@/lib/api';
import { getConnection, getPrefs, setConnection, setPrefs, type Prefs, type UntrackedMode } from '@/lib/settings';
import { disableSite, getEnabledSites, isAllSites, siteLabel } from '@/lib/sites';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const baseUrlInput = $<HTMLInputElement>('base-url');
const apiKeyInput = $<HTMLInputElement>('api-key');

function message(text: string, kind: 'ok' | 'error' | 'info' = 'info') {
  const el = $('connection-msg');
  el.hidden = false;
  el.className = `msg small ${kind === 'info' ? '' : kind}`;
  el.textContent = text;
}

function formConnection(): Connection | null {
  try {
    return { baseUrl: normalizeBaseUrl(baseUrlInput.value), apiKey: apiKeyInput.value.trim() };
  } catch (e) {
    message(`That address doesn't look right: ${(e as Error).message}`, 'error');
    return null;
  }
}

async function test(conn: Connection | null) {
  if (!conn) return;
  message('Testing…');
  try {
    const q = await getQueueStatus(conn);
    message(`Connected. Javbuddy answered; ${q.count} download${q.count === 1 ? '' : 's'} in its queue.`, 'ok');
  } catch (e) {
    const hint =
      e instanceof ApiError && e.kind === 'network'
        ? ' Check the address, and that the extension was allowed to access it.'
        : '';
    message(`${(e as Error).message}${hint}`, 'error');
  }
}

async function save(event: SubmitEvent) {
  event.preventDefault();
  const conn = formConnection();
  if (!conn || !conn.apiKey) return;

  // Store the connection before asking for access, so that when the grant arrives the background already knows this
  // origin is the server and not a site to mark codes on. Put the old one back if access is refused. (The request
  // still runs within the click's user activation: a storage write is far quicker than its time limit.)
  const pattern = originPattern(conn.baseUrl);
  const previous = await getConnection();
  await setConnection(conn);
  let granted = false;
  try {
    granted = await browser.permissions.request({ origins: [pattern] });
  } catch (e) {
    message(`Couldn't ask for access to ${pattern}: ${(e as Error).message}`, 'error');
  }
  if (!granted) {
    if (previous) await setConnection(previous);
    else await browser.storage.local.remove('connection');
    if (!$('connection-msg').classList.contains('error')) {
      message(`The extension needs access to ${pattern} to talk to Javbuddy. Nothing was saved.`, 'error');
    }
    return;
  }

  // The old server's origin isn't needed any more (and would otherwise count as an enabled site).
  if (previous && originPattern(previous.baseUrl) !== pattern) {
    await browser.permissions.remove({ origins: [originPattern(previous.baseUrl)] }).catch(() => {});
  }
  baseUrlInput.value = conn.baseUrl;
  await test(conn);
  await renderSites();
}

async function details() {
  const conn = formConnection();
  if (!conn) return;
  const out = $('details-out');
  out.hidden = false;
  out.textContent = 'Asking Javbuddy (this tests every integration, so it can take a while)…';
  try {
    const s = await getSystemStatus(conn);
    const lines = [
      `Javbuddy ${s.version}, running since ${new Date(s.startedAt).toLocaleString()}`,
      ...s.integrations.map(
        (i) => `${i.healthy ? '✓' : i.configured ? '✕' : '–'} ${i.name}${i.version ? ` ${i.version}` : ''}: ${i.message}`,
      ),
      ...s.healthMessages.map((m) => `! ${m}`),
    ];
    out.textContent = lines.join('\n');
  } catch (e) {
    out.textContent = (e as Error).message;
  }
}

async function renderSites() {
  const sites = await getEnabledSites();
  $('no-sites').hidden = sites.length > 0;
  $('sites').replaceChildren(
    ...sites.map((pattern) => {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = siteLabel(pattern);
      if (isAllSites(pattern)) {
        // Removing a grant this wide could take the Javbuddy server's own access with it: leave it to Chrome.
        name.textContent += " (change this in Chrome's site access for the extension)";
        li.append(name);
        return li;
      }
      const remove = document.createElement('button');
      remove.className = 'secondary';
      remove.textContent = 'Disable';
      remove.addEventListener('click', async () => {
        await disableSite(pattern);
        await renderSites();
      });
      li.append(name, remove);
      return li;
    }),
  );
}

async function savePrefs() {
  const prefs: Prefs = {
    ignoreCase: $<HTMLInputElement>('ignore-case').checked,
    allowNoHyphen: $<HTMLInputElement>('no-hyphen').checked,
    untrackedMode: $<HTMLSelectElement>('untracked-mode').value as UntrackedMode,
    readOnly: $<HTMLInputElement>('read-only').checked,
  };
  await setPrefs(prefs);
  $('prefs-msg').textContent = 'Saved. Changes apply to pages you open or rescan from now on.';
}

async function main() {
  const conn = await getConnection();
  if (conn) {
    baseUrlInput.value = conn.baseUrl;
    apiKeyInput.value = conn.apiKey;
  }

  const prefs = await getPrefs();
  $<HTMLInputElement>('ignore-case').checked = prefs.ignoreCase;
  $<HTMLInputElement>('no-hyphen').checked = prefs.allowNoHyphen;
  $<HTMLSelectElement>('untracked-mode').value = prefs.untrackedMode;
  $<HTMLInputElement>('read-only').checked = prefs.readOnly;

  $<HTMLFormElement>('connection-form').addEventListener('submit', (e) => void save(e as SubmitEvent));
  $('test').addEventListener('click', () => void test(formConnection()));
  $('details').addEventListener('click', () => void details());
  $('toggle-key').addEventListener('click', () => {
    const show = apiKeyInput.type === 'password';
    apiKeyInput.type = show ? 'text' : 'password';
    $('toggle-key').textContent = show ? 'Hide' : 'Show';
  });
  $<HTMLFormElement>('prefs-form').addEventListener('change', () => void savePrefs());

  browser.permissions.onAdded.addListener(() => void renderSites());
  browser.permissions.onRemoved.addListener(() => void renderSites());
  await renderSites();
}

void main();
