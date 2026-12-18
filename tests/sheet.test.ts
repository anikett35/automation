import { describe, expect, it, vi } from 'vitest';
import { markStockSold, requestWapkitSync, soldCommand, upsertStockRow } from '../src/sheet';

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

  it('reads "sold <stock no>" and nothing else', () => {
    expect(soldCommand('sold W251218001')).toBe('W251218001');
    expect(soldCommand('Sold: w251218001 ')).toBe('W251218001');
    expect(soldCommand('car sold')).toBeNull();
    expect(soldCommand('sold the swift yesterday')).toBeNull();
    expect(soldCommand('price 5 lakh')).toBeNull();
  });
});
