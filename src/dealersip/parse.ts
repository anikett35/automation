// Car details: one shape for everything we read from a dealer's WhatsApp messages,
// whether it came from "key: value" text or from the AI reading a details card.

import { plateInVin } from './rc';

export interface CarDetails {
  make?: string;
  model?: string;
  variant?: string;
  fuel?: string;
  transmission?: string;
  year?: number;
  kilometers?: number;
  price?: number;
  exteriorColor?: string;
  interiorColor?: string;
  vin?: string;
  registration?: string;
  owners?: string;
  insurance?: string;
  features?: string[];
  notes?: string;
}

/**
 * Common typing mistakes, put right before anything reads a number: "4.4 lak" -> "4.4 lakh",
 * "4,4 lakh" -> "4.4 lakh", "54 hazar" -> "54 thousand", "54000 kn" -> "54000 km",
 * "4 lakh 40 thousand" -> "4.40 lakh". Only words that follow a number are changed.
 */
export function fixTyping(text: string): string {
  const combined = (_: string, lakh: string, rest: string) => `${lakh}.${rest.padStart(2, '0')} lakh`;
  return String(text ?? '')
    .replace(/(\d)\s*(?:lak|lack|lkh|laks|lakhh|lax)\b/gi, '$1 lakh')
    .replace(/(\d)\s*(?:hazar|hazaar|hajar|hzr|thousnd|thosand|thousend)\b/gi, '$1 thousand')
    .replace(/(\d\s*k?)\s*(?:kn|kmm|klm|kilomiter|kilometar|kilomitar)s?\b/gi, '$1 km')
    .replace(/\b(\d{1,3}),(\d{1,2})(?=\s*(?:lakhs?|lacs?|crores?|cr)\b)/gi, '$1.$2')
    // "k" is left out here: "4 lakh 54k" is a price and the kilometres.
    .replace(/(?<![\d.,])(\d{1,3})\s*(?:lakhs?|lacs?)\s*(?:and\s+)?(\d{1,2})\s*thousand\b(?!\s*(?:kms?|kilomet|run|driven))/gi, combined)
    .replace(/(?<![\d.,])(\d{1,3})\s*(?:lakhs?|lacs?)\s+(\d{2})(?=\s*(?:\/-|only)?\s*(?:$|[,;\n]))/gi, combined);
}

/**
 * Indian dealer shorthand to a whole number.
 *   "58000" "58,000" -> 58000     "58K" "58k km" -> 58000
 *   "5 lakh" "5.5L" "5.5 lac"     -> 500000 / 550000
 *   "12,50,000"                    -> 1250000
 *   "1.2 cr" "1.2 crore"           -> 12000000
 *   "22.000" "20.75.000"           -> 22000 / 2075000 (dots as thousands separators)
 * Returns undefined when the text has no number.
 */
export function parseIndianNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
  if (typeof value !== 'string') return undefined;
  let text = fixTyping(value).toLowerCase().replace(/₹|rs\.?|inr/g, '').trim();
  // Dots used as thousands separators: "20.75.000" (Indian grouping) and "22.000" -> digits only.
  // A single dot before a unit stays a decimal point: "5.5 lakh", "4.25 l".
  text = text.replace(/\b\d{1,3}(?:\.\d{2,3}){2,}\b/g, (m) => m.replace(/\./g, ''));
  text = text.replace(/\b(\d{1,3})\.(\d{3})\b(?!\s*(?:k|thousand|l|lac|lacs|lakh|lakhs|cr|crore|crores)\b)/g, '$1$2');
  const match = text.match(/(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|l|lac|lacs|lakh|lakhs|cr|crore|crores)?\b/);
  if (!match) return undefined;
  const base = Number.parseFloat(match[1].replace(/,/g, ''));
  if (!Number.isFinite(base)) return undefined;
  const unit = match[2] ?? '';
  const multiplier =
    unit === 'k' || unit === 'thousand' ? 1_000
    : ['l', 'lac', 'lacs', 'lakh', 'lakhs'].includes(unit) ? 100_000
    : ['cr', 'crore', 'crores'].includes(unit) ? 10_000_000
    : 1;
  return Math.round(base * multiplier);
}

