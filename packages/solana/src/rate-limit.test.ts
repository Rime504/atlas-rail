import { describe, expect, it, vi } from 'vitest';
import { RpcRateLimitedError, rateLimitFetch } from './rate-limit';

const refused = (headers?: Record<string, string>) => new Response('{}', { status: 429, headers });

describe('rateLimitFetch', () => {
  it('waits longer each time and then returns the answer', async () => {
    const answers = [refused(), refused(), new Response('ok')];
    const waits: number[] = [];
    const get = rateLimitFetch({ fetch: async () => answers.shift()!, sleep: async (ms) => void waits.push(ms) });
    expect(await (await get('http://rpc')).text()).toBe('ok');
    expect(waits).toEqual([500, 1000]);
  });

  it('follows Retry-After', async () => {
    const answers = [refused({ 'retry-after': '7' }), new Response('ok')];
    const waits: number[] = [];
    await rateLimitFetch({ fetch: async () => answers.shift()!, sleep: async (ms) => void waits.push(ms) })('http://rpc');
    expect(waits).toEqual([7000]);
  });

  it('gives up after maxWaitMs, without showing the RPC address', async () => {
    let waited = 0;
    const get = rateLimitFetch({ maxWaitMs: 20_000, fetch: async () => refused(), sleep: async (ms) => void (waited += ms) });
    const error = await get('http://rpc/?api-key=private').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RpcRateLimitedError);
    expect(String(error)).not.toContain('private');
    expect(waited).toBeLessThanOrEqual(20_000);
  });

  it('never repeats another failure', async () => {
    const failing = vi.fn(async () => new Response('', { status: 503 }));
    expect((await rateLimitFetch({ fetch: failing })('http://rpc')).status).toBe(503);
    expect(failing).toHaveBeenCalledTimes(1);
    const broken = vi.fn(async () => Promise.reject(new Error('socket closed')));
    await expect(rateLimitFetch({ fetch: broken })('http://rpc')).rejects.toThrow('socket closed');
    expect(broken).toHaveBeenCalledTimes(1);
  });
});
