// Real-world conflicts between cars: two cars in one batch, a new car while another is held,
// an RC number that belongs to a different car, and prices that cannot be right.

import { fixTyping, parseIndianNumber, type CarDetails } from './dealersip/parse';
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

/** Edits between two words: a wrong, missing or extra letter, or two swapped letters, count as one each. */
function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** The one word of `known` that `word` is a typing mistake of; null when none or several fit. */
export function closestWord(word: string, known: Iterable<string>): string | null {
  if (word.length < 4) return null;
  let best = word.length >= 7 ? 2 : 1;
  let found = new Set<string>();
  for (const k of known) {
    if (k[0] !== word[0]) continue;
    const d = editDistance(word, k);
    if (d < best) found = new Set();
    if (d <= best) { best = d; found.add(k); }
  }
  return found.size === 1 ? [...found][0] : null;
}

const joined = (words: string[]) => words.join('').toLowerCase().replace(/\+/g, 'plus').replace(/[^a-z0-9]/g, '');

/** "wagnor" -> "Wagon R", "alto800" -> "Alto 800". All words come from the Dealersip list itself. */
function respell(text: string, trims: TrimOption[]): string {
  const known = new Set<string>();
  const phrases = new Map<string, string>(); // written together -> as Dealersip writes it
  const names = new Set<string>();           // what a typing mistake may be turned into
  for (const { name } of trims) {
    const words = name.split(/\s+/);
    words.forEach((w) => known.add(joined([w])));
    for (let len = 3; len >= 1; len--) {
      for (let i = 0; i + len <= words.length; i++) phrases.set(joined(words.slice(i, i + len)), words.slice(i, i + len).join(' '));
    }
    const at = words.findIndex((w) => !MAKE_ALIASES[w.toLowerCase()]);
    words.slice(0, at < 0 ? words.length : at + 1).forEach((w) => names.add(joined([w])));
    const next = at >= 0 ? words[at + 1] : undefined;
    if (next && (next.length <= 2 || /^\d+$/.test(next))) names.add(joined(words.slice(at, at + 2))); // "Wagon R", "Alto 800"
    else if (next && /^[a-z]{4,}$/i.test(next)) names.add(joined([next])); // "Swift Dzire"
  }
  const said = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let changed = false;
  for (let i = 0; i < said.length;) {
    let used = 1;
    let as: string | undefined;
    for (let len = Math.min(3, said.length - i); len >= 1 && !as; len--) {
      const part = said.slice(i, i + len);
      const hit = phrases.get(joined(part));
      // Only the spacing is put right ("alto800"); words already apart stay as the dealer wrote them.
      if (hit) { used = len; as = hit.split(' ').length === part.length ? part.join(' ') : hit; }
    }
    const word = said[i].toLowerCase();
    if (!as && /^[a-z]+$/.test(word) && !known.has(word) && !DESCRIPTIVE.test(word) && !IGNORE.has(word)) {
      const near = closestWord(word, names);
      if (near) as = phrases.get(near) ?? near;
    }
    const before = said.slice(i, i + used).join(' ');
    if (as && as !== before) changed = true;
    out.push(as ?? before);
    i += used;
  }
  return changed ? out.join(' ') : text;
}

