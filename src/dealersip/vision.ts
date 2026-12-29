// Reads a dealer's car messages with an AI vision model: the details card (an image with the
// car's specs written on it), any free text, and which images are photos of the car.
//
// Uses an OpenAI-compatible chat API (same providers as Wapkit):
//   VISION_PROVIDER = openai | nvidia | openrouter | groq | gemini
//   (default: openai when OPENAI_API_KEY is set, else AI_PROVIDER)
//   key: OPENAI_API_KEY for openai, else AI_API_KEY (or GEMINI_API_KEY for gemini, GROQ_API_KEY for groq)
//   VISION_MODEL overrides the per-provider default below.
//   A key setting may hold several keys ("key1,key2"): when one is refused or out of quota, the next is used.
//   Backup: a call the main provider fails goes to Gemini (GEMINI_API_KEY), then to Groq
//   (GROQ_API_KEY). BACKUP_VISION_MODEL overrides the first backup's model. When Gemini is the main
//   one, NVIDIA takes its place.
// Each image is read in its own call: several vision models accept only one image per request.

import OpenAI from 'openai';
import { log } from '../log';
import { fixTyping, mergeDetails, sanitizeDetails, type CarDetails } from './parse';
import { normalizeRc } from './rc';

export interface VisionImage {
  /** Position in the batch. */
  index: number;
  bytes: Uint8Array;
  mimeType: string;
}

export interface VisionResult {
  details: CarDetails;
  /** Indexes of images that are photos of the car (to upload). */
  carPhotoIndexes: number[];
  /** Indexes of images that are text/details cards (not uploaded). */
  detailCardIndexes: number[];
  /** Number plates read from car photos (normalized, one per photo that showed one). */
  plates?: string[];
  /** The AI service answered none of the calls (key refused, service down): nothing was read. */
  failed?: boolean;
  /** What each source said on its own, to spot two different cars in one batch. */
  parts?: Array<{ source: 'photo' | 'card' | 'text'; index?: number; details: CarDetails }>;
}

const BASE_URLS: Record<string, string | undefined> = {
  openai: undefined,
  nvidia: 'https://integrate.api.nvidia.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  groq: 'https://api.groq.com/openai/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/',
};

const DEFAULT_MODELS: Record<string, string> = {
  openai: 'gpt-4o',
  nvidia: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
  openrouter: 'openai/gpt-4o',
  groq: 'qwen/qwen3.8-27b',
  gemini: 'gemini-3.5-flash-lite',
};

export interface VisionProvider {
  provider: string;
  model: string;
  client: Pick<OpenAI, 'chat'>;
}

export function visionProvider(env: Record<string, string | undefined> = process.env): VisionProvider {
  const provider = ((env.VISION_PROVIDER || env.DEALERSIP_VISION_PROVIDER) || (env.OPENAI_API_KEY ? 'openai' : env.AI_PROVIDER) || 'openai').toLowerCase();
  if (!(provider in BASE_URLS)) throw new Error(`VISION_PROVIDER "${provider}" is not supported. Use openai, nvidia, openrouter, groq or gemini.`);
  const apiKey = provider === 'openai' ? env.OPENAI_API_KEY || env.AI_API_KEY
    : provider === 'gemini' ? env.GEMINI_API_KEY || env.AI_API_KEY
    : provider === 'groq' ? env.GROQ_API_KEY || env.AI_API_KEY
    : env.AI_API_KEY;
  if (!apiKey) throw new Error(`No API key for the ${provider} vision provider (car-listing automation reads details cards with it).`);
  // VISION_MODEL wins. AI_MODEL is usually a text-only model, so it is not reused here.
  const model = (env.VISION_MODEL || env.DEALERSIP_VISION_MODEL) || DEFAULT_MODELS[provider];
  return { provider, model, client: client(provider, apiKey) };
}

/** "key1,key2": a call that one key cannot make (refused, out of quota) is made with the next one. */
export function rotateKeys(clients: Array<Pick<OpenAI, 'chat'>>): Pick<OpenAI, 'chat'> {
  const create = async (body: never, options: never) => {
    let refused: unknown;
    for (const one of clients) {
      try {
        return await one.chat.completions.create(body, options);
      } catch (error) {
        // Google answers 400 to a wrong key, others 401 or 403; 429 is a used-up quota.
        if (![400, 401, 403, 429].includes((error as { status?: number }).status ?? 0)) throw error;
        refused = error;
      }
    }
    throw refused;
  };
  return { chat: { completions: { create } } } as unknown as Pick<OpenAI, 'chat'>;
}

function client(provider: string, apiKeys: string): Pick<OpenAI, 'chat'> {
  const keys = apiKeys.split(',').map((k) => k.trim()).filter(Boolean);
  const clients = (keys.length ? keys : [apiKeys])
    .map((apiKey) => new OpenAI({ apiKey, baseURL: BASE_URLS[provider], maxRetries: 1, timeout: 60_000 }));
  return clients.length === 1 ? clients[0] : rotateKeys(clients);
}

