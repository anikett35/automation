import { describe, expect, it, vi } from 'vitest';
import { listingPhotos, markStockSold, photoLinksFromPage, requestWapkitSync, savePhotos, soldCommand, upsertStockRow } from '../src/sheet';

const cfg = { url: 'https://script.google.com/macros/s/x/exec', secret: 's3cret', wapkitSyncUrl: 'https://wapkit.example/api/v1/inventory/abc/sync' };
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

describe('stock sheet', () => {
  it('posts the row with the secret and fails on a refused answer', async () => {
    const fetcher = vi.fn(async () => json({ ok: true }));
    await upsertStockRow(cfg, { stockNo: 'W251218001', car: '2019 Swift VXI', status: 'Available', postedOn: '2025-12-18' }, fetcher as never);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(cfg.url);
    expect(JSON.parse(String(init.body))).toMatchObject({ secret: 's3cret', action: 'upsert', row: { stockNo: 'W251218001', status: 'Available' } });
    await expect(upsertStockRow(cfg, { stockNo: 'X', car: 'x', status: 'Available', postedOn: '' }, (async () => json({ ok: false, error: 'Wrong secret' })) as never)).rejects.toThrow('Wrong secret');
    await expect(upsertStockRow(cfg, { stockNo: 'X', car: 'x', status: 'Available', postedOn: '' }, (async () => new Response('<html>', { status: 500 })) as never)).rejects.toThrow(/500/);
  });

  it('marks a car sold and says when the stock number is unknown', async () => {
    expect(await markStockSold(cfg, 'W1', (async () => json({ ok: true, found: true, car: '2019 Swift' })) as never)).toBe('2019 Swift');
    expect(await markStockSold(cfg, 'W2', (async () => json({ ok: true, found: false })) as never)).toBeNull();
  });

  it('asks Wapkit to sync with the API key, and never throws', async () => {
    const fetcher = vi.fn(async () => json({}, 500));
    await requestWapkitSync(cfg, 'key', fetcher as never);
    expect((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].headers).toEqual({ Authorization: 'Bearer key' });
    await expect(requestWapkitSync(cfg, 'key', (async () => { throw new Error('down'); }) as never)).resolves.toBeUndefined();
    const skipped = vi.fn();
    await requestWapkitSync({ ...cfg, wapkitSyncUrl: '' }, 'key', skipped as never);
    expect(skipped).not.toHaveBeenCalled();
  });

  it('takes the full-size car photos from the website page, not thumbnails or logos', () => {
    const img = (folder: string, n: number) => `https://app.dealersip.com/PortalImages/OrooFiles/${folder}/cjf-${n}.jpg`;
    const html = [
      `<img src="https://app.dealersip.com/PortalImages/OrooFiles/logo.png">`,
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((n) => `<a href="${img('stockimages', n)}"><img src="${img('thumbnails', n)}"></a>`),
      `<img src="${img('stockimages', 1)}">`,
    ].join('\n');
    expect(photoLinksFromPage(html)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => img('stockimages', n)));
    expect(photoLinksFromPage('<html>no photos</html>')).toEqual([]);
  });

  it('tries the page again when the photos are not on it yet, and never throws', async () => {
    const photo = 'https://app.dealersip.com/PortalImages/OrooFiles/stockimages/cjf-1.jpg';
    const pages = [new Response('<html></html>'), new Response(`<img src="${photo}">`)];
    const fetcher = vi.fn(async () => pages.shift()!);
    expect(await listingPhotos('https://capitalcars.in/VehicleDetail/A/B/stock-1', fetcher as never, { waitMs: 0 })).toEqual([photo]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(await listingPhotos('https://x', (async () => { throw new Error('down'); }) as never, { attempts: 2, waitMs: 0 })).toEqual([]);
  });

  it('saves up to ten of the dealer photos and keeps the links that worked', async () => {
    const photo = { bytes: new Uint8Array([1, 2, 3]), mimeType: 'image/jpeg; charset=binary' };
    let n = 0;
    const fetcher = vi.fn(async () => (++n === 2 ? json({}, 500) : json({ ok: true, url: `https://lh3.googleusercontent.com/d/p${n}` })));
    expect(await savePhotos(cfg, 'NONUM1', Array(12).fill(photo), fetcher as never)).toEqual([1, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => `https://lh3.googleusercontent.com/d/p${i}`));
    expect(fetcher).toHaveBeenCalledTimes(10);
    const body = JSON.parse(String((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body).toEqual({ secret: 's3cret', action: 'photo', name: 'NONUM1-1.jpg', mimeType: 'image/jpeg', data: 'AQID' });
  });

  it('stops at once when the deployed script does not know photos yet', async () => {
    const fetcher = vi.fn(async () => json({ ok: false, error: 'Unknown action' }));
    const photo = { bytes: new Uint8Array([1]), mimeType: 'image/png' };
    expect(await savePhotos(cfg, 'X', [photo, photo], fetcher as never)).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('reads "sold <stock no>" and nothing else', () => {
    expect(soldCommand('sold W251218001')).toBe('W251218001');
    expect(soldCommand('Sold: w251218001 ')).toBe('W251218001');
    expect(soldCommand('car sold')).toBeNull();
    expect(soldCommand('sold the swift yesterday')).toBeNull();
    expect(soldCommand('price 5 lakh')).toBeNull();
  });
});
