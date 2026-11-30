import { describe, expect, it } from 'vitest';
import { carCaption, facebookEnabled, FacebookError, postCarToPage, postUnpublishedTest, uploadUnpublishedPhoto } from '../src/facebook';

const CFG = { pageId: '2123130504643292', token: 'PAGE_TOKEN_TEST', apiVersion: 'v27.0' };
const PHOTO = { bytes: new Uint8Array([1, 2, 3]), mimeType: 'image/jpeg', name: 'W1-1.jpg' };

/** Fake Graph API: records each call, answers with ids (or an error). */
function fakeGraph(answer: (url: string, body: FormData | URLSearchParams) => { status?: number; json: unknown }) {
  const calls: Array<{ url: string; body: FormData | URLSearchParams }> = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body as FormData | URLSearchParams;
    calls.push({ url, body });
    const { status = 200, json } = answer(url, body);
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
    const postId = await postCarToPage(CFG, 'Caption text', [PHOTO, { ...PHOTO, name: 'W1-2.jpg' }], fetcher);

    expect(postId).toBe('post_1');
    expect(calls.map((c) => c.url)).toEqual([
      'https://graph.facebook.com/v27.0/2123130504643292/photos',
      'https://graph.facebook.com/v27.0/2123130504643292/photos',
      'https://graph.facebook.com/v27.0/2123130504643292/feed',
    ]);
    const photoForm = calls[0].body as FormData;
    expect(photoForm.get('published')).toBe('false');
    expect(photoForm.get('access_token')).toBe(CFG.token);
    const feed = calls[2].body as URLSearchParams;
    expect(feed.get('message')).toBe('Caption text');
    expect(JSON.parse(feed.get('attached_media[0]') ?? '')).toEqual({ media_fbid: 'photo_1' });
    expect(JSON.parse(feed.get('attached_media[1]') ?? '')).toEqual({ media_fbid: 'photo_2' });
  });

  it('never puts the token in the URL', async () => {
    const { fetcher, calls } = fakeGraph((url) => ({ json: url.endsWith('/photos') ? { id: 'p' } : { id: 'x' } }));
    await postCarToPage(CFG, 'c', [PHOTO], fetcher);
    expect(calls.every((c) => !c.url.includes(CFG.token))).toBe(true);
  });

  it('turns a Graph API error into a FacebookError with the message', async () => {
    const { fetcher } = fakeGraph(() => ({ status: 400, json: { error: { message: 'Invalid OAuth access token.', code: 190 } } }));
    const err = await uploadUnpublishedPhoto(CFG, PHOTO, fetcher).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FacebookError);
    expect((err as FacebookError).message).toBe('Invalid OAuth access token.');
    expect((err as FacebookError).code).toBe(190);
  });

  it('the test post is unpublished and sends nothing else', async () => {
    const { fetcher, calls } = fakeGraph(() => ({ json: { id: 'test_1' } }));
    expect(await postUnpublishedTest(CFG, fetcher)).toBe('test_1');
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
      'RC: MH43BE9697',
      '',
      'View listing: https://capitalcars.in/x',
    ].join('\n'));
    expect(text).not.toContain('*');
  });
});
