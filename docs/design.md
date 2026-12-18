# javbuddy-companion: brainstorm & base design

> Status: v0.1 (the MVP in §4) is implemented in `src/`; the rest is still a plan. Indicator style: chose the
> "tint" chip (the code itself is tinted, with a status dot) over the original badge, an underline, and grid-tile marking.
> Target: Chrome (Manifest V3). Firefox comes nearly free with the recommended stack.
> Backend: Javbuddy ≥ 0.14.0 public JSON API (`/api/v1`, enabled by `Api__Key`). Verified against tag `v0.14.0`
> (87eeb16, released 2026-12-18); the later `main` commit only fixes the docs page's https URL.

## 1. Goal

When browsing any site that lists JAV release codes (catalog sites, trackers, forums, Prowlarr's own UI, …), show at a
glance **whether Javbuddy already has each code**, and let the user act on it (open it, add it to the wanted list,
search & grab a release) without leaving the page.

It is the successor of an earlier Jellyfin-backed extension ("doihavejav"), but talks to Javbuddy, which knows much
more than "is there a file": wanted / downloading / deleted state, versions, media info, Jellyfin link, metadata
lookups and Prowlarr/qBittorrent.

## 2. Lessons from doihavejav

| doihavejav did | Problem | companion does |
|---|---|---|
| One API call **per ID**, awaited serially per text node | Slow on pages with hundreds of codes; N requests | **One batched `POST /movies/status`** per scan (≤ 500 codes/request, chunked) |
| Client-side regex is also the *matcher* (name/path re-check against Jellyfin results) | Fuzzy search, false negatives on zero-padding/prefixes | Client regex only *finds candidates*; **server normalizes & matches** (case, hyphen, zero-padding, distributor prefixes) |
| `host_permissions: *://*/*` + content script on `<all_urls>`; empty allowlist = run everywhere | Scary install warning, runs on every site, Web Store review friction | **Opt-in per site** via optional host permissions + dynamically registered content scripts; `activeTab` "scan this page" for one-offs |
| API key in `chrome.storage.sync`, read by the content script, sent as `?api_key=` | Key synced to Google account, exposed to page-adjacent context, leaks into logs | Key in `chrome.storage.local` restricted to trusted contexts; **only the service worker** sees it; sent as `X-Api-Key` header |
| Generic `fetchJellyfin(url)` message → SW fetches *any* URL | SW acts as an open proxy for the content script | **Typed messages** (`getStatuses`, `addMovie`, …); SW builds URLs itself |
| Replaces host DOM nodes (`replaceChild`), wraps text in `<a>` | Breaks SPA frameworks (React/Vue re-render, lost listeners), nested-link hacks | **Non-destructive decoration**: small inserted badge after the code (or CSS Custom Highlight API), UI in a **Shadow DOM** |
| Settings in the action popup | Cramped | Dedicated **options page**; popup is for page summary and quick actions |
| Status: found / not found | — | Five states: `got`, `wanted`, `downloading`, `deleted`, `untracked` |

Worth keeping: the code regexes as a starting point (FC2-PPV, `ABC-123`, numeric prefix `300MIUM-123`, bracketed),
skipping `script/style/textarea/contenteditable`, MutationObserver + debounce for infinite-scroll pages, and the
Prowlarr fallback idea (now via Javbuddy itself).

## 3. Javbuddy API surface we use

All under `{base}/api/v1`, auth with `X-Api-Key: <key>` (also accepts `Authorization: Bearer`; `?apikey=` exists but
we never use it). Missing/wrong key → 401; API disabled (no `Api__Key`) → 404 for everything under `/api`.
Errors are RFC 7807 ProblemDetails.

| Purpose | Endpoint | Notes |
|---|---|---|
| **Page scan** (core) | `POST /movies/status` `{codes: [...]}` | **1–500** codes (empty list or a `null` entry → 400 validation problem, so never send an empty batch); one entry per code in request order: `code, matchedCode, status, movieId, title, webUrl, jellyfinUrl, primary{fileName, resolution, videoCodec, bitrateKbps, sizeBytes, vrType}, versionCount` |
| Parse a selected string | `GET /parse?title=` | Release/file name → `code, normalizedCode, matchedCode, status, movieId` |
| Preview before adding | `GET /movies/lookup?code=` | r18.dev / javinizer metadata incl. cover, actresses, genres, `tracked` |
| Full detail (hover card "more") | `GET /movies/by-code/{code}` | tags, cast, versions, `streamUrl` (now `/stream/movies/{id}`), `jellyfinUrl`, `review` (`blacklisted`, `snoozedUntil`, `lastReviewedAt`): worth showing a "blacklisted" mark |
| Add to wanted | `POST /movies` `{code}` | **201** + `MovieDetail`. A code already tracked (matched like `/movies/status`) → **409** carrying `movieId` + `matchedCode`; treat as success and refresh. ("Adding one you have gives you that one" is the *MCP* tool's behavior, not the REST API's.) Added without metadata still counts as added. |
| Change status / favorite | `PUT /movies/{id}/status`, `PUT /movies/{id}/favorite` | |
| Search releases | `GET /movies/{id}/releases` | Prowlarr results (seeders first), each with a `releaseId` valid 30 min, plus `expiresAt` and `disabledIndexers`. No download links are returned (they'd carry the Prowlarr key). `protocol: usenet` releases can't be grabbed, so hide or disable them. 503 = Prowlarr not set up, 502 = Prowlarr failed |
| Grab | `POST /movies/{id}/grab` `{releaseId}` | Sends to qBittorrent. 410 = expired/used/other movie's id, so search again. 422 = qBittorrent/indexer refused (id stays usable). 503 = qBittorrent not set up |
| Quick search (popup) | `GET /search?q=&limit=` | movies + actors |
| Download indicator | `GET /queue/status` | `{count, queued, downloading, seeding, completed, errors}`. Read from Javbuddy's DB, so cheap |
| Connection / key test | `GET /queue/status` | Cheap authenticated call: 200 = OK, 401 = bad key, 404 = API off (`Api__Key` unset) |
| Server info (optional) | `GET /system/status` | `version`, migrations, per-integration health. **Live-tests every integration**, so it's as slow as the slowest one. Only call it on demand ("Details" button in options), never on every popup open |
| Images | `{base}/image-cache/{code}/poster/thumb` | **Not authenticated** (outside `/api`). Works for untracked codes too (r18.dev preview cover). With no local file it **302-redirects to the remote metadata image**, a different origin |

Also useful later: `/catalog/releases/{code}` and `/catalog/releases/{code}/related` (r18.dev catalog, 503 until the
dump is imported), and `/discover` (new studio releases).

**Important detail:** `webUrl`, `posterUrl`, … are **relative** (`{pathBase}/movies/ABC-123`). The extension must
resolve them against the configured base URL.

## 4. Feature brainstorm

### MVP (v0.1)

1. **Inline status badges.** Each detected code gets a small pill/icon next to it:
   - For `untracked`, `webUrl` is Javbuddy's *preview* page for that code, so even an unknown code can link somewhere useful.
   - 🟢 `got`: hover shows title, resolution/codec/size of primary version, version count.
   - 🟡 `wanted` · 🔵 `downloading` · ⚫ `deleted` (previously owned and deleted, so maybe don't re-grab) · ⚪ `untracked`.
   - Click on a code you have opens the Javbuddy page. Modifier-click (or a card button) opens it in Jellyfin when `jellyfinUrl` is set.
2. **Hover card** (Shadow DOM): poster thumb, title, status, media info, buttons: *Open in Javbuddy*, *Open in
   Jellyfin*, *Add to wanted* (untracked/deleted).
3. **Options page**: base URL, API key, *Test connection*, site list management, badge style, read-only mode.
4. **Per-site enablement**: popup button "Enable on this site" requests the site's host permission and registers the
   content script for it. "Scan once" uses `activeTab` with no permanent permission.
5. **Toolbar badge**: count of codes found on the current tab, colored by "new" (untracked) count.

### v0.2

6. **Popup page summary**: list of codes on the page grouped by status, with bulk *Add all untracked to wanted*.
7. **Context menu**: on selected text, *Check in Javbuddy* (`/parse`) and *Add to Javbuddy*. On links, the same for
   the link text and URL.
8. **Lookup preview** before adding (`/movies/lookup`): cover, cast, release date, so you add the right thing.
9. **Search & grab** from the hover card: list Prowlarr releases (seeders, size, indexer), grab with explicit confirm.
10. **Downloads indicator**: active count in popup from `/queue/status`.

### Later / ideas

- **Omnibox** keyword (`jb ABC-123`) to jump to a movie or search.
- **Site adapters**: per-site CSS selectors for structured pages (cover grid cards, title elements) for better
  precision than free-text scanning. Ship a few built-in adapters and allow user-defined ones.
- **Filter/dim mode**: dim or hide cards on catalog grids that you already have.
- **Favorite toggle** from the hover card.
- **Actor awareness**: highlight actor names that are tracked (`/search`, `/actors`).
- **Keyboard shortcut** (`commands`) to toggle decorations or scan the page.
- **Notifications** when a grabbed release finishes (poll queue with `chrome.alarms`). Keep it opt-in.
- Firefox build (WXT makes this cheap).

## 5. Architecture

```
┌──────────────────────────┐   typed runtime messages   ┌───────────────────────────────┐
│ Content script (per site)│ ─────────────────────────► │ Background service worker     │
│  • find candidate codes  │   getStatuses(codes[])     │  • owns base URL + API key    │
│  • decorate (badges)     │   addMovie(code)           │  • batching / chunking (500)  │
│  • hover card (shadow)   │   lookup(code) …           │  • cache (storage.session+TTL)│
│  • MutationObserver      │ ◄───────────────────────── │  • in-flight dedupe           │
│  never sees the key      │   plain results            │  • fetch → Javbuddy /api/v1   │
└──────────────────────────┘                            │  • context menus, badge text  │
                                                        │  • image proxy (blob/data URL)│
 ┌───────────┐  ┌──────────────┐                        └──────────────┬────────────────┘
 │ Popup     │  │ Options page │── chrome.permissions.request          │ X-Api-Key
 └───────────┘  └──────────────┘                                       ▼
                                                              Javbuddy  {base}/api/v1
```

### Code detection pipeline (content script)

1. Walk text nodes with a `TreeWalker` (skip `script, style, textarea, input, [contenteditable]`, and our own nodes).
   Cheap prefilter: length ≥ 4, contains a digit and a letter.
2. Apply candidate regexes (starting from doihavejav's set; FC2-PPV first, then `\d*[A-Z]{2,}-?\d{2,}`).
   Keep a small **denylist** (`UTF-8`, `ISO-9001`, `COVID-19`, `SHA-256`, `MP4-…`, `H-264`, …) to cut false positives.
3. Collect unique codes, then send **one** `getStatuses` message. The SW serves cached codes immediately and batches
   the rest.
4. Decorate: insert a badge `<span>` *after* the match (split the text node only once, or use the
   [CSS Custom Highlight API](https://developer.mozilla.org/docs/Web/API/CSS_Custom_Highlight_API) for zero DOM
   mutation plus a positioned overlay). Never rewrite host elements or links.
5. `MutationObserver` (debounced ~300–500 ms) handles infinite scroll and SPA navigation. Only scan added subtrees.
6. Process in idle chunks (`requestIdleCallback`) so huge pages stay responsive.

**`untracked` noise:** the server answers `untracked` for *any* string, so a false-positive regex hit would get an
"Add" button. Mitigations: stricter regex + denylist, per-site enablement, and an option to render `untracked`
subtly (dotted underline only, actions on hover).

### Service worker

- **Stateless by design**: MV3 workers are terminated when idle. No globals that matter. Cache in
  `chrome.storage.session` (`code → {status, …, fetchedAt}`), TTL ~5–10 min, invalidated for a code after any
  write (add/grab/status change).
- **Batching**: coalesce requests from multiple tabs/frames within a short window (~50 ms). Chunk at 500. Dedupe
  in-flight promises per code.
- **Typed message API**, validated on receipt (check `sender.id`, and allow only known message types).
- Builds absolute URLs from the stored base URL; resolves relative `webUrl`/`posterUrl`.
- **Images**: fetch the poster thumb in the SW and hand the page a `data:`/`blob:` URL. Caveat: when Javbuddy has no
  local image it 302s to the remote cover host. A SW fetch following that redirect is cross-origin without host
  permission there, so either request that origin too, or accept that untracked covers may not load (fallback
  placeholder). Injecting
  `<img src="http://javbuddy.lan/...">` directly is subject to the host page's CSP and to mixed-content blocking
  (https page and http LAN Javbuddy).

### Storage

| Key | Area | Notes |
|---|---|---|
| `baseUrl`, `apiKey` | `storage.local` | `setAccessLevel({accessLevel: 'TRUSTED_CONTEXTS'})`, so content scripts can't read them. Not `sync` (keeps the key off the Google account). Not `session` (would be wiped on restart). |
| `sites` (enabled origins + optional adapter) | `storage.local` | Source of truth for `registerContentScripts`. |
| UI prefs (badge style, untracked mode, read-only) | `storage.sync` | Harmless to sync. |
| Status cache | `storage.session` | In-memory, ~10 MB quota, gone on restart. |

## 6. Permissions & manifest (sketch)

```jsonc
{
  "manifest_version": 3,
  "name": "Javbuddy Companion",
  "minimum_chrome_version": "120",
  "permissions": ["storage", "activeTab", "scripting", "contextMenus"],
  "optional_host_permissions": ["*://*/*"],   // requested per origin at runtime, never all at once
  "background": { "service_worker": "background.js", "type": "module" },
  "action": { "default_popup": "popup.html" },
  "options_ui": { "page": "options.html", "open_in_tab": true }
  // no static content_scripts: registered dynamically per enabled site
}
```

- **Javbuddy origin**: requested via `chrome.permissions.request({origins: [baseUrl + '/*']})` when the user clicks
  *Save* in options (needs a user gesture). With host permission the SW's `fetch` is not subject to CORS, so
  **no CORS change is needed on Javbuddy**.
- **Sites**: "Enable on this site" → `permissions.request` for that origin → `scripting.registerContentScripts`
  (`persistAcrossSessions: true`). Disabling removes both.
- **One-off**: `activeTab` + `scripting.executeScript` scans the current tab without a stored permission.
- Install shows **no** host-permission warning at all.

## 7. Security & privacy

- **The API key is all-powerful**: it can add/edit movies, run tasks, write `.nfo`, grab to qBittorrent and remove
  downloads. Treat it like a password.
  - The extension calls only the endpoints in §3. Write calls are limited to add movie, set status/favorite, and grab.
  - **Read-only mode** toggle hides and blocks all write actions.
  - **Grab always requires an explicit confirm** step.
- Key lives only in the SW / extension pages. Content scripts never receive it. Always header auth, never a query string.
- **Only codes leave the browser.** The extension never sends page URLs, hostnames or page text to Javbuddy.
  Everything stays between the browser and the user's own server; no telemetry, no third parties.
- Rendered strings (titles etc.) are inserted with `textContent`, never `innerHTML`.
- Strict extension CSP (MV3 default: no remote code, no `eval`). All code is bundled.
- Javbuddy itself has no auth on the web UI and media routes. The docs advise a trusted network or auth proxy. If
  an auth proxy sits in front (basic auth/OIDC), API calls may be blocked by it. Document that `/api` must pass
  through with the API key, or support an extra header option later.

## 8. Tech stack (recommendation)

- **[WXT](https://wxt.dev) + TypeScript + Vite.** WXT is the actively maintained framework, generates the manifest,
  handles MV3 entrypoints, HMR, and Chrome/Firefox builds. (Plasmo appears to be in maintenance mode; CRXJS is a
  Vite plugin rather than a framework and Chromium-focused.)
- UI: plain TS or a light framework (Preact/Svelte/Solid) for popup/options; hover card in a closed
  Shadow DOM, so host-page CSS can't leak in or out and page scripts can't read it. Chips keep their state in the
  content script (a WeakMap), not in data-* attributes, and only trusted (user) events act on them.
- **Typed API client generated from Javbuddy's OpenAPI** document (`/api/v1/openapi.json`), e.g. with `openapi-typescript`.
  Stays in sync with the server contracts.
- Tests: Vitest for the detector/regex and batching logic (fixture HTML pages), Playwright with the unpacked
  extension for E2E against a mock or real Javbuddy.
- Lint/format + CI build producing a zip. Distribution: unpacked / self-hosted CRX or unlisted Web Store item. Store
  policy on adult-adjacent tooling is a question to check before publishing publicly.

## 9. Open questions

1. **Chrome Local Network Access**: recent Chrome restricts requests from public contexts to private-network
   addresses. Verify that an extension service worker with host permission for a LAN Javbuddy (e.g.
   `http://192.168.x.x:8080`) is exempt or needs a permission prompt. Test early. A design that assumes it works is the
   riskiest assumption here.
2. Which sites matter most (to ship built-in adapters for)?
3. Badge design: inline pill vs icon vs Custom Highlight underline? (Mock up options.)
4. Should `deleted` offer "add again", or warn?
5. Publish to the Chrome Web Store, or self-distribute only?
6. Multiple Javbuddy instances / profiles? (Probably not for v1.)

## 10. Possible server-side asks (Javbuddy)

The user owns both repos, so small API additions could simplify the extension:

- **A cheap `/system/version`** (or a `?checks=false` switch on `/system/status`): today the only version source
  live-tests every integration.
- **Absolute URLs** (or a `baseUrl` field) in responses, or keep resolving client-side. Fine either way.
- **Scoped / read-only API keys** so the extension can run with a key that can't grab or delete downloads.
- Confirm the unauthenticated `/image-cache/{code}/poster/thumb` route is a stable contract to rely on.
- Optional **CORS allowlist** for `chrome-extension://<id>`. Not needed if all calls go through the SW with host
  permission, but useful if extension pages fetch directly.
- Batch **add** (`POST /movies/bulk-add {codes}`) for "add all untracked on this page".

## Sources

- Chrome docs: [Declare permissions / optional host permissions](https://developer.chrome.com/docs/extensions/declare_permissions)
- Chrome docs: [Service worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)
- Chrome docs: [chrome.storage API](https://developer.chrome.com/docs/extensions/reference/api/storage) · [Storage and cookies](https://developer.chrome.com/docs/extensions/develop/concepts/storage-and-cookies)
- Framework comparisons: [WXT compare](https://wxt.dev/guide/resources/compare) · [Plasmo vs CRXJS vs WXT (2026)](https://dev.to/extensionbooster/plasmo-vs-crxjs-vs-wxt-which-chrome-extension-framework-should-you-use-in-2026-37o4) · [Plasmo vs WXT vs CRXJS vs Extension.js](https://merginit.com/blog/23082026-plasmo-vs-wxt-vs-crxjs-extension-js)
- Javbuddy tag `v0.14.0`: `CHANGELOG.md` § 0.14.0, `docs/configuration.md` § Public API, `Javbuddy/Startup/Api/*`, `Javbuddy/Services/Api/*Contracts.cs`, `Javbuddy/Services/Infrastructure/ApiKeyAuthentication.cs`
