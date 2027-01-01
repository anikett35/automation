// RC (registration certificate) lookup through Dealersip's own "Fill" feature.
//
// Dealersip's purchase form has an RC Number box with "Fill" / "Rpt" buttons. Both call
//   POST /Inventory/GetRcVerification   rc=<RC>&itype=report&pid=-1
// and get back the government RC record plus Dealersip's own trim for it:
//   { status: "success",
//     message: { rc_number, vehicle_chasi_number, maker_description, maker_model, fuel_type, color,
//                manufacturing_date_formatted, owner_number, insurance_upto, financed, ...,
//                owner_name, present_address, mobile_number, ... },     <- personal data
//     vehicle: { Item1: <intTrimID>, Item2: "<trim name>" } }
// Each lookup can use a paid Dealersip credit, so callers cache the result per RC number.
// Only car fields are kept: the owner's name, father's name, addresses and phone are never
// stored, logged or forwarded.

import type { CarDetails } from './parse';
import type { DealersipSession } from './client';
import { DealersipError, DealersipSessionExpiredError, extractToken } from './client';

export interface RcInfo {
  rc: string;
  found: boolean;
  /** Why the lookup gave nothing (shown to the dealer). */
  error?: string;
  /** The government RC service was down: try again later, never cache. */
  temporary?: boolean;
  vin?: string;
  maker?: string;      // "MARUTI SUZUKI INDIA LTD"
  makerModel?: string; // "BALENO DELTA"
  fuel?: string;
  color?: string;
  year?: number;
  owners?: string;
  insuranceUpto?: string; // yyyy-mm-dd
  financed?: boolean;
  trimId?: number;
  trimName?: string;
}

const PLATE = /\b([A-Z]{2})[\s-]?(\d{1,2})[\s-]?([A-Z]{0,3})[\s-]?(\d{4})\b/i;
const BH_PLATE = /\b(\d{2})[\s-]?(BH)[\s-]?(\d{4})[\s-]?([A-Z]{1,2})\b/i;
const STATES = new Set(['AN', 'AP', 'AR', 'AS', 'BR', 'CG', 'CH', 'DD', 'DL', 'DN', 'GA', 'GJ', 'HP', 'HR', 'JH', 'JK', 'KA', 'KL',
  'LA', 'LD', 'MH', 'ML', 'MN', 'MP', 'MZ', 'NL', 'OD', 'OR', 'PB', 'PY', 'RJ', 'SK', 'TG', 'TN', 'TR', 'TS', 'UK', 'UA', 'UP', 'WB']);

/** "mh 12 ab 1234" / "MH-12-AB-1234" -> "MH12AB1234"; null when it is not an Indian RC number. */
export function normalizeRc(value: string | undefined | null): string | null {
  if (!value) return null;
  // "RCMH12AB1234": the plate written straight after the word RC.
  const text = String(value).toUpperCase().replace(/\bRC(?=[A-Z]{2}\d)/g, 'RC ');
  const bh = text.match(BH_PLATE);
  if (bh) return `${bh[1]}BH${bh[3]}${bh[4]}`;
  const m = text.match(PLATE);
  if (!m || !STATES.has(m[1])) return null;
  return `${m[1]}${m[2].padStart(2, '0')}${m[3]}${m[4]}`;
}

/**
 * The number plate in the form the website accepts as a VIN (11 letters and numbers or more). Used when the
 * RC check gives no chassis number, so the dealer is not asked for one.
 */
export function plateAsVin(plate: string): string {
  const vin = `RC${plate}`;
  return vin.length >= 11 ? vin : `RCNO${plate}`;
}

/**
 * The number plate a "VIN" really is, or null for a real chassis number. Dealers asked for the VIN send
 * the plate again ("RCMH12AB1234"), and the website would show that as the chassis number.
 */
export function plateInVin(value: string | undefined | null): string | null {
  const bare = String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^(?:RC|REG|VIN|NUMBER|NO)+(?=[A-Z]{2}\d|\d{2}BH)/, '');
  return /^(?:[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}|\d{2}BH\d{4}[A-Z]{1,2})$/.test(bare) ? normalizeRc(bare) : null;
}

/** An RC number written anywhere in the dealer's texts ("RC MH12AB1234", a line with just the plate). */
export function findRcInText(texts: string[]): string | null {
  // Latest message first: a corrected RC ("RC Number - MH31CD5678" after MH12AB1234) wins.
  for (const t of [...texts].reverse()) {
    for (const line of String(t ?? '').split(/\r?\n/)) {
      const rc = normalizeRc(line);
      if (rc) return rc;
    }
  }
  return null;
}