const KEY_ALIASES: Record<string, keyof CarDetails> = {
  make: 'make', brand: 'make', car_make: 'make',
  model: 'model', car_model: 'model', modal: 'model',
  variant: 'variant', trim: 'variant', version: 'variant',
  fuel: 'fuel',
  transmission: 'transmission', gear: 'transmission',
  year: 'year', model_year: 'year', mfg: 'year',
  km: 'kilometers', kms: 'kilometers', kilometers: 'kilometers', kilometres: 'kilometers', odometer: 'kilometers', driven: 'kilometers',
  price: 'price', rate: 'price', cost: 'price', amount: 'price', prise: 'price', prize: 'price', prce: 'price', pirce: 'price',
  kn: 'kilometers', klm: 'kilometers',
  color: 'exteriorColor', colour: 'exteriorColor', exterior: 'exteriorColor', colur: 'exteriorColor', colr: 'exteriorColor', coulor: 'exteriorColor',
  interior: 'interiorColor', interior_color: 'interiorColor', interior_colour: 'interiorColor',
  vin: 'vin', chassis: 'vin', chassis_no: 'vin',
  reg: 'registration', registration: 'registration', rc: 'registration', number: 'registration',
  rc_no: 'registration', rc_number: 'registration', reg_no: 'registration', registration_no: 'registration', vehicle_no: 'registration', car_no: 'registration',
  owner: 'owners', owners: 'owners', ownership: 'owners',
  insurance: 'insurance', insur: 'insurance', insu: 'insurance',
  notes: 'notes', features: 'notes',
};

/** Reads "key: value" lines. Accepts ":", "=", "–", "—" or "-" as separator, and a leading bullet. Unknown keys are ignored. */
export function parseKeyValueText(text: string): CarDetails {
  const out: CarDetails = {};
  let carName = '';
  // Forwarded adverts put an emoji, not a new line, between the details.
  const lines = String(text ?? '').replace(/[\p{Emoji_Modifier}\u200d\ufe0f]/gu, '').replace(/\p{Extended_Pictographic}/gu, '\n').split(/\r?\n/);
  for (const line of lines) {
    // ":-" is one separator ("Insur :- Lapsed").
    const m = line.match(/^[\s▪•●◦*·\-]*([a-zA-Z][a-zA-Z _]{0,20}?)\s*(?::\s*-|[:=–—-])\s*(.+?)\s*$/);
    if (!m) continue;
    const label = m[1].trim().toLowerCase().replace(/\s+/g, '_');
    if (['car_name', 'vehicle', 'vehicle_name'].includes(label)) { carName = unmarked(m[2]); continue; }
    const key = KEY_ALIASES[label];
    if (!key) continue;
    assignField(out, key, unmarked(m[2]));
  }
  // "Car name - Maruti Suzuki Alto" with "Car model - 800 VXI" is one model written over two lines.
  if (carName) {
    const said = new Set(carName.toLowerCase().split(/\s+/));
    const more = (out.model ?? '').split(/\s+/).filter((w) => w && !said.has(w.toLowerCase()));
    out.model = [carName, ...more].join(' ');
  }
  return out;
}

function assignField(out: CarDetails, key: keyof CarDetails, raw: unknown) {
  if (raw === null || raw === undefined || raw === '') return;
  switch (key) {
    case 'model': {
      const s = String(raw).trim();
      if (/^(19|20)\d{2}$/.test(s)) assignField(out, 'year', s); // "Model : 2009" is the year
      else if (s) out.model = s;
      return;
    }
    case 'year': {
      const y = Number.parseInt(String(raw).match(/(19|20)\d{2}/)?.[0] ?? '', 10);
      if (y >= 1980 && y <= new Date().getFullYear() + 1) out.year = y;
      return;
    }
    case 'kilometers':
    case 'price': {
      const n = parseIndianNumber(raw);
      if (n !== undefined && n > 0) out[key] = n;
      return;
    }
    case 'vin': {
      const vin = String(raw).toUpperCase().replace(/[^A-Z0-9]/g, '');
      const plate = plateInVin(vin);
      if (plate) out.registration ??= plate; // looked up first; the dealer may choose it as the VIN later
      else if (vin) out.vin = vin;
      return;
    }
    case 'features': {
      if (Array.isArray(raw)) out.features = raw.map(String).map((s) => s.trim()).filter(Boolean);
      return;
    }
    default: {
      const s = String(raw).trim();
      if (s) (out as Record<string, unknown>)[key] = s;
    }
  }
}

