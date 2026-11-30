import { describe, expect, it } from 'vitest';
import { FacebookError } from '../src/facebook';
import { publishInstagramPhoto } from '../src/instagram';

const CFG = { pageId: '2123130504643292', token: 'x', apiVersion: 'v27.0' };

function fakeIg(opts: { status?: string } = {}) {
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? String(init.body) : undefined });
    let json: unknown = {};
    if (url.includes('me/accounts')) json = { data: [{ id: CFG.pageId, instagram_business_account: { id: 'IG1' } }] };
    else if (url.endsWith('/IG1/media') && init?.method === 'POST') json = { id: 'C1' };
    else if (url.includes('status_code')) json = { status_code: opts.status ?? 'FINISHED' };
    else if (url.endsWith('/IG1/media_publish')) json = { id: 'M1' };
    return new Response(JSON.stringify(json), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { fetcher, calls };
}

describe('instagram publishing', () => {
  it('creates a container from the image URL, waits, then publishes', async () => {
    const { fetcher, calls } = fakeIg();
    expect(await publishInstagramPhoto(CFG, 'PAGE_TOKEN', 'https://x/media/a.jpg', 'Caption', fetcher, 0)).toBe('M1');
    const create = calls.find((c) => c.url.endsWith('/IG1/media') && c.method === 'POST')!;
    expect(create.body).toContain('image_url=https%3A%2F%2Fx%2Fmedia%2Fa.jpg');
    expect(create.body).toContain('access_token=PAGE_TOKEN');
    expect(calls.every((c) => !c.url.includes('PAGE_TOKEN'))).toBe(true);
    expect(calls.at(-1)!.url).toContain('/IG1/media_publish');
  });

  it('a container that Meta rejects is an error and is not published', async () => {
    const { fetcher, calls } = fakeIg({ status: 'ERROR' });
    await expect(publishInstagramPhoto(CFG, 'PAGE_TOKEN', 'https://x/a.jpg', 'c', fetcher, 0)).rejects.toBeInstanceOf(FacebookError);
    expect(calls.some((c) => c.url.includes('media_publish'))).toBe(false);
  });
});
