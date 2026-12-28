import { describe, expect, it } from 'vitest';
import { CORS_METHODS, createHttpAdapter } from './http-adapter';

const adapter = createHttpAdapter({ logger: false });
const app = adapter.getInstance();
adapter.enableCors({ origin: '*', methods: CORS_METHODS });
app.delete('/thing', async (request) => ({ body: request.body ?? null }));

describe('createHttpAdapter', () => {
  it('lets browsers edit and delete across origins', async () => {
    const response = await app.inject({ method: 'OPTIONS', url: '/thing', headers: { origin: 'https://example.com', 'access-control-request-method': 'DELETE' } });
    for (const method of ['PATCH', 'PUT', 'DELETE']) expect(response.headers['access-control-allow-methods']).toContain(method);
  });

  it('accepts a DELETE that names JSON and has no body', async () => {
    const response = await app.inject({ method: 'DELETE', url: '/thing', headers: { 'content-type': 'application/json' } });
    expect([response.statusCode, response.json()]).toEqual([200, { body: null }]);
  });

  it('still parses, and still rejects, a DELETE body', async () => {
    const headers = { 'content-type': 'application/json' };
    expect((await app.inject({ method: 'DELETE', url: '/thing', headers, payload: '{"a":1}' })).json()).toEqual({ body: { a: 1 } });
    expect((await app.inject({ method: 'DELETE', url: '/thing', headers, payload: '{bad' })).statusCode).toBe(400);
  });
});
