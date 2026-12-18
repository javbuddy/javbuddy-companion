/**
 * A minimal client for the Javbuddy public API (/api/v1, Javbuddy ≥ 0.14.0), covering only the routes the extension
 * uses. Types mirror Javbuddy's Services/Api/*Contracts.cs (camelCase JSON). Use it only from trusted extension
 * contexts (background, popup, options): it needs the API key.
 */

export type CodeLibraryStatus = 'untracked' | 'wanted' | 'downloading' | 'got' | 'deleted';

export interface CodeStatusVersion {
  fileName: string;
  resolution: string | null;
  videoCodec: string | null;
  bitrateKbps: number | null;
  sizeBytes: number;
  vrType: string | null;
}

export interface CodeStatus {
  code: string;
  matchedCode: string | null;
  status: CodeLibraryStatus;
  movieId: number | null;
  title: string | null;
  /** Relative to the server ({pathBase}/movies/{code}); for an untracked code, Javbuddy's preview page. */
  webUrl: string | null;
  jellyfinUrl: string | null;
  primary: CodeStatusVersion | null;
  versionCount: number;
}

export interface QueueStatus {
  count: number;
  queued: number;
  downloading: number;
  seeding: number;
  completed: number;
  errors: number;
}

export interface IntegrationHealth {
  name: string;
  configured: boolean;
  healthy: boolean;
  message: string;
  url: string | null;
  version: string | null;
}

export interface SystemStatus {
  version: string;
  startedAt: string;
  healthMessages: string[];
  integrations: IntegrationHealth[];
}

/** The parts of MovieDetail the extension reads (POST /movies answers with one). */
export interface MovieDetailLite {
  id: number;
  code: string;
  title: string | null;
}

/** RFC 7807 problem details, as Javbuddy answers errors. */
export interface Problem {
  title?: string;
  detail?: string;
  status?: number;
  errors?: Record<string, string[]>;
  movieId?: number;
  matchedCode?: string;
}

export type ApiErrorKind = 'not-configured' | 'unauthorized' | 'api-disabled' | 'network' | 'timeout' | 'http';

export class ApiError extends Error {
  constructor(
    readonly kind: ApiErrorKind,
    message: string,
    readonly status?: number,
    readonly problem?: Problem,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface Connection {
  baseUrl: string;
  apiKey: string;
}

export const MAX_STATUS_CODES = 500;
const TIMEOUT_MS = 15_000;

/** "https://host/javbuddy/" → "https://host/javbuddy". Throws on anything that isn't an http(s) URL. */
export function normalizeBaseUrl(input: string): string {
  const url = new URL(input.trim());
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Use an http:// or https:// address.');
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/+$/, '');
}

/** The host-permission pattern that covers the server, e.g. "https://host/*". */
export function originPattern(baseUrl: string): string {
  return `${new URL(baseUrl).origin}/*`;
}

/**
 * Resolves a URL from an API response. They are server-absolute paths that already include Javbuddy's path base, so
 * they resolve against the server's origin.
 */
export function resolveServerUrl(baseUrl: string, path: string | null | undefined): string | null {
  if (!path) return null;
  return new URL(path, `${baseUrl}/`).toString();
}

async function request<T>(conn: Connection | null, method: string, path: string, body?: unknown): Promise<T> {
  if (!conn?.baseUrl || !conn.apiKey) throw new ApiError('not-configured', 'Set the Javbuddy address and API key in the options.');

  let response: Response;
  try {
    response = await fetch(`${conn.baseUrl}/api/v1${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        'X-Api-Key': conn.apiKey,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'TimeoutError') {
      throw new ApiError('timeout', `Javbuddy didn't answer within ${TIMEOUT_MS / 1000} s.`);
    }
    throw new ApiError('network', `Can't reach Javbuddy at ${conn.baseUrl}: ${(e as Error).message}`);
  }

  const isJson = /^application\/([\w.+-]+\+)?json\b/i.test(response.headers.get('content-type') ?? '');

  if (response.ok) {
    if (response.status === 204) return undefined as T;
    // A login page or proxy page that answers 200 is not Javbuddy: say so instead of failing to parse it.
    if (!isJson) throw new ApiError('http', `${conn.baseUrl} answered with a page, not Javbuddy's API: check the address.`, response.status);
    try {
      return (await response.json()) as T;
    } catch {
      throw new ApiError('http', 'Javbuddy sent a response that is not valid JSON.', response.status);
    }
  }

  let problem: Problem | undefined;
  if (isJson) {
    try {
      problem = (await response.json()) as Problem;
    } catch {
      // not valid JSON after all
    }
  }
  if (response.status === 401) throw new ApiError('unauthorized', 'Javbuddy rejected the API key.', 401, problem);
  // Every route the extension calls exists in Javbuddy ≥ 0.14.0, and with the API off (Api__Key unset) every /api
  // route answers 404: a 404 means the API is off, or this isn't (a new enough) Javbuddy.
  if (response.status === 404) {
    throw new ApiError('api-disabled', 'Javbuddy answered 404: is the API on (Api__Key set) and is this Javbuddy ≥ 0.14.0?', 404, problem);
  }
  const detail = problem?.detail ?? problem?.title ?? response.statusText;
  throw new ApiError('http', `Javbuddy answered ${response.status}${detail ? `: ${detail}` : ''}`, response.status, problem);
}

/** POST /movies/status, chunked at 500 codes. Results come back in request order. */
export async function getStatuses(conn: Connection | null, codes: string[]): Promise<CodeStatus[]> {
  const results: CodeStatus[] = [];
  for (let i = 0; i < codes.length; i += MAX_STATUS_CODES) {
    const chunk = codes.slice(i, i + MAX_STATUS_CODES);
    const response = await request<{ items: CodeStatus[] }>(conn, 'POST', '/movies/status', { codes: chunk });
    results.push(...response.items);
  }
  return results;
}

export type AddResult = { outcome: 'added' | 'already-tracked'; movieId: number | null };

/** POST /movies. A code the library already tracks is a 409 naming the movie: the result we wanted anyway. */
export async function addMovie(conn: Connection | null, code: string): Promise<AddResult> {
  try {
    const movie = await request<MovieDetailLite>(conn, 'POST', '/movies', { code });
    return { outcome: 'added', movieId: movie.id };
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) {
      return { outcome: 'already-tracked', movieId: e.problem?.movieId ?? null };
    }
    throw e;
  }
}

/** GET /queue/status: cheap (database only), so also the connection and key test. */
export function getQueueStatus(conn: Connection | null): Promise<QueueStatus> {
  return request<QueueStatus>(conn, 'GET', '/queue/status');
}

/** GET /system/status: live-tests every integration, so it's slow. Only on demand. */
export function getSystemStatus(conn: Connection | null): Promise<SystemStatus> {
  return request<SystemStatus>(conn, 'GET', '/system/status');
}