/** Cleans an untrusted object (e.g. AI output) into CarDetails. */
export function sanitizeDetails(value: unknown): CarDetails {
  const out: CarDetails = {};
  if (!value || typeof value !== 'object') return out;
  const obj = value as Record<string, unknown>;
  const keys: Array<keyof CarDetails> = ['make', 'model', 'variant', 'fuel', 'transmission', 'year', 'kilometers', 'price',
    'exteriorColor', 'interiorColor', 'vin', 'registration', 'owners', 'insurance', 'features', 'notes'];
  for (const key of keys) assignField(out, key, obj[key]);
  return out;
}

/** A pasted "*Colour:* White" leaves WhatsApp's bold marks in the value: they are not part of it. */
const unmarked = (value: string) => value.replace(/^[\s*_~]+|[\s*_~]+$/g, '');

/** Later sources win; empty values never overwrite. Features are combined. */
export function mergeDetails(...parts: Array<CarDetails | null | undefined>): CarDetails {
  const out: CarDetails = {};
  for (const part of parts) {
    if (!part) continue;
    for (const [key, raw] of Object.entries(part) as Array<[keyof CarDetails, unknown]>) {
      // Also cleans a car already held with the marks in it.
      const value = typeof raw === 'string' ? unmarked(raw) : raw;
      if (value === undefined || value === null || value === '') continue;
      if (key === 'features') {
        out.features = Array.from(new Set([...(out.features ?? []), ...(value as string[])]));
      } else {
        (out as Record<string, unknown>)[key] = value;
      }
    }
  }
  return out;
}

export type RequiredField = 'model' | 'year' | 'kilometers' | 'price' | 'exteriorColor' | 'interiorColor' | 'vin';

export const FIELD_PROMPTS: Record<RequiredField, string> = {
  model: 'model: <make model variant>, e.g. model: Maruti Suzuki Ciaz ZXI',
  year: 'year: <year>, e.g. year: 2020',
  kilometers: 'km: <full number>, e.g. km: 58000',
  price: 'price: <full number>, e.g. price: 650000',
  exteriorColor: 'color: <exterior colour>, e.g. color: White',
  interiorColor: 'interior: <interior colour>, e.g. interior: Black',
  vin: 'vin: <17-character VIN / chassis number>, or rc: <RC number> to fill it automatically',
};

/** Fields Dealersip needs that are still missing. `trimFound` = the model matched a Dealersip trim. */
export function missingFields(d: CarDetails, trimFound: boolean): RequiredField[] {
  const missing: RequiredField[] = [];
  if (!trimFound) missing.push('model');
  if (!d.year) missing.push('year');
  if (!d.kilometers) missing.push('kilometers');
  if (!d.price) missing.push('price');
  if (!d.exteriorColor) missing.push('exteriorColor');
  if (!d.interiorColor) missing.push('interiorColor');
  if (!d.vin || d.vin.length < 11 || d.vin.length > 20) missing.push('vin');
  return missing;
}

/** Short title for replies, e.g. "2014 Maruti Suzuki Ciaz ZXI". */
export function carTitle(d: CarDetails): string {
  // A model typed with its make ("Maruti Suzuki Baleno") must not show the make twice.
  const make = d.make && d.model?.toLowerCase().startsWith(d.make.toLowerCase()) ? undefined : d.make;
  return [d.year, make, d.model, d.variant].filter(Boolean).join(' ') || 'Car';
}
