// Dealersip HTTP client. Dealersip (app.dealersip.com) has no public API, so this replays the
// calls its own "Make a Purchase" form makes, with the dealer's consent:
//
//   POST /Inventory/Purchase        pid=-1  -> form HTML: anti-forgery token + trim list
//   POST /Inventory/UpdatePurchase  form    -> {"status":"success","pid":N}
//   POST /Inventory/UploadPicture   multipart file, pid, fileName -> {"status":"success"}
//   GET  /home/ka                           -> {"ka":true}  (the app's own keep-alive)
//
// Auth is an ASP.NET session cookie. Login is protected by reCAPTCHA, so it is never automated
// here: a person logs in in a browser and the session cookie is handed to this service
// (POST /admin/dealersip-session or npm run session:set). The keep-alive stops it idling out.

import type { Config } from '../config';
import type { CarDetails } from './parse';

type DealersipConfig = Config['dealersip'];

export class DealersipError extends Error {
  constructor(message: string, readonly detail?: unknown) {
    super(message);
    this.name = 'DealersipError';
  }
}

/** The stored session no longer works. A person must log in again (scripts/dealersip-session.ts). */
export class DealersipSessionExpiredError extends DealersipError {
  constructor() {
    super('Dealersip session expired. Log in again and store the new session.');
    this.name = 'DealersipSessionExpiredError';
  }
}

/** "abc" or "ASP.NET_SessionId=abc" -> "ASP.NET_SessionId=abc". */
export function normalizeSessionCookie(value: string): string {
  const v = value.trim().replace(/^cookie:s*/i, '');
  return v.includes('=') ? v : `ASP.NET_SessionId=${v}`;
}

/** Cookie jar for one sequence of calls: starts from the stored session, keeps cookies the server sets. */
export class DealersipSession {
  private readonly cookies = new Map<string, string>();

  constructor(readonly baseUrl: string, cookieHeader: string, private readonly fetcher: typeof fetch = fetch) {
    for (const part of cookieHeader.split(';')) {
      const i = part.indexOf('=');
      if (i > 0) this.cookies.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
    }
  }

  cookieHeader(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('Cookie', this.cookieHeader());
    headers.set('X-Requested-With', 'XMLHttpRequest');
    // Never wait forever on Dealersip (it hangs when the government RC service is down).
    const signal = init.signal ?? AbortSignal.timeout(60_000);
    const res = await this.fetcher(this.baseUrl + path, { ...init, headers, redirect: 'manual', signal });
    const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const sc of setCookies) {
      const first = sc.split(';')[0];
      const i = first.indexOf('=');
      if (i > 0) this.cookies.set(first.slice(0, i).trim(), first.slice(i + 1).trim());
    }
    const location = res.headers.get('location') ?? '';
    if ((res.status >= 300 && res.status < 400 && /\/login/i.test(location)) || /\/login/i.test(res.url ?? '')) {
      throw new DealersipSessionExpiredError();
    }
    return res;
  }
}

export function openSession(baseUrl: string, cookie: string | null, fetcher?: typeof fetch): DealersipSession {
  if (!cookie) throw new DealersipSessionExpiredError();
  return new DealersipSession(baseUrl, cookie, fetcher);
}

const FORM_HEADERS = { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' };

/** Loads the empty purchase form. Returns its HTML (token + trim list). */
export async function loadPurchaseForm(session: DealersipSession): Promise<string> {
  const res = await session.request('/Inventory/Purchase', { method: 'POST', headers: FORM_HEADERS, body: 'pid=-1' });
  if (!res.ok) throw new DealersipError(`Purchase form failed to load (HTTP ${res.status}).`);
  return res.text();
}

export function extractToken(html: string): string {
  const m = html.match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/) ||
            html.match(/value="([^"]+)"[^>]*name="__RequestVerificationToken"/);
  if (!m) throw new DealersipError('Anti-forgery token not found on the purchase form.');
  return m[1];
}

export interface PurchaseInput {
  details: CarDetails;
  trimId: number;
  stockNumber: string;
  purchaseDate: string; // YYYY-MM-DD
  /** Client's phone number (internal note in Dealersip only). */
  client?: string;
}

