// Real-world conflicts between cars: two cars in one batch, a new car while another is held,
// an RC number that belongs to a different car, and prices that cannot be right.

import { parseIndianNumber, type CarDetails } from './dealersip/parse';
import { tokens, type TrimOption } from './dealersip/trims';

const MAKE_ALIASES: Record<string, string> = {
  maruti: 'maruti', suzuki: 'maruti', tata: 'tata', mahindra: 'mahindra', hyundai: 'hyundai', kia: 'kia',
  toyota: 'toyota', honda: 'honda', mg: 'mg', skoda: 'skoda', volkswagen: 'volkswagen', vw: 'volkswagen',
  renault: 'renault', nissan: 'nissan', ford: 'ford', jeep: 'jeep', citroen: 'citroen', bmw: 'bmw', audi: 'audi',
  mercedes: 'mercedes', benz: 'mercedes', volvo: 'volvo', lexus: 'lexus', jaguar: 'jaguar', land: 'landrover',
  rover: 'landrover', porsche: 'porsche', mini: 'mini', fiat: 'fiat', chevrolet: 'chevrolet', datsun: 'datsun', byd: 'byd',
};
const IGNORE = new Set(['motors', 'motor', 'india', 'ltd', 'limited', 'pvt', 'private', 'cars', 'automobiles', 'kirloskar', 'and', 'the']);
const DESCRIPTIVE = /^((19|20)\d{2}|petrol|diesel|cng|electric|ev|hybrid|mt|at|amt|cvt|dct|manual|automatic|auto|model|new|used|top|line|edition)$/;

export interface CarIdentity {
  make?: string;  // normalized: "maruti", "tata"
  model?: string; // base model word: "baleno", "harrier", "xuv700"
  label: string;  // for messages: "Tata Harrier"
}

/** What car a set of details names, or null when it names none. */
export function identify(d: CarDetails | null | undefined): CarIdentity | null {
  if (!d) return null;
  const makeWords = tokens(d.make ?? '').filter((t) => !IGNORE.has(t));
  const make = makeWords.map((t) => MAKE_ALIASES[t]).find(Boolean)
    ?? tokens(d.model ?? '').map((t) => MAKE_ALIASES[t]).find(Boolean);
  const modelWords = tokens(d.model ?? '')
    .filter((t) => !MAKE_ALIASES[t] && !makeWords.includes(t) && !IGNORE.has(t) && !DESCRIPTIVE.test(t));
  // Base model only ("thar"): "Thar Roxx" corrected to "Thar LX" is still the same car.
  const model = modelWords[0] || undefined;
  if (!make && !model) return null;
  const pretty = (s: string) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
  const label = [d.make ? pretty(d.make.toLowerCase()) : make && pretty(make), modelWords[0] && pretty(modelWords[0])].filter(Boolean).join(' ');
  return { make, model, label: label || 'car' };
}

/** The model names Dealersip lists: the first word after the make ("alto", "swift", "xuv700"). */
function modelNames(trims: TrimOption[]): string[] {
  return [...new Set(trims.map((o) => tokens(o.name).find((t) => !MAKE_ALIASES[t] && !IGNORE.has(t) && !DESCRIPTIVE.test(t))))]
    .filter((t): t is string => !!t);
}

function isModelName(word: string, names: string[]): boolean {
  return names.some((n) => n === word || (word.length >= 3 && n.startsWith(word)) || (n.length >= 3 && word.startsWith(n)));
}

/** "800" and "Alto" are one car ("Alto 800"): one of the words is no model by itself and a trim carries both. */
function partsOfOneName(a: string, b: string, trims: TrimOption[]): boolean {
  const names = modelNames(trims);
  const partOnly = (w: string) => /^\d+$/.test(w) || !isModelName(w, names);
  return (partOnly(a) || partOnly(b)) && trims.some((o) => {
    const words = tokens(o.name);
    return words.includes(a) && words.includes(b);
  });
}

/** A badge read off a photo ("VXI") is not a model name: it is the variant. */
export function badgeAsVariant<T extends { source: string; details: CarDetails }>(parts: T[], trims: TrimOption[]): T[] {
  const names = modelNames(trims);
  if (names.length === 0) return parts;
  return parts.map((p) => {
    if (p.source !== 'photo' || !p.details.model) return p;
    const model = identify(p.details)?.model;
    if (model && isModelName(model, names)) return p;
    const { model: badge, ...rest } = p.details;
    return { ...p, details: { ...rest, variant: rest.variant ?? badge } };
  });
}

/** True when the two clearly name different cars (different make, or same make and different model). */
export function differentCars(a: CarIdentity | null, b: CarIdentity | null, trims: TrimOption[] = []): boolean {
  if (!a || !b) return false;
  if (a.make && b.make && a.make !== b.make) return true;
  if (a.model && b.model && !(a.model.startsWith(b.model) || b.model.startsWith(a.model))) {
    // Same make (or one unknown): different model words mean a different car.
    return !!(a.make || b.make) && !partsOfOneName(a.model, b.model, trims);
  }
  return false;
}

/**
 * Distinct cars named in one batch, or [] when it is one car. Photos only count when the AI read
 * both make and model from them (a badge alone is too weak to block a listing).
 */
export function carsInBatch(parts: Array<{ source: 'photo' | 'card' | 'text'; details: CarDetails }>, trims: TrimOption[] = []): CarIdentity[] {
  const found: CarIdentity[] = [];
  for (const p of parts) {
    if (p.source === 'photo' && !(p.details.make && p.details.model)) continue;
    const id = identify(p.details);
    if (!id) continue;
    if (!found.some((f) => !differentCars(f, id, trims))) found.push(id);
  }
  return found.length > 1 ? found : [];
}

