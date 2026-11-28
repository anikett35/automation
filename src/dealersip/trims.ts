// Dealersip "Model & Trim/Variant" list: parse it from the purchase form and match a car to it.

import type { CarDetails } from './parse';

export interface TrimOption {
  id: number;
  name: string; // e.g. "Maruti Suzuki Ciaz ZXI BSIV"
}

/** Reads the <select name="intTrimID"> options out of the purchase form HTML. */
export function parseTrimOptions(html: string): TrimOption[] {
  const start = html.search(/<select[^>]*name="intTrimID"/i);
  if (start < 0) return [];
  const end = html.indexOf('</select>', start);
  const block = html.slice(start, end < 0 ? undefined : end);
  const out: TrimOption[] = [];
  for (const m of block.matchAll(/<option\s+value="(\d+)"[^>]*>([^<]+)<\/option>/gi)) {
    const id = Number.parseInt(m[1], 10);
    const name = decodeEntities(m[2]).replace(/\s+/g, ' ').trim();
    if (id > 0 && name) out.push({ id, name });
  }
  return out;
}

function decodeEntities(s: string): string {
  return s.replace(/&amp;/g, '&').replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

const STOP = new Set(['the', 'car', 'model', 'variant', 'engine', 'version', 'bs', 'bsiv', 'bsvi', 'bs4', 'bs6']);
const FUEL_WORDS = new Set(['petrol', 'diesel', 'cng', 'electric', 'ev', 'hybrid']);
const GEAR_WORDS = new Set(['mt', 'at', 'amt', 'manual', 'automatic', 'auto']);

/** Words dealers add to a model name that are not part of the trim's identity: "2016", "Petrol", "MT". */
function descriptive(t: string): boolean {
  return /^(19|20)\d{2}$/.test(t) || FUEL_WORDS.has(t) || GEAR_WORDS.has(t);
}

export function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/\+/g, ' plus ')
    .replace(/[^a-z0-9.\s]/g, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^\.+|\.+$/g, ''))
    .filter((t) => t && !STOP.has(t));
}

export interface TrimMatch {
  trim: TrimOption;
  score: number;
}

/**
 * Best Dealersip trim for a car, or null when nothing fits well enough.
 * Make and model words must all appear in the trim name; variant and fuel words add score.
 * A wrong model on a public listing is worse than asking, so ties and weak matches return null.
 */
export function matchTrim(options: TrimOption[], car: Pick<CarDetails, 'make' | 'model' | 'variant' | 'fuel'>): TrimMatch | null {
  // "2016 Maruti Suzuki Baleno Delta Petrol" -> model words "maruti suzuki baleno delta"; the fuel
  // still steers to the right variant (e.g. DELTA vs DELTA (CNG)).
  const modelAll = tokens(car.model ?? '');
  const modelWords = modelAll.filter((t) => !descriptive(t));
  const required = [...tokens(car.make ?? ''), ...modelWords];
  if (modelWords.length === 0) return null;
  const extra = tokens(`${car.variant ?? ''}`).filter((t) => !required.includes(t) && !descriptive(t));
  const fuel = (car.fuel ? tokens(car.fuel) : modelAll).find((t) => FUEL_WORDS.has(t));

  let best: TrimMatch | null = null;
  let tie = false;
  for (const option of options) {
    const words = new Set(tokens(option.name));
    // Make words may be missing from the dealer's text (e.g. "Ciaz ZXI" without "Maruti Suzuki"),
    // so require the model words strictly and count make words as score.
    if (!modelWords.every((t) => words.has(t))) continue;
    const makeWords = tokens(car.make ?? '').filter((t) => !modelWords.includes(t));
    if (makeWords.length > 0 && !makeWords.some((t) => words.has(t))) continue;

    let score = 10 + makeWords.filter((t) => words.has(t)).length;
    score += 3 * extra.filter((t) => words.has(t)).length;
    const optionFuel = [...words].find((t) => FUEL_WORDS.has(t));
    if (fuel && optionFuel === fuel) score += 2;
    if (fuel && optionFuel && optionFuel !== fuel) score -= 5;
    // Fewer unexplained words in the trim name = closer match.
    score -= 0.1 * [...words].filter((t) => !required.includes(t) && !extra.includes(t)).length;

    if (!best || score > best.score) {
      best = { trim: option, score };
      tie = false;
    } else if (score === best.score) {
      tie = true;
    }
  }
  if (!best || tie) return null;
  // Variant words were given but none matched: the base model alone is a guess.
  if (extra.length > 0 && !extra.some((t) => tokens(best!.trim.name).includes(t))) return null;
  return best;
}
