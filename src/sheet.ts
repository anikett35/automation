// Stock sheet: every car the bot posts becomes a row in the Capital Cars Google Sheet. Wapkit's
// Inventory reads that sheet, so its AI agent can answer customers about the cars in stock.
//
// The sheet is written through a small Apps Script web app bound to it (docs/stock-sheet.gs): this
// service POSTs JSON with a shared secret; the script adds or updates the row by Stock No. No
// Google Cloud project or service account is needed.

import { log } from './log';

export interface SheetConfig {
  /** The Apps Script web app URL (STOCK_SHEET_URL). Empty = off. */
  url: string;
  /** Shared secret checked by the script (STOCK_SHEET_SECRET). */
  secret: string;
  /** Optional: Wapkit "sync now" for the Inventory list, so a new car is known within a minute. */
  wapkitSyncUrl?: string;
}

/** One car as a sheet row. Column names match what Wapkit's Inventory import understands. */
export interface StockRow {
  stockNo: string;
  car: string;
  make?: string;
  model?: string;
  variant?: string;
  year?: number;
  fuel?: string;
  transmission?: string;
  km?: number;
  owners?: string;
  colour?: string;
  price?: number;
  status: 'Available' | 'Sold';
  link?: string | null;
  postedOn: string;
  /** Photo links, one per line: what Wapkit's AI sends when a customer asks for photos. */
  photos?: string;
}

/** Photos per car in the sheet: as many as a car is posted with, and the most Wapkit keeps for one item. */
export const PHOTOS_PER_CAR = 10;

const PHOTO_URL = /https:\/\/app\.dealersip\.com\/PortalImages\/[^"'\s<>)]+/g;

/**
 * The car's photo links on its website page, best first. Dealersip's upload answers only
 * {"status":"success"}, so the page is where the public links are (the old-car import read the same).
 */
export function photoLinksFromPage(html: string, max = PHOTOS_PER_CAR): string[] {
  const all = [...new Set((html.match(PHOTO_URL) ?? []).map((u) => u.replace(/&amp;/g, '&')))];
  const carPhotos = all.filter((u) => /\/stockimages\//i.test(u));
  return (carPhotos.length ? carPhotos : all).slice(0, max);
}

/**
 * Reads the photo links from the car's website page. The page can show the photos a little after
 * the upload, so it tries again. Never throws: a car without photos is still written to the sheet.
 */
export async function listingPhotos(
  link: string,
  fetcher: Fetcher = fetch,
  opts: { attempts?: number; waitMs?: number } = {},
): Promise<string[]> {
  const attempts = opts.attempts ?? 3;
  const waitMs = opts.waitMs ?? 15_000;
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
    try {
      const res = await fetcher(link, { redirect: 'follow', signal: AbortSignal.timeout(20_000) });
      if (res.ok) {
        const photos = photoLinksFromPage(await res.text());
        if (photos.length) return photos;
      }
    } catch (error) {
      log.warn('listing_photos_failed', { link, attempt: i + 1, error: error instanceof Error ? error.message : String(error) });
    }
  }
  log.warn('listing_photos_none', { link });
  return [];
}

/** A photo as the dealer sent it. */
export interface StockPhoto {
  bytes: Uint8Array;
  mimeType: string;
}

/**
 * Saves the photos of a car that has no website page in the Google Drive of the stock sheet's
 * account, and returns their public links. WhatsApp keeps a received photo for about 30 days only,
 * so a link to it would stop working while the car is still for sale. Never throws: a car without
 * photos is still written to the sheet.
 */
export async function savePhotos(cfg: SheetConfig, stockNo: string, photos: StockPhoto[], fetcher: Fetcher = fetch): Promise<string[]> {
  const links: string[] = [];
  for (const [index, photo] of photos.slice(0, PHOTOS_PER_CAR).entries()) {
    try {
      const mimeType = photo.mimeType.split(';')[0].trim().toLowerCase();
      const data = await call(cfg, {
        action: 'photo', name: `${stockNo}-${index + 1}.${mimeType === 'image/png' ? 'png' : 'jpg'}`, mimeType, data: Buffer.from(photo.bytes).toString('base64'),
      }, fetcher);
      if (typeof data.url === 'string' && data.url.startsWith('https://')) links.push(data.url);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log.warn('stock_photo_failed', { stockNo, photo: index + 1, error: message });
      if (message === 'Unknown action') break; // the deployed script is older than the photo action
    }
  }
  return links;
}

export function sheetEnabled(cfg: SheetConfig | undefined): cfg is SheetConfig {
  return Boolean(cfg?.url && cfg.secret);
}

type Fetcher = typeof fetch;

async function call(cfg: SheetConfig, body: Record<string, unknown>, fetcher: Fetcher): Promise<Record<string, unknown>> {
  // Apps Script answers a POST with a redirect to the result; fetch follows it.
  const res = await fetcher(cfg.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ secret: cfg.secret, ...body }),
    redirect: 'follow',
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try { data = JSON.parse(text) as Record<string, unknown>; } catch { /* an HTML error page */ }
  if (!res.ok || data.ok !== true) throw new Error(typeof data.error === 'string' ? data.error : `Sheet answered ${res.status}`);
  return data;
}

/** Adds or updates the car's row. */
export async function upsertStockRow(cfg: SheetConfig, row: StockRow, fetcher: Fetcher = fetch): Promise<void> {
  await call(cfg, { action: 'upsert', row }, fetcher);
}

/** Sets the row's Status to Sold. Returns the car's name, or null when the stock number is not in the sheet. */
export async function markStockSold(cfg: SheetConfig, stockNo: string, fetcher: Fetcher = fetch): Promise<string | null> {
  const data = await call(cfg, { action: 'sold', stockNo }, fetcher);
  return data.found === true ? String(data.car ?? stockNo) : null;
}

/** Asks Wapkit to read the sheet now. Never throws: the hourly sync still catches up. */
export async function requestWapkitSync(cfg: SheetConfig, apiKey: string, fetcher: Fetcher = fetch): Promise<void> {
  if (!cfg.wapkitSyncUrl || !apiKey) return;
  try {
    const res = await fetcher(cfg.wapkitSyncUrl, { method: 'POST', headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) log.warn('wapkit_sync_failed', { status: res.status });
  } catch (error) {
    log.warn('wapkit_sync_failed', { error: error instanceof Error ? error.message : String(error) });
  }
}

/** "sold W251218001" from a dealer: the stock number, or null for any other message. */
export function soldCommand(text: string): string | null {
  const match = text.trim().match(/^sold\s*[:\-]?\s*([A-Za-z0-9]{4,20})$/i);
  return match ? match[1].toUpperCase() : null;
}
