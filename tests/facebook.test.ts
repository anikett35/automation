import { describe, expect, it } from 'vitest';
import { carCaption, facebookEnabled, FacebookError, pageAccessToken, pageConfig, postCarToPage, postUnpublishedTest, SOCIAL_HASHTAGS, uploadUnpublishedPhoto } from '../src/facebook';

const PAGE = { pageId: '2123130504643292', token: 'PAGE_TOKEN_DERIVED', apiVersion: 'v27.0' };

const CFG = { pageId: '2123130504643292', token: 'PAGE_TOKEN_TEST', apiVersion: 'v27.0' };
const PAGE_TOKEN = 'PAGE_TOKEN_DERIVED';
const PHOTO = { bytes: new Uint8Array([1, 2, 3]), mimeType: 'image/jpeg', name: 'W1-1.jpg' };

/** Fake Graph API: records each call, answers with ids (or an error). */
function fakeGraph(answer: (url: string, body: FormData | URLSearchParams) => { status?: number; json: unknown }) {
  const calls: Array<{ url: string; body: FormData | URLSearchParams | undefined }> = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body as FormData | URLSearchParams | undefined;
    calls.push({ url, body });
    if (url.includes('/me/accounts')) return new Response(JSON.stringify({ data: [{ id: '2123130504643292', access_token: PAGE_TOKEN }, { id: '999', access_token: 'OTHER' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    const { status = 200, json } = answer(url, body as FormData | URLSearchParams);
    return new Response(JSON.stringify(json), { status, headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { fetcher, calls };
}

describe('facebook posting', () => {
  it('is off until both the Page id and the token are set', () => {
    expect(facebookEnabled({ pageId: '', token: 'x', apiVersion: 'v27.0' })).toBe(false);
    expect(facebookEnabled({ pageId: '1', token: '', apiVersion: 'v27.0' })).toBe(false);
    expect(facebookEnabled(CFG)).toBe(true);
  });

  it('uploads each photo unpublished, then one post that attaches all of them', async () => {
    let n = 0;
    const { fetcher, calls } = fakeGraph((url) => ({ json: url.endsWith('/photos') ? { id: `photo_${++n}` } : { id: 'post_1' } }));
    const postId = await postCarToPage(PAGE, 'Caption text', [PHOTO, { ...PHOTO, name: 'W1-2.jpg' }], fetcher);

    expect(postId).toBe('post_1');
    const posts = calls;
    expect(posts.map((c) => c.url)).toEqual([
      'https://graph.facebook.com/v27.0/2123130504643292/photos',
      'https://graph.facebook.com/v27.0/2123130504643292/photos',
      'https://graph.facebook.com/v27.0/2123130504643292/feed',
    ]);
    const photoForm = posts[0].body as FormData;
    expect(photoForm.get('published')).toBe('false');
    expect(photoForm.get('access_token')).toBe(PAGE_TOKEN);
    const feed = posts[2].body as URLSearchParams;
    expect(feed.get('message')).toBe('Caption text');
    expect(JSON.parse(feed.get('attached_media[0]') ?? '')).toEqual({ media_fbid: 'photo_1' });
    expect(JSON.parse(feed.get('attached_media[1]') ?? '')).toEqual({ media_fbid: 'photo_2' });
  });

  it('never puts the system-user token in the URL, and sends the Page token in the body', async () => {
    const { fetcher, calls } = fakeGraph((url) => ({ json: url.endsWith('/photos') ? { id: 'p' } : { id: 'x' } }));
    await postCarToPage(PAGE, 'c', [PHOTO], fetcher);
    expect(calls.every((c) => !c.url.includes(PAGE.token))).toBe(true);
    expect(calls.every((c) => c.body !== undefined)).toBe(true);
  });

  it('turns a Graph API error into a FacebookError with the message', async () => {
    const { fetcher } = fakeGraph(() => ({ status: 400, json: { error: { message: 'Invalid OAuth access token.', code: 190 } } }));
    const err = await uploadUnpublishedPhoto(PAGE, PHOTO, fetcher).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FacebookError);
    expect((err as FacebookError).message).toBe('Invalid OAuth access token.');
    expect((err as FacebookError).code).toBe(190);
  });

  it('pageConfig swaps in the Page token from me/accounts', async () => {
    const { fetcher, calls } = fakeGraph(() => ({ json: {} }));
    const page = await pageConfig({ ...CFG, token: 'SYSTEM_USER_OTHER' }, fetcher);
    expect(page.token).toBe(PAGE_TOKEN);
    expect(calls[0].url).toBe('https://graph.facebook.com/v27.0/me/accounts?fields=id,access_token&limit=100');
  });

  it('fails clearly when the token does not manage the Page', async () => {
    const { fetcher } = fakeGraph(() => ({ json: {} }));
    const other = { ...CFG, pageId: '555' };
    await expect(pageAccessToken(other, fetcher)).rejects.toThrow('not found in me/accounts');
  });

  it('the test post is unpublished and sends nothing else', async () => {
    const { fetcher, calls } = fakeGraph(() => ({ json: { id: 'test_1' } }));
    expect(await postUnpublishedTest(PAGE, fetcher)).toBe('test_1');
    const body = calls[0].body as URLSearchParams;
    expect(body.get('published')).toBe('false');
    expect(body.get('attached_media[0]')).toBeNull();
  });

  it('caption is plain text: no WhatsApp bold markers, Indian rupee format, the listing link', () => {
    const text = carCaption({ trimName: 'Maruti Suzuki Baleno DELTA', year: 2016, price: 350000, kilometers: 5000, color: 'White', rc: 'MH43BE9697', link: 'https://capitalcars.in/x' });
    expect(text).toBe([
      '2016 Maruti Suzuki Baleno DELTA',
      'Price: Rs 3,50,000',
      'Kilometres: 5,000 km',
      'Colour: White',
      '',
      'View listing: https://capitalcars.in/x',
      '',
      SOCIAL_HASHTAGS.map((t) => `#${t}`).join(' '),
    ].join('\n'));
    expect(SOCIAL_HASHTAGS.length).toBeLessThanOrEqual(30);
    expect(text).not.toContain('*');
    expect(text).not.toContain('MH43BE9697');
  });
});

describe('public legal pages', () => {
  it('privacy policy names the business, the contact email, and the Facebook use', async () => {
    const { privacyPage, legalInfo } = await import('../src/legal-pages');
    const html = privacyPage(legalInfo({}));
    expect(html).toContain('Privacy Policy');
    expect(html).toContain('capitalcarscc@gmail.com');
    expect(html).toContain('Capital cars');
    expect(html).toContain('Facebook data');
  });

  it('terms page is served with the same contact details', async () => {
    const { termsPage, legalInfo } = await import('../src/legal-pages');
    expect(termsPage(legalInfo({ LEGAL_CONTACT_EMAIL: 'x@example.com' }))).toContain('x@example.com');
  });
});

describe('photo store and Make sender', () => {
  it('keeps fetched photo bytes only for a few minutes, and never more than the byte cap', async () => {
    const { newPhotoId, cachePut, cacheGet } = await import('../src/media-store');
    const id = newPhotoId();
    expect(id.length).toBeGreaterThanOrEqual(20);
    cachePut(id, new Uint8Array([9, 9]), 'image/jpeg', 1000);
    expect(cacheGet(id, 1000)?.mimeType).toBe('image/jpeg');
    expect(cacheGet(id, 1000 + 9 * 60 * 1000)).not.toBeNull();
    expect(cacheGet(id, 1000 + 11 * 60 * 1000)).toBeNull();
    expect(cacheGet('no-such-id', 1000)).toBeNull();

    const big = () => new Uint8Array(12 * 1024 * 1024);
    for (const key of ['a', 'b', 'c']) cachePut(key, big(), 'image/jpeg', 5000);
    expect(cacheGet('a', 5000)).toBeNull(); // oldest dropped: 36 MB is over the 30 MB cap
    expect(cacheGet('c', 5000)).not.toBeNull();
  });

  it('posts the car to the Make webhook with the API key header and the photo links', async () => {
    const { sendToMake } = await import('../src/make');
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const fetcher = (async (url: string, init: RequestInit) => { seen.push({ url, init }); return new Response('Accepted', { status: 200 }); }) as unknown as typeof fetch;
    await sendToMake({ webhookUrl: 'https://hook.example/abc', webhookUrlInstagram: '', apiKey: 'KEY1' }, { caption: 'c', link: 'l', stockNumber: 'W1', photos: ['https://x/media/1'], photoUrl: 'https://x/media/1', channels: { facebook: true, instagram: false }, replyTo: 'bot|919|lead1' }, fetcher);
    expect(seen[0].url).toBe('https://hook.example/abc');
    expect((seen[0].init.headers as Record<string, string>)['x-make-apikey']).toBe('KEY1');
    expect(JSON.parse(seen[0].init.body as string)).toEqual({ caption: 'c', link: 'l', stockNumber: 'W1', photos: ['https://x/media/1'], photoUrl: 'https://x/media/1', channels: { facebook: true, instagram: false }, replyTo: 'bot|919|lead1' });
  });

  it('reports a failed Make webhook', async () => {
    const { sendToMake, MakeError } = await import('../src/make');
    const fetcher = (async () => new Response('bad key', { status: 401 })) as unknown as typeof fetch;
    await expect(sendToMake({ webhookUrl: 'https://hook.example/abc', webhookUrlInstagram: '', apiKey: 'x' }, { caption: '', link: null, stockNumber: '', photos: [], photoUrl: null, channels: { facebook: true, instagram: false }, replyTo: 'bot|919|lead1' }, fetcher)).rejects.toBeInstanceOf(MakeError);
  });
});
