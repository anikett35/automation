// Real-world conflicts between cars: two cars in one batch, a new car while another is held,
// an RC number that belongs to a different car, and prices that cannot be right.

import type { CarDetails } from './dealersip/parse';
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

/** True when the two clearly name different cars (different make, or same make and different model). */
export function differentCars(a: CarIdentity | null, b: CarIdentity | null): boolean {
  if (!a || !b) return false;
  if (a.make && b.make && a.make !== b.make) return true;
  if (a.model && b.model && !(a.model.startsWith(b.model) || b.model.startsWith(a.model))) {
    // Same make (or one unknown): different model words mean a different car.
    return !!(a.make || b.make);
  }
  return false;
}

/**
 * Distinct cars named in one batch, or [] when it is one car. Photos only count when the AI read
 * both make and model from them (a badge alone is too weak to block a listing).
 */
export function carsInBatch(parts: Array<{ source: 'photo' | 'card' | 'text'; details: CarDetails }>): CarIdentity[] {
  const found: CarIdentity[] = [];
  for (const p of parts) {
    if (p.source === 'photo' && !(p.details.make && p.details.model)) continue;
    const id = identify(p.details);
    if (!id) continue;
    if (!found.some((f) => !differentCars(f, id))) found.push(id);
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
  const words = tokens(d.model ?? '').filter((t) => !MAKE_ALIASES[t] && !IGNORE.has(t) && !DESCRIPTIVE.test(t));
  const sameMake = options.filter((o) => !id?.make || tokens(o.name).some((w) => MAKE_ALIASES[w] === id.make));
  // Closest first: most typed model words in the trim name. A model not in Dealersip still gets
  // the same make's trims, so the dealer can pick the nearest one and the car still posts.
  const scored = sameMake
    .map((o) => ({ o, overlap: words.filter((w) => tokens(o.name).includes(w)).length }))
    .sort((a, b) => b.overlap - a.overlap);
  if (scored.length === 0) return [];
  return scored.slice(0, limit).map((s) => s.o);
}
