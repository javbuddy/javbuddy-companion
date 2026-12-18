// A stand-in for Javbuddy's public API (only the routes the extension uses), plus a test page with codes on it.
// For trying the extension without a real server, and for automated smoke tests.
//
//   node dev/mock-javbuddy.mjs
//   → mock Javbuddy:  http://127.0.0.1:8099   (API key: dev-key)
//   → test page:      http://127.0.0.1:8098
//
// Matching mimics Javbuddy's: case, hyphens, zero-padding and numeric distributor prefixes are ignored.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';

const API_PORT = Number(process.env.MOCK_API_PORT ?? 8099);
const PAGE_PORT = Number(process.env.MOCK_PAGE_PORT ?? 8098);
const API_KEY = process.env.MOCK_API_KEY ?? 'dev-key';

/** @type {Map<string, {id:number, code:string, status:string, title:string, primary?:object, versionCount?:number, jellyfin?:boolean}>} */
const library = new Map();
let nextId = 1;
function track(code, status, title, extra = {}) {
  library.set(key(code), { id: nextId++, code, status, title, ...extra });
}
function key(code) {
  const m = String(code).toUpperCase().replace(/[^A-Z0-9]/g, '').match(/^\d*([A-Z]+)0*(\d+)$/);
  return m ? `${m[1]}${m[2]}` : String(code).toUpperCase();
}

const hd = { fileName: 'ABP-123.mp4', resolution: '1920x1080', videoCodec: 'h264', bitrateKbps: 6200, sizeBytes: 5_400_000_000, vrType: null };
track('ABP-123', 'got', 'A movie you already have', { primary: hd, versionCount: 2, jellyfin: true });
track('SSIS-001', 'got', 'Another one in the library', { primary: { ...hd, fileName: 'SSIS-001.mkv', resolution: '3840x2160', videoCodec: 'hevc', bitrateKbps: 18000, sizeBytes: 12_800_000_000 }, versionCount: 1 });
track('IPX-456', 'wanted', 'On the wanted list');
track('MIDV-789', 'downloading', 'Downloading right now');
track('STARS-321', 'deleted', 'Was in the library once');
track('FC2-PPV-1234567', 'got', 'An FC2 release', { primary: { ...hd, fileName: 'FC2-PPV-1234567.mp4', resolution: '1280x720', bitrateKbps: 2500, sizeBytes: 900_000_000 }, versionCount: 1 });

const json = (res, status, body, type = 'application/json') => {
  res.writeHead(status, { 'Content-Type': type });
  res.end(JSON.stringify(body));
};
const problem = (res, status, title, extra = {}) =>
  json(res, status, { type: 'about:blank', title, status, ...extra }, 'application/problem+json');

async function readJson(req) {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body ? JSON.parse(body) : null;
}

function statusOf(code) {
  const movie = library.get(key(code));
  if (!movie) {
    return { code, matchedCode: null, status: 'untracked', movieId: null, title: null, webUrl: `/movies/${encodeURIComponent(code)}`, jellyfinUrl: null, primary: null, versionCount: 0 };
  }
  const got = movie.status === 'got';
  return {
    code,
    matchedCode: movie.code,
    status: movie.status,
    movieId: movie.status === 'deleted' ? null : movie.id,
    title: movie.title,
    webUrl: `/movies/${encodeURIComponent(movie.code)}`,
    jellyfinUrl: movie.jellyfin ? `http://127.0.0.1:${API_PORT}/jellyfin/${movie.id}` : null,
    primary: got ? movie.primary ?? null : null,
    versionCount: got ? movie.versionCount ?? 1 : 0,
  };
}

const poster = (code) => `<svg xmlns="http://www.w3.org/2000/svg" width="147" height="200" viewBox="0 0 147 200">
<rect width="147" height="200" fill="#37474f"/><text x="73" y="105" font-family="sans-serif" font-size="16" fill="#fff" text-anchor="middle">${code.replace(/[<&]/g, '')}</text></svg>`;

const api = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const path = url.pathname;
  console.log(`[api] ${req.method} ${path}`);

  if (path.startsWith('/image-cache/')) {
    const code = decodeURIComponent(path.split('/')[2] ?? '');
    if (code === 'EVIL-001') {
      // A content type that would break out of the card's CSS url("…") if it went into the data: URL unchecked.
      res.writeHead(200, { 'Content-Type': 'image/png"),url("http://127.0.0.1:8098/pwned' });
      return res.end('not really a png');
    }
    res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
    return res.end(poster(code));
  }
  if (path.startsWith('/movies/') || path === '/' || path.startsWith('/jellyfin/')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(`<!doctype html><title>Mock Javbuddy</title><h1>Mock Javbuddy</h1><p>${path.replace(/[<&]/g, '')}</p>`);
  }
  if (!path.startsWith('/api/v1/')) return problem(res, 404, 'Not Found');

  const presented = req.headers['x-api-key'] || (req.headers.authorization ?? '').replace(/^Bearer /, '') || url.searchParams.get('apikey');
  if (presented !== API_KEY) return problem(res, 401, 'Unauthorized', { detail: 'An API key is required.' });

  const route = `${req.method} ${path.slice('/api/v1'.length)}`;
  try {
    if (route === 'POST /movies/status') {
      const body = await readJson(req);
      const codes = body?.codes;
      if (!Array.isArray(codes) || codes.length < 1 || codes.length > 500 || codes.some((c) => c == null)) {
        return problem(res, 400, 'One or more validation errors occurred.', { errors: { codes: ['codes must hold between 1 and 500 codes, none of them null.'] } });
      }
      await new Promise((r) => setTimeout(r, 150)); // feel like a network
      return json(res, 200, { items: codes.map(statusOf) });
    }
    if (route === 'POST /movies') {
      const body = await readJson(req);
      if (!body?.code) return problem(res, 400, 'One or more validation errors occurred.', { errors: { code: ['code is required.'] } });
      const existing = library.get(key(body.code));
      if (existing && existing.status !== 'deleted') {
        return problem(res, 409, 'Conflict', { detail: `${existing.code} is already in the library.`, movieId: existing.id, matchedCode: existing.code });
      }
      const code = String(body.code).toUpperCase();
      track(code, 'wanted', existing?.title ?? `Added from the companion: ${code}`);
      const movie = library.get(key(code));
      return json(res, 201, { id: movie.id, code: movie.code, title: movie.title });
    }
    if (route === 'GET /queue/status') {
      const downloading = [...library.values()].filter((m) => m.status === 'downloading').length;
      return json(res, 200, { count: downloading, queued: 0, downloading, seeding: 0, completed: 0, errors: 0 });
    }
    if (route === 'GET /system/status') {
      return json(res, 200, {
        version: '0.14.0-mock',
        startedAt: new Date().toISOString(),
        migrations: { applied: 1, pending: [] },
        healthMessages: [],
        integrations: [
          { name: 'javinizer-go', configured: true, healthy: true, message: 'OK', url: null, version: 'mock' },
          { name: 'Prowlarr', configured: false, healthy: false, message: 'Not configured', url: null, version: null },
        ],
      });
    }
    return problem(res, 404, 'Not Found');
  } catch (e) {
    return problem(res, 500, 'Mock error', { detail: String(e) });
  }
});

const page = createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(readFileSync(new URL('./test-page.html', import.meta.url)));
});

api.listen(API_PORT, '127.0.0.1', () => console.log(`mock Javbuddy on http://127.0.0.1:${API_PORT} (API key: ${API_KEY})`));
page.listen(PAGE_PORT, '127.0.0.1', () => console.log(`test page on http://127.0.0.1:${PAGE_PORT}`));