/** Several backup services as one: each is asked with its own model until one answers. */
export function chain(services: VisionProvider[]): VisionProvider {
  if (services.length === 1) return services[0];
  const create = async (body: Record<string, unknown>, options: never) => {
    let failure: unknown;
    for (const s of services) {
      // The "do not think" switch is NVIDIA's own; the others refuse a request that carries it.
      const { chat_template_kwargs: kwargs, ...rest } = body;
      const request = { ...rest, model: s.model, ...(s.provider === 'nvidia' ? { chat_template_kwargs: kwargs ?? { enable_thinking: false } } : {}) };
      try {
        return await s.client.chat.completions.create(request as never, options);
      } catch (error) {
        failure = error;
        log.warn('ai_backup_failed', { provider: s.provider, error: error instanceof Error ? error.message : String(error) });
      }
    }
    throw failure;
  };
  return { ...services[0], client: { chat: { completions: { create } } } as unknown as Pick<OpenAI, 'chat'> };
}

/** The services used when the main one fails a call. Null when no second key is set. */
export function backupProvider(primary: Pick<VisionProvider, 'provider'>, env: Record<string, string | undefined> = process.env): VisionProvider | null {
  const build = (provider: string, apiKey: string | undefined, model?: string): VisionProvider | null => (apiKey
    ? { provider, model: model || DEFAULT_MODELS[provider], client: client(provider, apiKey) }
    : null);
  const first = primary.provider !== 'gemini'
    ? build('gemini', env.GEMINI_API_KEY, env.BACKUP_VISION_MODEL)
    : env.AI_PROVIDER?.toLowerCase() === 'nvidia' ? build('nvidia', env.AI_API_KEY, env.BACKUP_VISION_MODEL) : null;
  const last = primary.provider !== 'groq' ? build('groq', env.GROQ_API_KEY) : null;
  const services = [first, last].filter((s): s is VisionProvider => !!s);
  return services.length ? chain(services) : null;
}

const DETAILS_SCHEMA = `"details": {
    "make": string|null,          // brand, e.g. "Maruti Suzuki", "Kia", "Ford"
    "model": string|null,         // model name only, e.g. "Ciaz", "Alto 800"; a badge like "VXI" or "ZXI" is the variant
    "variant": string|null,       // trim, e.g. "ZXI", "HTX+", "Titanium +"
    "fuel": string|null,          // Petrol | Diesel | CNG | Electric | Hybrid
    "transmission": string|null,  // Manual | Automatic
    "year": number|null,          // model year, e.g. "2021 MODEL" -> 2021
    "kilometers": number|null,    // odometer as a whole number; "58K", "58K KMS", "58K WSR" -> 58000; "22.000" -> 22000 (dot = thousands separator)
    "price": number|null,         // whole rupees; "5.5 lakh" -> 550000, "20.75.000" -> 2075000
    "exteriorColor": string|null, // body colour in one or two words, e.g. "Black", "Grey", "Champagne"
    "interiorColor": string|null,
    "vin": string|null,           // VIN / chassis number, only if written
    "registration": string|null,  // only if written as text; never read a number plate
    "owners": string|null,        // e.g. "1st owner"
    "insurance": string|null,     // e.g. "Comprehensive"
    "features": string[]          // e.g. ["Sunroof", "6 airbags", "Alloy wheels"]
  }`;

const IMAGE_PROMPT = `You look at one image sent by an Indian used-car dealer on WhatsApp.
It is either a "details_card" (an image with the car's specs written as text), a "car_photo" (a photo of the car, outside or inside), or "other".
Return ONLY a JSON object, no prose:
{
  "kind": "details_card" | "car_photo" | "other",
  "plate": string|null,  // the number plate of THIS car, e.g. "MH12AB1234"
  ${DETAILS_SCHEMA}
}
For a details_card: copy every value written on it. For a car_photo: fill only exteriorColor, interiorColor when the seats inside are clearly visible, and make if the badge is clearly readable; leave the rest null.
plate: only when this car's own number plate is fully and clearly readable (Indian format, e.g. MH 12 AB 1234 or 22 BH 1234 AA). Never guess a character; null if any part is unclear, covered or if it is another car in the background.
Use null for anything not shown. Never invent price, VIN or kilometers.`;

const TEXT_PROMPT = `You read a WhatsApp message from an Indian used-car dealer describing one car.
Return ONLY a JSON object, no prose:
{
  ${DETAILS_SCHEMA}
}
Use null for anything not written. Never invent price, VIN or kilometers.`;

function parseJsonObject(raw: string): Record<string, unknown> {
  // Some models write their thinking first; only what follows is the answer.
  const cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return {};
  try {
    return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return {};
  }
}

async function ask(p: VisionProvider, system: string, content: unknown, opts: { timeoutMs?: number; maxRetries?: number } = {}): Promise<Record<string, unknown>> {
  const res = await p.client.chat.completions.create({
    model: p.model,
    temperature: 0,
    max_tokens: 1500,
    // NVIDIA's Nemotron models reason before answering by default and can spend the whole
    // token budget on it, returning no JSON. Same switch Wapkit uses for its agent.
    ...(p.provider === 'nvidia' ? { chat_template_kwargs: { enable_thinking: false } } : {}),
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: content as never },
    ],
  // Only options that are set: the OpenAI library rejects "timeout: undefined".
  }, {
    ...(opts.timeoutMs !== undefined ? { timeout: opts.timeoutMs } : {}),
    ...(opts.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}),
  });
  return parseJsonObject(res.choices[0]?.message?.content ?? '');
}

