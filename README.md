# Javbuddy Companion

[![CI](https://github.com/javbuddy/javbuddy-companion/actions/workflows/ci.yml/badge.svg)](https://github.com/javbuddy/javbuddy-companion/actions/workflows/ci.yml)

A Chrome extension (Manifest V3) for [Javbuddy](https://github.com/javbuddy/javbuddy). It marks release codes on the
web pages you browse with their status in your library, so you can see at a glance what you already have. Each code
becomes a softly tinted chip with a status dot:

| Chip | Meaning |
|---|---|
| green | In your library (`got`) |
| amber | On the wanted list |
| blue | Downloading |
| grey, struck through | Was in the library and was deleted |
| plain text, dotted underline | Javbuddy doesn't track it (configurable: grey chip, or not marked) |

Hover a code for a card with the title, poster, resolution, codec, bitrate and size of the main version, and links to
Javbuddy and Jellyfin. For a code you don't have, *Add to wanted* adds it. Clicking a code pins the card, except inside
a link, where the click follows the link as usual.

> **Adults only.** This extension works with Javbuddy, a manager for adult video collections. It ships no media and
> contacts no service except your own Javbuddy server.

## Requirements

- Javbuddy **0.14.0 or later** with its API turned on: set `Api__Key` (see Javbuddy's `docs/configuration.md`,
  *Public API*).
- Chrome or Chromium 120 or later.

## Install (from source)

```bash
npm install
npm run build
```

Then open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and pick `.output/chrome-mv3`.
The options page opens on first install:

1. Enter the address you open Javbuddy at (for example `https://javbuddy.example.com`, including a sub-path if it has
   one) and the API key, then choose **Save and connect**. Chrome asks to let the extension access that address.
2. On a site where you want codes marked, click the toolbar button and choose **Enable on this site**. Chrome asks for
   access to that site only. **Scan this page** marks the current page once, without any lasting access.

## How it works, and privacy

- **Nothing runs until you enable a site.** At install the extension can't access any website. Each site, and your
  Javbuddy server, is a separate permission you grant, and you can revoke it in the options or in Chrome's own
  *Site access* menu.
- **One request per page.** The extension collects every code on a page and asks Javbuddy about all of them at once
  (`POST /api/v1/movies/status`). Javbuddy does the matching (case, hyphens, zero-padding, distributor prefixes).
  Codes added later, by infinite scroll for example, are checked as they appear.
- **Only codes leave the browser.** Page addresses, hostnames and page text are never sent anywhere. No analytics.
- **The API key stays in the extension.** It's stored in this browser profile only (not synced to your Google
  account). Only the extension's background worker, popup and options page can read it. The scripts that run in web
  pages can't, and web pages never see it. The key allows everything Javbuddy's API does, so treat it like a password.
  **Read-only mode** in the options turns off every action that changes Javbuddy.
- **The page is left alone.** A code's text is wrapped in a chip; the page's own elements are never replaced, and the
  chips are removed cleanly when the extension is turned off or reloaded.
- **The page learns as little as possible.** A chip's colour shows its status, but chips carry no codes, statuses or
  movie titles in their attributes, and the hover card sits in a closed shadow root the page can't read. Only your own
  clicks count: a script on the page can't open the card or press *Add to wanted*. At most 1000 different codes are
  looked up per page, so a page can't list your library by writing every code into itself.

See [docs/design.md](docs/design.md) for the full design and the roadmap.

## Development

```bash
npm install
npm run mock     # mock Javbuddy on http://127.0.0.1:8099 (API key: dev-key) + a test page on :8098
npm run dev      # opens a fresh Chromium profile with the extension, reloading on change
```

In the dev browser, open the extension options, connect to `http://127.0.0.1:8099` with key `dev-key`, then open
`http://127.0.0.1:8098` and choose **Enable on this site** (or **Scan this page**) from the toolbar button.

| Command | What it does |
|---|---|
| `npm run build` | Production build into `.output/chrome-mv3` |
| `npm run zip` | Zipped build, for distribution |
| `npm run compile` | Type check |
| `npm test` | Unit tests (Vitest) |
| `npm run build:e2e && npm run e2e` | Smoke test in headless Chromium against the mock server (`CHROME_PATH` picks the browser, `HEADFUL=1` shows it, `SCREENSHOTS=<dir>` saves screenshots) |

The E2E build (`--mode e2e`) is the only one with a host permission in its manifest (for `127.0.0.1`), because automated
tests can't click Chrome's permission prompt. Never ship it; CI checks that the production build has none.

Stack: [WXT](https://wxt.dev) + TypeScript, no UI framework.

```
src/
  entrypoints/
    background.ts       service worker: the only code that talks to Javbuddy; status cache, poster fetches, toolbar count
    content.ts          content script (registered at runtime for enabled sites)
    popup/              toolbar popup: enable or scan the site, codes on this page, downloads
    options/            server address and key, sites, detection and display preferences
  content/              code finding on the page, chips, hover card
  lib/                  API client, code detection, settings, message types, site permissions
dev/                    mock Javbuddy, test page, E2E smoke test
```

## License

[MIT](LICENSE). The icon is Javbuddy's own logo, from the [Javbuddy](https://github.com/javbuddy/javbuddy) project
(also MIT).