/** Make and model typed wrongly are written the Dealersip way, so the car is found and posted. */
export function spellLikeDealersip(d: CarDetails, trims: TrimOption[]): CarDetails {
  if (trims.length === 0 || (!d.make && !d.model)) return d;
  const make = d.make ? respell(d.make, trims) : undefined;
  // With the make known, only that make's models are considered ("Tata" never becomes a Hyundai).
  const brand = [...tokens(make ?? ''), ...tokens(d.model ?? '')].map((t) => MAKE_ALIASES[t]).find(Boolean);
  const own = brand ? trims.filter((o) => tokens(o.name).some((t) => MAKE_ALIASES[t] === brand)) : [];
  const model = d.model ? respell(d.model, own.length ? own : trims) : undefined;
  return { ...d, ...(make ? { make } : {}), ...(model ? { model } : {}) };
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

/**
 * The name the dealer wrote wins over a name guessed from a photo. A photo read as another model of the same
 * make ("Exter" for a Venue) keeps only its other details. A photo of another make still counts as a second
 * car, unless more photos show the make the dealer wrote.
 */
export function trustTypedName<T extends { source: string; details: CarDetails }>(parts: T[], typed: CarIdentity | null, trims: TrimOption[] = []): { parts: T[]; forNames: T[] } {
  if (!typed?.model) return { parts, forNames: parts };
  // "2015 Ritz VDI" has no make: the website list knows whose model it is.
  const make = typed.make ?? trims.map((o) => tokens(o.name)).filter((w) => w.includes(typed.model!)).flatMap((w) => w.map((t) => MAKE_ALIASES[t])).find(Boolean);
  if (!make) return { parts, forNames: parts };
  const makeIn = (p: T) => (p.source === 'photo' ? identify(p.details)?.make : undefined);
  const agree = parts.filter((p) => makeIn(p) === make).length;
  const disagree = parts.filter((p) => makeIn(p) && makeIn(p) !== make).length;
  const cleaned = parts.map((p) => {
    if (makeIn(p) !== make || !differentCars(identify(p.details), { ...typed, make }, trims)) return p;
    const { model: _model, variant: _variant, ...rest } = p.details;
    return { ...p, details: rest };
  });
  return { parts: cleaned, forNames: agree > disagree ? cleaned.filter((p) => !makeIn(p) || makeIn(p) === make) : cleaned };
}

/** A car's details without what names the car. */
export function withoutIdentity(d: CarDetails): CarDetails {
  const rest = { ...d };
  delete rest.make;
  delete rest.model;
  delete rest.variant;
  return rest;
}

/**
 * The car's name as the dealer wrote it: only words of make, model and variant that stand in the text,
 * so a variant guessed from a photo is never taken for the dealer's. Undefined when no model was written.
 */
export function nameAsTyped(d: CarDetails, texts: string[]): string | undefined {
  const said = new Set(texts.flatMap((t) => tokens(t)));
  const model = identify(d)?.model;
  if (!model || !said.has(model)) return undefined;
  const words = [d.make, d.model, d.variant].filter(Boolean).join(' ').split(/\s+/);
  const kept = words.filter((w, i) => tokens(w).every((t) => said.has(t) || !!MAKE_ALIASES[t])
    && words.findIndex((x) => x.toLowerCase() === w.toLowerCase()) === i);
  return kept.join(' ') || undefined;
}

/** A word of the typed name that none of the offered models has ("HTX", "GLC"): the list lacks this car. */
export function missingFromList(typed: string | undefined, options: TrimOption[]): boolean {
  // Only the same model counts: a Seltos HTX in the list does not make a Sonet HTX one.
  const own = identify({ model: typed });
  const offered = new Set(options.filter((o) => !own?.model || identify({ model: o.name })?.model === own.model).flatMap((o) => tokens(o.name)));
  return tokens(typed ?? '').some((t) => /^[a-z]/.test(t) && t.length >= 2 && !MAKE_ALIASES[t] && !IGNORE.has(t) && !DESCRIPTIVE.test(t) && !offered.has(t));
}

/**
 * Whether the picked Dealersip model says something else than the dealer wrote: another model ("GLC"
 * picked as "AMG GT S"), or another variant of the same make's list ("HTX" picked as "HTK(O)").
 */
export function saysAnotherCar(typed: string | undefined, trimName: string, trims: TrimOption[]): boolean {
  if (!typed) return false;
  const own = identify({ model: typed });
  const listed = identify({ model: trimName });
  if (differentCars(own, listed, trims)) return true;
  const named = new Set(tokens(trimName));
  const make = listed?.make ?? own?.make;
  const known = new Set(trims.map((o) => tokens(o.name)).filter((w) => !make || w.some((t) => MAKE_ALIASES[t] === make)).flat());
  return tokens(typed).some((t) => /^[a-z]/.test(t) && t.length >= 2 && !MAKE_ALIASES[t] && !IGNORE.has(t) && !DESCRIPTIVE.test(t) && known.has(t) && !named.has(t));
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
  // A petrol car is never offered a diesel version, when the list has others.
  const fuels = ['petrol', 'diesel', 'cng', 'electric'];
  const fuel = fuels.filter((f) => (d.fuel ?? '').toLowerCase().includes(f));
  const rightFuel = sameMake.filter((o) => {
    const named = fuels.filter((f) => tokens(o.name).includes(f));
    return fuel.length === 0 || named.length === 0 || named.some((f) => fuel.includes(f));
  });
  const scored = (rightFuel.length ? rightFuel : sameMake)
    .map((o) => ({ o, overlap: words.filter((w) => tokens(o.name).includes(w)).length }))
    .filter((s) => id.make || s.overlap > 0)
    .sort((a, b) => b.overlap - a.overlap);
  if (scored.length === 0) return [];
  // With trims of the named model there, the make's other models are left out (Seltos, not Sonet).
  const named = scored.filter((s) => s.overlap > 0);
  return (named.length ? named : scored).slice(0, limit).map((s) => s.o);
}

const PRICE_LINE = /\b(price|prise|prce|rate|offer|demand|asking|final|cost)\b/i;
const NOT_THE_PRICE = /showroom|on[\s-]?road|emi|down\s*payment|loan|new\s+car|insurance/i;

/**
 * Reads the way dealers really write, without AI: "*Mahindra*", "Scorpio S11 MH 2W 140",
 * "Modal.16/02/2022", "84000 kms", "Owner.. 1st", "Price.14 lakh offer". Used when the AI reader gave
 * nothing. Returns {} unless at least two facts about a car are found, so a greeting is never a car.
 * `correction`: a car is already held, so one new price or kilometres ("price 4.2 lakh") counts.
 */
export function parseDealerText(text: string, correction = false): CarDetails {
  const out: CarDetails = {};
  // Bold / italic marks, emoji and dotted separators are decoration.
  const lines = fixTyping(text).split(/\r?\n/)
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
    // An insurance or PUC date is not the car's year.
    const otherDate = /\b(insur\w*|valid\w*|puc|till|expir\w*)\b/i.test(line);
    if (!out.year && year && (/\b(mod[ae]l|year|mfg)\b/i.test(line)
      || (!otherDate && (/\breg\w*\b/i.test(line) || /\d{1,2}[/-]\d{1,2}[/-](19|20)\d{2}/.test(line) || i <= 2)))) {
      const y = Number(year[1]);
      if (y >= 1980 && y <= new Date().getFullYear() + 1) out.year = y;
    }
    const km = line.match(/(\d[\d,.]*\s*k?)\s*(?:kms?|kilomet\w*)\b/i);
    // "model 2013 km 78 000": the year stands before "km", the kilometres after it.
    const kmAfter = line.match(/\bkms?\s*[:.-]?\s*(\d{1,3}(?:[ ,]\d{2,3})+|\d{4,6})\b/i);
    const kmText = km && !(kmAfter && /^(19|20)\d{2}$/.test(km[1].trim())) ? km[1] : kmAfter?.[1].replace(/ /g, '');
    if (!out.kilometers && kmText) out.kilometers = parseIndianNumber(kmText);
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
  if (facts >= 2) return out;
  if (!correction) return {};
  return { ...(out.price ? { price: out.price } : {}), ...(out.kilometers ? { kilometers: out.kilometers } : {}) };
}
