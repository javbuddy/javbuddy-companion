import { defineConfig } from 'wxt';

// See docs/design.md §6: no host access at install. The Javbuddy server and every site the companion runs on are
// optional host permissions, granted by the user one origin at a time.
export default defineConfig({
  srcDir: 'src',
  manifest: ({ mode }) => ({
    name: 'Javbuddy Companion',
    description: 'Marks release codes on web pages with their status in your Javbuddy library.',
    minimum_chrome_version: '120',
    permissions: ['storage', 'activeTab', 'scripting'],
    optional_host_permissions: ['http://*/*', 'https://*/*'],
    // Automated tests can't click Chrome's permission prompt, so the E2E build (and only it: `--mode e2e`, never a
    // stray environment variable) pre-grants the local mock servers.
    ...(mode === 'e2e' ? { host_permissions: ['http://127.0.0.1/*'] } : {}),
    action: { default_title: 'Javbuddy Companion' },
    icons: { 16: 'icon/16.png', 32: 'icon/32.png', 48: 'icon/48.png', 128: 'icon/128.png' },
  }),
  webExt: {
    // `npm run dev` opens a fresh browser profile with the extension loaded. It finds Chrome/Chromium on its own;
    // CHROME_PATH picks another one. The start page is the mock server's test page (`npm run mock`).
    ...(process.env.CHROME_PATH ? { binaries: { chrome: process.env.CHROME_PATH } } : {}),
    startUrls: ['http://127.0.0.1:8098/'],
  },
});