function title(s: string): string {
  return s.toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim().replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

const COLOR_WORDS: Record<string, string> = { PORCLN: 'Porcelain', WHT: 'White', BLK: 'Black', SLVR: 'Silver', SLV: 'Silver', GRY: 'Grey', MET: 'Metallic', RD: 'Red', BLU: 'Blue', BRN: 'Brown', GLD: 'Gold' };
function cleanColor(raw: string): string {
  return title(raw.toUpperCase().split(/[_\s]+/).map((w) => COLOR_WORDS[w] ?? w).join(' '));
}

/** "/Date(1806292800000)/" or "2027-03-29" -> "2027-03-29". */
function isoDate(v: unknown): string | undefined {
  if (typeof v !== 'string' || !v) return undefined;
  const ms = v.match(/\/Date\((-?\d+)\)\//);
  const d = ms ? new Date(Number(ms[1])) : new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString().slice(0, 10);
}

/** Turns Dealersip's GetRcVerification JSON into car fields. Personal fields are dropped here. */
export function parseRcResponse(rc: string, json: unknown): RcInfo {
  const j = (json ?? {}) as { status?: string; message?: unknown; vehicle?: { Item1?: number; Item2?: string } | null };
  if (j.status !== 'success' || !j.message || typeof j.message !== 'object') {
    const msg = typeof j.message === 'string' ? j.message.replace(/<[^>]+>/g, '').slice(0, 160) : 'RC not found';
    return { rc, found: false, error: msg, temporary: /down|try after|try again|later|timeout|time out|unavailable|busy/i.test(msg) };
  }
  const m = j.message as Record<string, unknown>;
  const str = (k: string) => (typeof m[k] === 'string' && (m[k] as string).trim() ? (m[k] as string).trim() : undefined);
  const chassis = str('vehicle_chasi_number')?.toUpperCase().replace(/\s+/g, '');
  const mfg = str('manufacturing_date_formatted') ?? str('manufacturing_date') ?? '';
  const year = Number((mfg.match(/(19|20)\d{2}/) ?? [])[0]) || Number((isoDate(m.registration_date) ?? '').slice(0, 4)) || undefined;
  const ownerNo = m.owner_number;
  const trimId = Number(j.vehicle?.Item1) || undefined;
  return {
    rc,
    found: true,
    // VAHAN sometimes masks part of the chassis number ("MA3TESTVIN00*****"): unusable as a VIN.
    vin: chassis && /^[A-Z0-9]{11,20}$/.test(chassis) ? chassis : undefined,
    maker: str('maker_description'),
    makerModel: str('maker_model'),
    fuel: str('fuel_type') ? title(str('fuel_type')!) : undefined,
    color: str('color') ? cleanColor(str('color')!) : undefined,
    year,
    owners: typeof ownerNo === 'number' || (typeof ownerNo === 'string' && /^\d+$/.test(ownerNo)) ? String(ownerNo) : undefined,
    insuranceUpto: isoDate(m.insurance_upto),
    financed: typeof m.financed === 'boolean' ? m.financed : undefined,
    trimId: trimId && trimId > 0 ? trimId : undefined,
    trimName: trimId && j.vehicle?.Item2 ? String(j.vehicle.Item2).trim() : undefined,
  };
}

/** Calls Dealersip's RC lookup. `formHtml` is an already loaded purchase form (for the token). */
export async function lookupRc(session: DealersipSession, rc: string, formHtml: string): Promise<RcInfo> {
  const token = extractToken(formHtml);
  const body = new URLSearchParams({ rc, itype: 'report', pid: '-1', __RequestVerificationToken: token }).toString();
  const res = await session.request('/Inventory/GetRcVerification', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest', RequestVerificationToken: token },
    body,
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new DealersipError(`RC lookup failed (HTTP ${res.status}).`);
  const text = await res.text();
  let json: unknown;
  try { json = JSON.parse(text); } catch {
    if (/login/i.test(text)) throw new DealersipSessionExpiredError();
    throw new DealersipError('RC lookup returned something that is not JSON.');
  }
  return parseRcResponse(rc, json);
}

/**
 * The make as it is written in the trim name: the leading trim-name words that also appear in the
 * RC maker ("Maruti Suzuki Baleno DELTA" + "MARUTI SUZUKI INDIA LTD" -> "Maruti Suzuki").
 */
export function makeFromTrim(trimName: string, maker?: string): string | undefined {
  const words = trimName.split(/\s+/);
  const makerWords = new Set((maker ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
  const out: string[] = [];
  for (const w of words) {
    if (makerWords.has(w.toLowerCase())) out.push(w); else break;
  }
  return out.length > 0 ? out.join(' ') : words[0];
}

/** Car fields from an RC record, for merging under what the dealer typed. */
export function rcDetails(info: RcInfo): CarDetails {
  if (!info.found) return { registration: info.rc };
  const out: CarDetails = { registration: info.rc };
  if (info.trimName) {
    const make = makeFromTrim(info.trimName, info.maker);
    out.make = make;
    out.model = make && info.trimName.startsWith(make) ? info.trimName.slice(make.length).trim() : info.trimName;
  } else if (info.makerModel) {
    out.model = title(info.makerModel);
  }
  if (info.vin) out.vin = info.vin;
  if (info.fuel) out.fuel = info.fuel;
  if (info.year) out.year = info.year;
  if (info.color) out.exteriorColor = info.color;
  if (info.owners) out.owners = info.owners === '1' ? '1st owner' : info.owners === '2' ? '2nd owner' : info.owners === '3' ? '3rd owner' : `${info.owners}th owner`;
  if (info.insuranceUpto) out.insurance = `Valid till ${info.insuranceUpto}`;
  return out;
}

/**
 * The car's plate from several photo readings, or null when unsure. The most frequent reading wins
 * when every other reading is one misread character away from it ("MH08AW5571" for MH08AN5571) or
 * it is seen more often than all others together. A clearly different plate (another car in the
 * picture) with no majority gives null.
 */
export function choosePlate(readings: string[]): string | null {
  if (readings.length === 0) return null;
  const counts = new Map<string, number>();
  for (const p of readings) counts.set(p, (counts.get(p) ?? 0) + 1);
  const [best, bestCount] = [...counts].sort((x, y) => y[1] - x[1])[0];
  const others = [...counts].filter(([p]) => p !== best);
  const oneOff = (p: string) => p.length === best.length && [...p].filter((c, i) => c !== best[i]).length <= 1;
  if (others.every(([p]) => oneOff(p))) return best;
  const rest = others.reduce((n, [, c]) => n + c, 0);
  return bestCount >= 2 && bestCount > rest ? best : null;
}