export const PRICE_MIN = 50_000;
export const PRICE_MAX = 50_000_000; // Rs 5 crore

export function priceLooksWrong(price: number | undefined): boolean {
  return typeof price === 'number' && (price < PRICE_MIN || price > PRICE_MAX);
}

/** Dealersip trims for the model the dealer named, to show as choices when it matched none. */
export function modelChoices(options: TrimOption[], d: CarDetails, limit = 8): string[] {
  return modelChoiceOptions(options, d, limit).map((o) => o.name);
}

/** Same, with the Dealersip trim ids (for a pick list). */
export function modelChoiceOptions(options: TrimOption[], d: CarDetails, limit = 8): TrimOption[] {
  const id = identify(d);
  if (!id) return []; // nothing known about the car: the start of the A-Z list (Audi A3...) helps nobody
  const words = tokens(d.model ?? '').filter((t) => !MAKE_ALIASES[t] && !IGNORE.has(t) && !DESCRIPTIVE.test(t));
  const sameMake = options.filter((o) => !id?.make || tokens(o.name).some((w) => MAKE_ALIASES[w] === id.make));
  // Closest first: most typed model words in the trim name. A model not in Dealersip still gets
  // the same make's trims, so the dealer can pick the nearest one and the car still posts.
  const scored = sameMake
    .map((o) => ({ o, overlap: words.filter((w) => tokens(o.name).includes(w)).length }))
    .filter((s) => id.make || s.overlap > 0)
    .sort((a, b) => b.overlap - a.overlap);
  if (scored.length === 0) return [];
  return scored.slice(0, limit).map((s) => s.o);
}

const PRICE_LINE = /\b(price|rate|offer|demand|asking|final|cost)\b/i;
const NOT_THE_PRICE = /showroom|on[\s-]?road|emi|down\s*payment|loan|new\s+car|insurance/i;

/**
 * Reads the way dealers really write, without AI: "*Mahindra*", "Scorpio S11 MH 2W 140",
 * "Modal.16/02/2022", "84000 kms", "Owner.. 1st", "Price.14 lakh offer". Used when the AI reader gave
 * nothing. Returns {} unless at least two facts about a car are found, so a greeting is never a car.
 */
export function parseDealerText(text: string): CarDetails {
  const out: CarDetails = {};
  // Bold / italic marks, emoji and dotted separators are decoration.
  const lines = String(text ?? '').split(/\r?\n/)
    .map((l) => l.replace(/[*_~]/g, ' ').replace(/[^\p{L}\p{N}\s.,/+()&:-]/gu, ' ').replace(/\.{2,}/g, ' ').replace(/([a-z])\.(?=\d)/gi, '$1 ').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  lines.forEach((line, i) => {
    const words = line.split(' ');
    const makeOf = (w: string | undefined) => MAKE_ALIASES[(w ?? '').toLowerCase()];
    const at = words.findIndex((w) => makeOf(w));
    if (at >= 0 && !out.make && words.length <= 12) {
      let end = at + 1;
      while (end < words.length && makeOf(words[end]) === makeOf(words[at])) end++;
      out.make = words.slice(at, end).join(' ');
      // The model follows the make, or stands on the next line when the make has its own line.
      const next = lines[i + 1] ?? '';
      const rest = words.slice(end).join(' ') || (next.split(' ').length <= 8 ? next : '');
      if (/[a-z]/i.test(rest) && !/\b(kms?|owner|price|insurance|transmission)\b/i.test(rest)) out.model = rest;
    }
    const year = line.match(/\b((?:19|20)\d{2})\b/);
    if (!out.year && year && (/\b(mod[ae]l|year|mfg|reg\w*)\b/i.test(line) || /\d{1,2}[/-]\d{1,2}[/-](19|20)\d{2}/.test(line) || i <= 2)) {
      const y = Number(year[1]);
      if (y >= 1980 && y <= new Date().getFullYear() + 1) out.year = y;
    }
    const km = line.match(/(\d[\d,.]*\s*k?)\s*(?:kms?|kilomet\w*)\b/i);
    if (!out.kilometers && km) out.kilometers = parseIndianNumber(km[1]);
    const amount = line.match(/\d[\d,.]*\s*(?:lakhs?|lacs?|crores?|cr)\b/i)?.[0]
      ?? (PRICE_LINE.test(line) ? line.match(/\d[\d,.]{4,}/)?.[0] : undefined);
    if (!out.price && amount && !NOT_THE_PRICE.test(line)) out.price = parseIndianNumber(amount);
    out.fuel ??= line.match(/\b(petrol|diesel|cng|electric|hybrid)\b/i)?.[1];
    out.transmission ??= line.match(/\b(manual|automatic)\b/i)?.[1];
    if (/\bowner/i.test(line)) out.owners ??= line.match(/\b(1st|2nd|3rd|[4-9]th|first|second|third)\b/i)?.[1];
    if (/\bcolou?r\b/i.test(line)) out.exteriorColor ??= line.match(/\b(white|black|silver|grey|gray|red|blue|brown|beige|green|orange|yellow|gold)\b/i)?.[1];
  });
  for (const key of Object.keys(out) as Array<keyof CarDetails>) if (out[key] === undefined) delete out[key];
  const facts = [out.make, out.year, out.kilometers, out.price].filter(Boolean).length;
  return facts >= 2 ? out : {};
}