export interface ImageReading {
  kind: 'details_card' | 'car_photo' | 'other';
  details: CarDetails;
  /** Number plate read from a car photo, normalized ("MH12AB1234"). */
  plate?: string;
}

export function parseImageReading(obj: Record<string, unknown>): ImageReading {
  const kind = obj.kind === 'details_card' || obj.kind === 'other' ? obj.kind : 'car_photo';
  const plate = kind === 'car_photo' ? normalizeRc(typeof obj.plate === 'string' ? obj.plate : null) : null;
  return { kind, details: sanitizeDetails(obj.details), ...(plate ? { plate } : {}) };
}

/**
 * Reads free text and images. Details from cards override details guessed from photos; text
 * details override both. Images the model cannot classify are treated as car photos.
 */
export async function readCarMessages(
  input: { texts: string[]; images: VisionImage[]; model?: string; asked?: string[] },
  provider?: VisionProvider,
  // A caller that gives its own provider gets no backup unless it gives one too.
  backup?: VisionProvider | null,
): Promise<VisionResult> {
  const main = provider ?? visionProvider();
  const p = input.model ? { ...main, model: input.model } : main;
  const second = backup !== undefined ? backup : provider ? null : backupProvider(main);
  // Once the backup has answered for a failed call, the calls after it go straight to the backup.
  // A backup that fails too (wrong key, out of quota) never takes over: the main service is still asked.
  let mainDown = false;
  const askEither = async (system: string, content: unknown, opts: { timeoutMs?: number; maxRetries?: number } = {}) => {
    if (!second) return ask(p, system, content, opts);
    if (mainDown) return ask(second, system, content, opts);
    try {
      return await ask(p, system, content, opts);
    } catch (error) {
      log.warn('ai_backup_used', { provider: p.provider, backup: second.provider, error: error instanceof Error ? error.message : String(error) });
      const answer = await ask(second, system, content, opts);
      mainDown = true;
      return answer;
    }
  };
  const readings: Array<{ index: number; reading: ImageReading }> = [];
  let answered = 0;
  let lastError: unknown;
  // Images are read 6 at a time (one call each, NVIDIA takes 15-40 s per call).
  const readOne = async (image: VisionImage): Promise<{ index: number; reading: ImageReading }> => {
    const b64 = Buffer.from(image.bytes).toString('base64');
    try {
      // 40 s, no retry: a slow photo is still uploaded, it just adds no details.
      const obj = await askEither(IMAGE_PROMPT, [
        { type: 'text', text: 'Classify and read this image.' },
        { type: 'image_url', image_url: { url: `data:${image.mimeType || 'image/jpeg'};base64,${b64}` } },
      ], { timeoutMs: 40_000, maxRetries: 0 });
      answered++;
      return { index: image.index, reading: parseImageReading(obj) };
    } catch (error) {
      lastError = error;
      // An unreadable image is still uploaded as a photo; it just adds no details.
      return { index: image.index, reading: { kind: 'car_photo', details: {} } };
    }
  };
  const text = input.texts.map((t) => fixTyping(t.trim())).filter(Boolean).join('\n---\n');
  // Runs while the photos are read. A failure must not crash the process: the typed "key: value"
  // details still work without it.
  const textReading: Promise<CarDetails> = text
    ? askEither(TEXT_PROMPT, input.asked?.length ? `The dealer was just asked for: ${input.asked.join(', ')}.\nTheir reply:\n${text}` : text).then((r) => { answered++; return sanitizeDetails(r.details); }).catch((error) => { lastError = error; return {}; })
    : Promise.resolve({});
  for (let i = 0; i < input.images.length; i += 6) {
    readings.push(...(await Promise.all(input.images.slice(i, i + 6).map(readOne))));
  }

  const textDetails = await textReading;
  const failed = answered === 0 && lastError !== undefined;
  if (lastError !== undefined) log[failed ? 'error' : 'warn']('ai_reader_failed', { provider: p.provider, model: p.model, answered, images: input.images.length, error: lastError });

  const photos = readings.filter((r) => r.reading.kind === 'car_photo');
  const cards = readings.filter((r) => r.reading.kind === 'details_card');
  return {
    details: mergeDetails(...photos.map((r) => r.reading.details), ...cards.map((r) => r.reading.details), textDetails),
    carPhotoIndexes: photos.map((r) => r.index),
    detailCardIndexes: cards.map((r) => r.index),
    ...(failed ? { failed: true } : {}),
    plates: photos.map((r) => r.reading.plate).filter((p): p is string => !!p),
    parts: [
      ...photos.map((r) => ({ source: 'photo' as const, index: r.index, details: r.reading.details })),
      ...cards.map((r) => ({ source: 'card' as const, index: r.index, details: r.reading.details })),
      { source: 'text' as const, details: textDetails },
    ],
  };
}