/** The 48 form fields of /Inventory/UpdatePurchase (names captured from the live form). */
export function buildPurchaseFields(cfg: DealersipConfig, input: PurchaseInput, token: string): Record<string, string> {
  const d = input.details;
  const price = Math.round(d.price ?? 0);
  const maxPrice = Math.round(price * (1 + cfg.sellingMarginPercent / 100));
  const notes = [input.client && `Client: ${input.client}`, d.owners && `Owner: ${d.owners}`, d.insurance && `Insurance: ${d.insurance}`, d.fuel && `Fuel: ${d.fuel}`,
    d.transmission && `Transmission: ${d.transmission}`, d.notes].filter(Boolean).join('\n').slice(0, 500);
  const highlights = (d.features ?? []).join(', ').slice(0, 1000);
  return {
    idPurchaseID: '-1',
    __RequestVerificationToken: token,
    datPurchaseDate: input.purchaseDate,
    chStatus: cfg.listingStatus,
    chTransactionType: 'P',
    vcVehicleType: 'Used',
    vcRcNumber: (d.registration ?? '').slice(0, 20),
    intTrimID: String(input.trimId),
    intSellerPartyId: String(cfg.seller.partyId),
    vcSellerId1: '',
    vcSellerId2: '',
    vcSellerName: cfg.seller.name.slice(0, 100),
    vcSellerAddress: cfg.seller.address.slice(0, 100),
    vcSellerCity: cfg.seller.city.slice(0, 50),
    vcSellerState: cfg.seller.state.slice(0, 50),
    vcSellerPostalCode: cfg.seller.postalCode.slice(0, 10),
    vcSellerPhone: cfg.seller.phone.slice(0, 11),
    vcSellerAlternatePhone: '',
    vcSellerEmail: '',
    expenseDate: '',
    expenseDescription: '',
    expenseAmount: '',
    expensePartyId: '',
    expensePaymentsJson: '[]',
    decGrossBuyingPrice: String(price),
    intTaxCode: '',
    decTaxRate: '',
    decTaxAmount: '0.00',
    decTotalExpenses: '0.00',
    intPaymentAccountId: '',
    decAmountPaid: '',
    decMarginPercent: '0',
    decMinimumSellingPrice: String(price),
    decMaximumSellingPrice: String(maxPrice),
    chStockNumber: input.stockNumber.slice(0, 10),
    vcVIN: (d.vin ?? '').slice(0, 20),
    vcSellerPlateNo: '',
    vcEngineNumber: '',
    intYear: String(d.year ?? ''),
    bintKilometers: String(Math.round(d.kilometers ?? 0)),
    decEngineHours: '',
    vcExteriorColor: (d.exteriorColor ?? '').slice(0, 20),
    vcInteriorColor: (d.interiorColor ?? '').slice(0, 20),
    bitFinancingAvailable: 'true',
    nvcNotes: notes,
    nvcHistory: '',
    nvcPromotionalContent: highlights,
    nvcWebsiteContent: '',
  };
}

async function readJson(res: Response, what: string): Promise<Record<string, unknown>> {
  const text = await res.text();
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new DealersipError(`${what}: unexpected response (HTTP ${res.status}).`, text.slice(0, 200));
  }
}

/** Creates the Purchase record. Returns Dealersip's record id (pid). */
export async function createPurchase(session: DealersipSession, cfg: DealersipConfig, input: PurchaseInput, formHtml?: string): Promise<number> {
  const html = formHtml ?? await loadPurchaseForm(session);
  const token = extractToken(html);
  const body = new URLSearchParams(buildPurchaseFields(cfg, input, token)).toString();
  const res = await session.request('/Inventory/UpdatePurchase', { method: 'POST', headers: FORM_HEADERS, body });
  const json = await readJson(res, 'Create listing');
  if (json.status !== 'success' || typeof json.pid !== 'number') {
    throw new DealersipError(`Dealersip rejected the listing: ${String(json.message ?? 'unknown error')}`, json);
  }
  return json.pid;
}

/** Uploads one photo to an existing record. */
export async function uploadPhoto(session: DealersipSession, pid: number, bytes: Uint8Array, fileName: string, mimeType: string): Promise<void> {
  const form = new FormData();
  form.append('file', new Blob([Buffer.from(bytes)], { type: mimeType || 'image/jpeg' }), fileName);
  form.append('pid', String(pid));
  form.append('fileName', fileName);
  const res = await session.request('/Inventory/UploadPicture', { method: 'POST', body: form });
  const json = await readJson(res, 'Photo upload');
  if (json.status !== 'success') throw new DealersipError(`Photo upload rejected: ${String(json.message ?? 'unknown error')}`, json);
}

/** Pings the app's keep-alive so the session does not idle out. False when the session is gone. */
export interface KeepAliveResult {
  ok: boolean;
  /** The cookies after the call: Dealersip may have issued a new session cookie. */
  cookie: string | null;
}

/**
 * Keeps the Dealersip login alive. When the short session has ended, opening a page with the
 * long-lasting "Keep me signed in on this device" cookie logs back in and issues a new session
 * cookie; the caller stores the returned cookies.
 */
export async function keepAlive(baseUrl: string, cookie: string | null, fetcher?: typeof fetch): Promise<KeepAliveResult> {
  if (!cookie) return { ok: false, cookie };
  const session = new DealersipSession(baseUrl, cookie, fetcher);
  const ping = async () => {
    try {
      return (await session.request('/home/ka?skey=&svalue=&type=', { method: 'GET' })).ok;
    } catch {
      return false;
    }
  };
  try {
    if (await ping()) return { ok: true, cookie: session.cookieHeader() };
    try { await session.request('/', { method: 'GET' }); } catch { /* still logged out */ }
    const ok = await ping();
    return { ok, cookie: ok ? session.cookieHeader() : cookie };
  } catch {
    return { ok: false, cookie };
  }
}

/**
 * Public listing link on the dealer's site: /VehicleDetail/<Make>/<Model>/stock-<pid>.
 * The site finds the car by the stock id; make/model are only for readability, so the model is
 * taken from the Dealersip trim name ("Mahindra Thar LX OPT" with make "Mahindra" -> "Thar").
 */
export function listingUrl(siteBase: string | undefined, make: string | undefined, trimName: string, pid: number): string | null {
  if (!siteBase) return null;
  const slug = (s: string) => s.trim().replace(/\s+/g, '-');
  const lowerTrim = trimName.toLowerCase();
  const knownMake = make && lowerTrim.startsWith(make.toLowerCase()) ? trimName.slice(0, make.length) : trimName.split(' ')[0];
  const model = trimName.slice(knownMake.length).trim().split(' ')[0] || 'Car';
  return `${siteBase.replace(/\/+$/, '')}/VehicleDetail/${slug(knownMake)}/${slug(model)}/stock-${pid}`;
}
