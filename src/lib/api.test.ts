import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, addMovie, getQueueStatus, getStatuses } from './api';

const conn = { baseUrl: 'http://jb.test', apiKey: 'k' };

function respond(status: number, body: string, type: string | null) {
  const fetch = vi.fn(async () => new Response(status === 204 ? null : body, { status, headers: type ? { 'Content-Type': type } : {} }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

async function failure(p: Promise<unknown>): Promise<ApiError> {
  const e = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(e).toBeInstanceOf(ApiError);
  return e as ApiError;
}

afterEach(() => vi.unstubAllGlobals());

describe('request errors', () => {
  it('reports a 404 on any route as the API being off', async () => {
    respond(404, '{"title":"Not Found","status":404}', 'application/problem+json');
    expect((await failure(getStatuses(conn, ['ABP-123']))).kind).toBe('api-disabled');
    respond(404, '<html>nginx</html>', 'text/html');
    expect((await failure(addMovie(conn, 'ABP-123'))).kind).toBe('api-disabled');
  });

  it('reports a rejected key', async () => {
    respond(401, '{"title":"Unauthorized","status":401}', 'application/problem+json');
    expect((await failure(getQueueStatus(conn))).kind).toBe('unauthorized');
  });

  it('does not parse an HTML page that answers 200 (a login page in front of Javbuddy)', async () => {
    respond(200, '<!doctype html><title>Sign in</title>', 'text/html; charset=utf-8');
    const e = await failure(getQueueStatus(conn));
    expect(e.kind).toBe('http');
    expect(e.message).toContain('not Javbuddy');
  });

  it('reports invalid JSON as an API error', async () => {
    respond(200, '{"count": ', 'application/json');
    expect((await failure(getQueueStatus(conn))).kind).toBe('http');
  });

  it('keeps the status of other errors, without reading an HTML body as a problem', async () => {
    respond(502, '<html>Bad gateway</html>', 'text/html');
    const e = await failure(getQueueStatus(conn));
    expect(e.kind).toBe('http');
    expect(e.status).toBe(502);
    expect(e.problem).toBeUndefined();
  });
});

describe('addMovie', () => {
  it('treats 409 as already tracked', async () => {
    respond(409, '{"title":"Conflict","status":409,"movieId":7,"matchedCode":"ABP-123"}', 'application/problem+json');
    await expect(addMovie(conn, 'abp-123')).resolves.toEqual({ outcome: 'already-tracked', movieId: 7 });
  });

  it('sends the key in a header, never in the URL', async () => {
    const fetch = respond(201, '{"id":3,"code":"ABP-123","title":null}', 'application/json; charset=utf-8');
    await expect(addMovie(conn, 'ABP-123')).resolves.toEqual({ outcome: 'added', movieId: 3 });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://jb.test/api/v1/movies');
    expect((init.headers as Record<string, string>)['X-Api-Key']).toBe('k');
  });
});
