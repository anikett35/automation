import { badgeAsVariant, carsInBatch, missingFromList, nameAsTyped, parseDealerText, saysAnotherCar, spellLikeDealersip } from '../src/conflicts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { isCarSender, loadConfig, samePhone, type Config } from '../src/config';
import { FileStore, MemoryStore, keys } from '../src/store';
import { parseMessageReceived, verifySignature, WapkitClient, type MessageReceivedEvent } from '../src/wapkit';
import { mergeDetails, missingFields, parseIndianNumber, parseKeyValueText } from '../src/dealersip/parse';
import { matchTrim, parseTrimOptions, type TrimOption } from '../src/dealersip/trims';
import { choosePlate, findRcInText, makeFromTrim, normalizeRc, parseRcResponse, plateAsVin, plateInVin, rcDetails } from '../src/dealersip/rc';
import { backupProvider, chain, parseImageReading, readCarMessages, rotateKeys, type VisionProvider } from '../src/dealersip/vision';
import { buildPurchaseFields, DealersipError, DealersipSessionExpiredError, extractToken, listingUrl, keepAlive, normalizeSessionCookie } from '../src/dealersip/client';
import { asksToBuy, CarAutomation, isCancelWord, isDoneWord, isGreetingWord, isNoNumberWord, type Deps, type Sender } from '../src/automation';
import { interpretAnswer, numberedOptions, parseClient, questionFor, tappedChoice } from '../src/conversation';
import { createServer, stayAwake } from '../src/server';
import { RemoteLogin } from '../src/remote-login';

const BOT = '1275683485624949';
const DEALER = '919800000001';
const SECRET = 'whsec_test';

function cfg(overrides: Partial<Config> = {}): Config {
  const base = loadConfig({
    WAPKIT_BOT_PHONE_IDS: BOT, ALLOWED_SENDERS: DEALER, WAPKIT_WEBHOOK_SECRET: SECRET,
    WAPKIT_API_KEY: 'key', ADMIN_TOKEN: 'admintoken', BATCH_IDLE_SECONDS: '180', DEALERSIP_SITE_URL: 'https://capitalcars.in',
    CONFIRM_BEFORE_POST: '0', // the conversation tests switch it on
    ASK_CLIENT_NUMBER: '0', // the client-number tests switch it on
  });
  return { ...base, keepAliveRetryMs: 0, ...overrides };
}

const TRIMS: TrimOption[] = [
  { id: 854, name: 'Maruti Suzuki Ciaz ZXI BSIV' },
  { id: 362, name: 'Maruti Suzuki Ciaz ZETA' },
  { id: 363, name: 'Maruti Suzuki Ciaz ZETA (DIESEL)' },
  { id: 109, name: 'Ford Figo TITANIUM' },
  { id: 148, name: 'Ford Figo TITANIUM DIESEL' },
  { id: 745, name: 'Mahindra Thar LX OPT (DIESEL)' },
];
const FORM_HTML = `<form><input name="__RequestVerificationToken" type="hidden" value="tok123" />
<select name="intTrimID"><option value="">Select</option>${TRIMS.map((t) => `<option value="${t.id}" >${t.name}</option>`).join('')}</select></form>`;

function event(id: string, type: string, content: string, from = DEALER, bot = BOT): MessageReceivedEvent {
  return {
    event: 'message.received',
    timestamp: '2026-11-23T08:00:00Z',
    data: {
      message: { id, leadId: 'lead1', direction: 'INBOUND', channel: 'whatsapp', content, type, createdAt: null },
      lead: { id: 'lead1', phoneNumber: from, botPhoneId: bot, name: null },
    },
  };
}

// ── config / wapkit ─────────────────────────────────────────────────────────────────────

describe('config', () => {
  it('matches numbers with or without country code', () => {
    expect(samePhone('+91 98000 00001', '9800000001')).toBe(true);
    expect(samePhone('919800000001', '919800000002')).toBe(false);
  });
  it('only allowed senders on watched numbers', () => {
    const c = cfg();
    expect(isCarSender(c, BOT, '+91 98000 00001')).toBe(true);
    expect(isCarSender(c, BOT, '919999999999')).toBe(false);
    expect(isCarSender(c, 'other', DEALER)).toBe(false);
    expect(isCarSender(cfg({ allowedSenders: [] }), BOT, DEALER)).toBe(false);
  });
});

describe('wapkit webhook', () => {
  const body = JSON.stringify(event('m1', 'text', 'hi'));
  const sig = crypto.createHmac('sha256', SECRET).update(body).digest('hex');
  it('accepts only the right signature', () => {
    expect(verifySignature(SECRET, body, sig)).toBe(true);
    expect(verifySignature(SECRET, body + ' ', sig)).toBe(false);
    expect(verifySignature(SECRET, body, 'abc')).toBe(false);
    expect(verifySignature('', body, sig)).toBe(false);
    expect(verifySignature(SECRET, body, undefined)).toBe(false);
  });
  it('parses message.received and ignores other events', () => {
    expect(parseMessageReceived(body)?.data.message.id).toBe('m1');
    expect(parseMessageReceived(JSON.stringify({ event: 'lead.created', data: {} }))).toBeNull();
    expect(parseMessageReceived('not json')).toBeNull();
  });
  it('client calls the media and send endpoints with the API key', async () => {
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/media/')) return new Response(new Uint8Array([7]), { headers: { 'content-type': 'image/png' } });
      return new Response(JSON.stringify({ ok: true, init: init?.body }), { status: 200 });
    });
    const c = new WapkitClient('https://wapkit.test', 'k1', fetcher as unknown as typeof fetch);
    expect(await c.getMedia('abc')).toEqual({ bytes: new Uint8Array([7]), mimeType: 'image/png' });
    await c.sendText('lead1', BOT, 'hello');
    expect(fetcher.mock.calls[0][0]).toBe('https://wapkit.test/api/v1/media/abc');
    expect((fetcher.mock.calls[0][1] as RequestInit).headers).toMatchObject({ Authorization: 'Bearer k1' });
    expect(JSON.parse(String((fetcher.mock.calls[1][1] as RequestInit).body))).toEqual({ leadId: 'lead1', botPhoneId: BOT, type: 'text', text: 'hello' });
  });
});

// ── parsing / trims / vision / dealersip form ──────────────────────────────────────────

describe('parse', () => {
  it('reads Indian number shorthand', () => {
    expect(parseIndianNumber('58K')).toBe(58000);
    expect(parseIndianNumber('5.5 lakh')).toBe(550000);
    expect(parseIndianNumber('₹12,50,000')).toBe(1250000);
    expect(parseIndianNumber('1.2 cr')).toBe(12000000);
    expect(parseIndianNumber('22.000')).toBe(22000);
    expect(parseIndianNumber('📞 20.75.000')).toBe(2075000);
    expect(parseIndianNumber('4.25 lakh')).toBe(425000);
    expect(parseIndianNumber('no number')).toBeUndefined();
  });
  it('reads key: value text', () => {
    expect(parseKeyValueText('Price: 6.5 lakh\nkm: 58K\nvin: ma3 erlf1s00123456\nyear: 2014 model\ncolour: Black\nfoo: bar'))
      .toEqual({ price: 650000, kilometers: 58000, vin: 'MA3ERLF1S00123456', year: 2014, exteriorColor: 'Black' });
  });
  it('reads the dealer card format: bullets, dash separators, CAR MODEL', () => {
    expect(parseKeyValueText('▪ CAR MODEL – E-Class 220\n▪ YEAR – 2016\n▪ COLOUR – Black\n▪ KM – 1,20,000\n▪ NUMBER - MH40AR 6737'))
      .toEqual({ model: 'E-Class 220', year: 2016, exteriorColor: 'Black', kilometers: 120000, registration: 'MH40AR 6737' });
  });
  it('later sources win; empty values never overwrite', () => {
    expect(mergeDetails({ price: 1, model: 'A' }, { price: 2 }, { model: '' })).toEqual({ price: 2, model: 'A' });
  });
  it('lists missing required fields', () => {
    expect(missingFields({ year: 2020 }, false)).toEqual(['model', 'kilometers', 'price', 'exteriorColor', 'interiorColor', 'vin']);
  });
});

describe('trims', () => {
  it('drops WhatsApp bold marks from pasted details, also on a car already held', () => {
    expect(parseKeyValueText('*Colour:* White\n*Interior:* Beige\n*Owner:* 2nd Owner'))
      .toEqual({ exteriorColor: 'White', interiorColor: 'Beige', owners: '2nd Owner' });
    expect(mergeDetails({ exteriorColor: '* White', insurance: '*comprehensive*' })).toEqual({ exteriorColor: 'White', insurance: 'comprehensive' });
  });

  it('reads with the backup AI when the main one fails', async () => {
    const down = { provider: 'nvidia', model: 'm', client: { chat: { completions: { create: vi.fn(async () => { throw new Error('503 unavailable'); }) } } } } as unknown as VisionProvider;
    const create = vi.fn(async () => ({ choices: [{ message: { content: '{"kind":"details_card","details":{"year":2019}}' } }] }));
    const up = { provider: 'gemini', model: 'g', client: { chat: { completions: { create } } } } as unknown as VisionProvider;
    const images = [{ index: 0, bytes: new Uint8Array([1]), mimeType: 'image/jpeg' }];
    const result = await readCarMessages({ texts: [], images }, down, up);
    expect(result.details.year).toBe(2019);
    expect(result.failed).toBeFalsy();
    expect((await readCarMessages({ texts: [], images }, down)).failed).toBe(true);
  });

  it('keeps asking the main AI when the backup fails too', async () => {
    let calls = 0;
    const flaky = { provider: 'nvidia', model: 'm', client: { chat: { completions: { create: vi.fn(async () => {
      if (calls++ === 0) throw new Error('503 unavailable');
      return { choices: [{ message: { content: '{"kind":"details_card","details":{"year":2019}}' } }] };
    }) } } } } as unknown as VisionProvider;
    const badKey = { provider: 'gemini', model: 'g', client: { chat: { completions: { create: vi.fn(async () => { throw new Error('400 bad key'); }) } } } } as unknown as VisionProvider;
    const images = Array.from({ length: 7 }, (_, index) => ({ index, bytes: new Uint8Array([1]), mimeType: 'image/jpeg' }));
    const result = await readCarMessages({ texts: [], images }, flaky, badKey);
    expect(result.details.year).toBe(2019); // the 7th photo, read after the failure, still goes to the main AI
    expect(calls).toBe(7);
  });

  it('has a backup only when a second key is set', () => {
    expect(backupProvider({ provider: 'nvidia' }, {})).toBeNull();
    expect(backupProvider({ provider: 'nvidia' }, { GEMINI_API_KEY: 'k' })).toMatchObject({ provider: 'gemini', model: 'gemini-3.5-flash-lite' });
    expect(backupProvider({ provider: 'gemini' }, { AI_PROVIDER: 'nvidia', AI_API_KEY: 'k' })).toMatchObject({ provider: 'nvidia' });
  });

  it('parses the trim select', () => expect(parseTrimOptions(FORM_HTML)).toEqual(TRIMS));
  it('matches make + model + variant (+ fuel)', () => {
    expect(matchTrim(TRIMS, { make: 'Maruti Suzuki', model: 'Ciaz', variant: 'ZXI' })?.trim.id).toBe(854);
    expect(matchTrim(TRIMS, { make: 'Ford', model: 'Figo', variant: 'Titanium', fuel: 'Diesel' })?.trim.id).toBe(148);
  });
  it('ignores year, fuel and gearbox words dealers put in the model', () => {
    const balenos: TrimOption[] = [
      { id: 394, name: 'Maruti Suzuki Baleno DELTA' },
      { id: 395, name: 'Maruti Suzuki Baleno DELTA (CNG)' },
      { id: 398, name: 'Maruti Suzuki Baleno DELTA (CVT)' },
      { id: 396, name: 'Maruti Suzuki Baleno ZETA' },
    ];
    expect(matchTrim(balenos, { make: 'Maruti Suzuki', model: '2016 Maruti Suzuki Baleno Delta Petrol', fuel: 'Petrol' })?.trim.id).toBe(394);
    expect(matchTrim(balenos, { model: 'Baleno Delta CNG' })?.trim.id).toBe(395);
    expect(matchTrim(balenos, { model: 'Baleno Delta CVT' })?.trim.id).toBe(398);
    expect(matchTrim(balenos, { make: 'Maruti', model: 'Baleno MT 2016' })).toBeNull(); // which variant? ask
  });
  it('refuses unknown models and guessed variants', () => {
    expect(matchTrim(TRIMS, { make: 'Kia', model: 'Seltos', variant: 'HTX+' })).toBeNull();
    expect(matchTrim(TRIMS, { make: 'Mahindra', model: 'Thar Roxx', variant: 'AX7L' })).toBeNull();
    expect(matchTrim(TRIMS, { make: 'Maruti Suzuki', model: 'Ciaz', variant: 'Alpha' })).toBeNull();
  });
});

describe('vision', () => {
  it('cleans a reading; unknown kinds count as car photos', () => {
    expect(parseImageReading({ kind: 'details_card', details: { model: 'Ciaz', kilometers: '58K' } })).toEqual({ kind: 'details_card', details: { model: 'Ciaz', kilometers: 58000 } });
    expect(parseImageReading({ kind: 'banana' }).kind).toBe('car_photo');
  });
  it('card details beat photo guesses; the card is not a photo', async () => {
    const answers = [
      '{"kind":"details_card","details":{"make":"Maruti Suzuki","model":"Ciaz","variant":"ZXI","year":2014}}',
      '```json\n{"kind":"car_photo","details":{"exteriorColor":"Black","make":"Suzuki"}}\n```',
      'not json',
    ];
    const provider = { provider: 't', model: 'm', client: { chat: { completions: { create: vi.fn(async () => ({ choices: [{ message: { content: answers.shift() } }] })) } } } } as unknown as VisionProvider;
    const img = (index: number) => ({ index, bytes: new Uint8Array([1]), mimeType: 'image/jpeg' });
    const r = await readCarMessages({ texts: [], images: [img(0), img(1), img(2)] }, provider);
    expect(r.details).toEqual({ make: 'Maruti Suzuki', model: 'Ciaz', variant: 'ZXI', year: 2014, exteriorColor: 'Black' });
    expect(r.detailCardIndexes).toEqual([0]);
    expect(r.carPhotoIndexes).toEqual([1, 2]);
  });

  it('never sends undefined request options, and a failing text reading does not throw', async () => {
    // Render crash 2026-11-28: the text call passed { timeout: undefined }, the OpenAI library threw
    // "timeout must be an integer" in a background promise and the process exited.
    const options: Array<Record<string, unknown>> = [];
    const create = vi.fn(async (_body: unknown, opts: Record<string, unknown>) => {
      options.push(opts);
      if (Object.values(opts).some((v) => v === undefined)) throw new Error('timeout must be an integer');
      return { choices: [{ message: { content: '{"kind":"car_photo","details":{}}' } }] };
    });
    const provider = { provider: 't', model: 'm', client: { chat: { completions: { create } } } } as unknown as VisionProvider;
    const r = await readCarMessages({ texts: ['Maruti Baleno 2016'], images: [{ index: 0, bytes: new Uint8Array([1]), mimeType: 'image/jpeg' }] }, provider);
    expect(options.every((o) => Object.values(o).every((v) => v !== undefined))).toBe(true);
    expect(r.carPhotoIndexes).toEqual([0]);

    const failing = { provider: 't', model: 'm', client: { chat: { completions: { create: vi.fn(async () => { throw new Error('AI down'); }) } } } } as unknown as VisionProvider;
    await expect(readCarMessages({ texts: ['Maruti Baleno 2016'], images: [] }, failing)).resolves.toMatchObject({ details: {}, failed: true });
    expect(r.failed).toBeUndefined();
  });
});

describe('dealersip form', () => {
  it('builds the 48 purchase fields with the Capital Cars seller', () => {
    const f = buildPurchaseFields(cfg().dealersip, { details: { price: 650000, kilometers: 58000, year: 2014, vin: 'MA3ERLF1S00123456', exteriorColor: 'Black', interiorColor: 'Beige' }, trimId: 854, stockNumber: 'W261123001', purchaseDate: '2026-11-23' }, extractToken(FORM_HTML));
    expect(f).toMatchObject({ __RequestVerificationToken: 'tok123', intSellerPartyId: '1', vcSellerName: 'Capital Cars', intTrimID: '854', decMaximumSellingPrice: '650000' });
    expect(Object.keys(f)).toHaveLength(48);
  });
  it('builds the public link and normalises the session cookie', () => {
    expect(listingUrl('https://capitalcars.in/', 'Maruti Suzuki', 'Maruti Suzuki Ciaz ZXI BSIV', 185)).toBe('https://capitalcars.in/VehicleDetail/Maruti-Suzuki/Ciaz/stock-185');
    expect(listingUrl('', 'Kia', 'Kia Seltos', 1)).toBeNull();
    expect(normalizeSessionCookie('abc')).toBe('ASP.NET_SessionId=abc');
    expect(normalizeSessionCookie(' ASP.NET_SessionId=abc ')).toBe('ASP.NET_SessionId=abc');
  });
});

// ── store ───────────────────────────────────────────────────────────────────────────────

describe('store', () => {
  it('file store keeps state across restarts', async () => {
    const file = path.join(os.tmpdir(), `carlist-test-${Date.now()}.json`);
    const a = new FileStore(file);
    await a.rpush('l', 'x', 'y');
    await a.sadd('s', 'v');
    expect(await a.set('n', '1', { nx: true })).toBe(true);
    expect(await a.set('n', '2', { nx: true })).toBe(false);
    const b = new FileStore(file);
    expect(await b.lrange('l')).toEqual(['x', 'y']);
    expect(await b.sismember('s', 'v')).toBe(true);
    await b.lshift('l', 1);
    expect(await b.lrange('l')).toEqual(['y']);
    fs.unlinkSync(file);
  });
  it('expires keys', async () => {
    const s = new MemoryStore();
    await s.set('k', 'v', { ttlMs: -1 });
    expect(await s.get('k')).toBeNull();
  });
});

// ── automation (intake + listing) ───────────────────────────────────────────────────────

describe('automation', () => {
  let store: MemoryStore;
  let replies: string[];
  let acks: string[]; // the instant "Received" / "Checking" replies
  let asked: string[][]; // option ids of each question
  let created: Array<Record<string, any>>;
  let uploads: string[];
  const sender: Sender = { botPhoneId: BOT, from: DEALER, leadId: 'lead1' };

  function deps(vision: { details: Record<string, unknown>; carPhotoIndexes: number[] }, overrides: Partial<Deps> = {}): Deps {
    return {
      download: async (id) => ({ bytes: new Uint8Array([id.length]), mimeType: 'image/jpeg' }),
      read: vi.fn(async () => ({ ...vision, detailCardIndexes: [] })) as unknown as Deps['read'],
      openDealersip: (cookie) => { if (!cookie) throw new DealersipSessionExpiredError(); return {} as any; },
      loadForm: async () => FORM_HTML,
      create: vi.fn(async (_s, _c, input) => { created.push(input); return 501; }) as unknown as Deps['create'],
      upload: vi.fn(async (_s, _pid, _b, name) => { uploads.push(name); }) as unknown as Deps['upload'],
      lookupRc: vi.fn(async (_s, rc) => ({ rc, found: false, error: 'RC not found' })) as unknown as Deps['lookupRc'],
      keepAlive: async (cookie) => cookie === 'ASP.NET_SessionId=good',
      reply: async (_s, text) => { (/^\*(Received|Checking your car now|Posting your car now)\.\*/.test(text) ? acks : replies).push(text); },
      // A question with options: recorded as the numbered text the dealer would see without buttons.
      ask: async (_s, text, choices) => { replies.push(choices.length ? `${text}\n\n${numberedOptions(choices)}` : text); asked.push(choices.map((c) => c.id)); },
      alert: async () => {},
      now: () => Date.parse('2026-11-23T08:00:00Z'),
      ...overrides,
    };
  }

  beforeEach(async () => {
    store = new MemoryStore();
    await store.set(keys.session, 'ASP.NET_SessionId=good');
    replies = []; acks = []; asked = []; created = []; uploads = [];
  });

  describe('Sell / Buy menu and the Wapkit AI', () => {
    let ai: boolean[]; // every switch sent to Wapkit
    const make = (setAi: Deps['setAi'] = async (_s, on) => { ai.push(on); }) =>
      new CarAutomation(cfg(), store, deps({ details: {}, carPhotoIndexes: [] }, { setAi }));
    let n = 0;
    const say = (a: CarAutomation, text: string) => a.onMessage(event(`menu${n++}`, 'text', text));
    beforeEach(() => { ai = []; });

    it('hi: AI off and one menu; "Sell my car" starts selling with the AI still off', async () => {
      const a = make();
      expect(await say(a, 'Hi')).toBe('menu');
      expect(replies[0]).toContain('*1* Sell a car');
      expect(await say(a, 'Sell my car')).toBe('menu');
      expect(replies[1]).toContain('*Sell a car*');
      expect(ai).toEqual([false]);
      a.stop();
    });

    it('buy: AI on and this bot silent, even for cancel, done and photos; hi brings the menu back', async () => {
      const a = make();
      await say(a, 'hi');
      expect(await say(a, '2')).toBe('menu');
      expect(replies[1]).toContain('*Buy a car*');
      for (const text of ['Nexon hai kya?', 'cancel', 'done', '1', 'price: 500000']) expect(await say(a, text)).toBe('ignored');
      expect(await a.onMessage(event('buyphoto', 'image', 'x'))).toBe('ignored');
      expect(replies).toHaveLength(2);
      expect(ai).toEqual([false, true]);
      expect(await say(a, 'hi')).toBe('menu');
      expect(ai).toEqual([false, true, false]);
      expect(replies[2]).toContain('What do you want to do?');
      a.stop();
    });

    it('text before any menu: silent, and the AI is switched off', async () => {
      const a = make();
      expect(await say(a, 'Thank you for contacting us')).toBe('ignored');
      await vi.waitFor(() => expect(ai).toEqual([false]));
      expect(replies).toEqual([]);
      a.stop();
    });

    it('hi writes the "AI off" tag again even when it was written a moment ago', async () => {
      const a = make();
      await say(a, 'hi');
      await say(a, 'hi');
      expect(ai).toEqual([false, false]);
      a.stop();
    });

    it('never touches the AI for a buyer', async () => {
      const a = make();
      await a.onMessage(event('buyer', 'text', 'hi', '919999999999'));
      expect(ai).toEqual([]);
      a.stop();
    });

    it('switches the AI off when Buy has run out, not before', async () => {
      const a = make();
      await say(a, 'hi');
      await say(a, 'buy a car');
      await a.aiTick();
      expect(ai).toEqual([false, true]);
      await store.del(keys.mode(BOT, DEALER)); // 2 hours passed
      await a.aiTick();
      await a.aiTick();
      expect(ai).toEqual([false, true, false]);
      a.stop();
    });

    it('still answers when Wapkit refuses the switch, and tries again on the next message', async () => {
      const setAi = vi.fn(async () => { throw new Error('HTTP 500'); });
      const a = make(setAi);
      expect(await say(a, 'hi')).toBe('menu');
      expect(await say(a, 'hello')).toBe('ignored');
      expect(replies).toHaveLength(2);
      expect(setAi).toHaveBeenCalledTimes(2);
      a.stop();
    });
  });

  it('queues allowed dealer messages and ignores everyone else', async () => {
    const a = new CarAutomation(cfg(), store, deps({ details: {}, carPhotoIndexes: [] }));
    expect(await a.onMessage(event('m1', 'image', '📎 Image received'))).toBe('queued');
    expect(await a.onMessage(event('m2', 'image', 'x', '919999999999'))).toBe('ignored');
    expect(await a.onMessage(event('m3', 'image', 'x', DEALER, 'other-bot'))).toBe('ignored');
    expect(await store.lrange(keys.batch(BOT, DEALER))).toEqual(['m1']);
    a.stop();
  });

  it('asks for missing details, keeps the car, then posts it when the dealer answers', async () => {
    const card = { details: { make: 'Maruti Suzuki', model: 'Ciaz', variant: 'ZXI', year: 2014, exteriorColor: 'Black' }, carPhotoIndexes: [1, 2] };
    const a = new CarAutomation(cfg(), store, deps(card));
    for (const id of ['card', 'p1', 'p2']) await a.onMessage(event(id, 'image', '📎 Image received'));
    a.stop();
    await a.processBatch(sender);
    expect(created).toHaveLength(0);
    expect(replies[0]).toContain('*Send these in one message:*'); // everything missing, asked once
    expect(replies[0]).toContain('• Price');
    expect(JSON.parse((await store.get(keys.pending(BOT, DEALER)))!).photoMessageIds).toEqual(['p1', 'p2']);

    const b = new CarAutomation(cfg(), store, deps({ details: {}, carPhotoIndexes: [] }));
    await b.onMessage(event('t1', 'text', 'km: 66K\nprice: 4.5 lakh\nvin: MA3ERLF1S00123456\ninterior: Beige'));
    b.stop();
    await b.processBatch(sender);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ trimId: 854, stockNumber: 'W261123001', purchaseDate: '2026-11-23' });
    expect(created[0].details).toMatchObject({ kilometers: 66000, price: 450000, interiorColor: 'Beige' });
    expect(uploads).toEqual(['W261123001-1.jpg', 'W261123001-2.jpg']);
    expect(replies[1]).toContain('*Car listed on the website*');
    expect(replies[1]).toContain('*Car:* Maruti Suzuki Ciaz ZXI BSIV');
    expect(replies[1]).toContain('*Price:* Rs 4,50,000');
    expect(replies[1]).toContain('https://capitalcars.in/VehicleDetail/Maruti-Suzuki/Ciaz/stock-501');
    expect(await store.get(keys.pending(BOT, DEALER))).toBeNull();
  });

  it('writes a posted car to the stock sheet, and tells the dealer when the sheet fails', async () => {
    const rows: unknown[] = [];
    const card = { details: { make: 'Maruti Suzuki', model: 'Ciaz', variant: 'ZXI', year: 2014, exteriorColor: 'Black', fuel: 'Petrol' }, carPhotoIndexes: [1] };
    const a = new CarAutomation(cfg(), store, deps(card, { stockRow: async (row) => { rows.push(row); } }));
    for (const id of ['card', 'p1']) await a.onMessage(event(id, 'image', '📎 Image received'));
    await a.onMessage(event('t1', 'text', 'km: 66K\nprice: 4.5 lakh\nvin: MA3ERLF1S00123456\ninterior: Beige'));
    a.stop();
    await a.processBatch(sender);
    expect(rows).toEqual([expect.objectContaining({
      stockNo: 'W261123001', car: '2014 Maruti Suzuki Ciaz ZXI BSIV', price: 450000, km: 66000, fuel: 'Petrol', status: 'Available',
      link: 'https://capitalcars.in/VehicleDetail/Maruti-Suzuki/Ciaz/stock-501', postedOn: '2026-11-23',
    })]);

    replies = [];
    const b = new CarAutomation(cfg(), store, deps(card, { stockRow: async () => { throw new Error('Wrong secret'); } }));
    for (const id of ['card2', 'p2']) await b.onMessage(event(id, 'image', '📎 Image received'));
    await b.onMessage(event('t2', 'text', 'km: 50K\nprice: 5 lakh\nvin: MA3ERLF1S00999999\ninterior: Beige'));
    b.stop();
    await b.processBatch(sender);
    expect(replies.some((r) => r.includes('*Car listed on the website*'))).toBe(true);
    expect(replies.some((r) => r.includes('*Stock sheet:* not updated'))).toBe(true);
  });

  it('"sold <stock no>" marks the car sold in the stock sheet', async () => {
    const sold: string[] = [];
    const a = new CarAutomation(cfg(), store, deps({ details: {}, carPhotoIndexes: [] }, { markSold: async (no) => { sold.push(no); return no === 'W261123001' ? '2014 Ciaz' : null; } }));
    expect(await a.onMessage(event('s1', 'text', 'sold w261123001'))).toBe('sold');
    expect(await a.onMessage(event('s2', 'text', 'sold W999'))).toBe('sold');
    a.stop();
    expect(sold).toEqual(['W261123001', 'W999']);
    expect(replies).toEqual(['*Marked sold:* 2014 Ciaz (W261123001).', '*Not found:* no car with stock number W999 in the stock sheet.']);
    expect(await store.lrange(keys.batch(BOT, DEALER))).toEqual([]);
  });

  it('sends Make photo links only; they still serve from Wapkit after a restart, and no photo is stored', async () => {
    const card = { details: { make: 'Maruti Suzuki', model: 'Ciaz', variant: 'ZXI', year: 2014, exteriorColor: 'Black' }, carPhotoIndexes: [0, 1] };
    const social = cfg({ make: { webhookUrl: 'https://hook.example/x', webhookUrlInstagram: '', apiKey: 'K' }, mediaBaseUrl: 'https://bot.example' });
    const posts: any[] = [];
    const a = new CarAutomation(social, store, deps(card, { makePost: async (p) => { posts.push(p); } }));
    await a.onMessage(event('p1', 'image', '📎 Image received'));
    await a.onMessage(event('p2', 'image', '📎 Image received'));
    await a.onMessage(event('t1', 'text', 'km: 66000\nprice: 4.5 lakh\nvin: MA3ERLF1S00565656\ninterior: Beige'));
    a.stop();
    await a.processBatch(sender);
    expect(posts).toHaveLength(1);
    expect(replies.join('\n')).toMatch(/sent\. The post shows there[^]*https:\/\/www\.(facebook|instagram)\.com\//); // the page, no promised link
    const { photos, igPhotos } = posts[0];
    expect(photos).toHaveLength(2);
    expect(igPhotos).toHaveLength(2);
    for (const url of [...photos, ...igPhotos]) expect(url).toMatch(/^https:\/\/bot\.example\/media\/[\w-]{20,}$/);

    // A new instance (restart / redeploy) fetches the photo from Wapkit when asked.
    const fetched: string[] = [];
    const b = new CarAutomation(social, store, deps(card, { download: async (id) => { fetched.push(id); return { bytes: new Uint8Array([7]), mimeType: 'image/png' }; } }));
    const id = (url: string) => url.split('/media/')[1];
    expect(await b.servePhoto(id(photos[1]))).toMatchObject({ mimeType: 'image/png' });
    await b.servePhoto(id(photos[1])); // second fetch comes from the cache
    expect(fetched).toEqual(['p2']);
    expect(await b.servePhoto('no-such-link')).toBeNull();

    const gone = new CarAutomation(social, store, deps(card, { download: async () => { throw new Error('404'); } }));
    expect(await gone.servePhoto(id(photos[0]))).toBeNull();
  });

  it('answers "done" when no photos or details reached the bot', async () => {
    const a = new CarAutomation(cfg(), store, deps({ details: {}, carPhotoIndexes: [] }));
    expect(await a.onMessage(event('d1', 'text', 'done'))).toBe('done');
    a.stop();
    // First it waits: photos sent while this server was waking up arrive a minute later.
    await a.processBatch(sender, true);
    a.stop();
    expect(replies).toEqual([]);
    await a.processBatch(sender, true);
    expect(replies.at(-1)).toContain('*Nothing new to check.*');
    expect(await store.smembers(keys.active)).toEqual([]);
  });

  // The dealer's own message of 2026-12-28, sent while the AI key was refused (403).
  const SCORPIO = '_*Mahindra*_\n_*Scorpio S11  MH 2W 140*_\n_*🚗. Modal.16/02/2022*_\n_🕹️Transmission.. manual*_\n_*⚓...Owner.. 1st*_\n_*⛽... Diesel*_\n_🛣️...84000 kms company record running*_\n_🚗.. insurance Laps*_\n_🛰️ MH 31..No.*_ \nPrice.14 lakh offer 🫴';

  it('reads a dealer message written in plain words, without AI', () => {
    expect(parseDealerText(SCORPIO)).toEqual({ make: 'Mahindra', model: 'Scorpio S11 MH 2W 140', year: 2022, kilometers: 84000, price: 1400000, fuel: 'Diesel', transmission: 'manual', owners: '1st' });
    const site = [{ id: 1, name: 'Audi A3 PREMIUM' }, { id: 2, name: 'Mahindra Scorpio S11' }, { id: 3, name: 'Mahindra Scorpio S11 MH 2W 140 Diesel' }];
    expect(matchTrim(site, parseDealerText(SCORPIO))?.trim.id).toBe(3);
    expect(parseDealerText('2019 Maruti Suzuki Swift VXI 1.2 L petrol\n45,000 km, white colour\n5.75 lakh')).toMatchObject({ make: 'Maruti Suzuki', model: 'Swift VXI 1.2 L petrol', year: 2019, kilometers: 45000, price: 575000, exteriorColor: 'white' });
    for (const text of ['Hi', 'Thank you for contacting Honda service', 'call me at 9876543210', 'EMI 14000, loan 5 lakh', '']) expect(parseDealerText(text), text).toEqual({});
  });

  it('keeps the typed details when the AI is down, and never offers cars of another make', async () => {
    const down = async () => ({ details: {}, carPhotoIndexes: [0], detailCardIndexes: [], failed: true, parts: [{ source: 'photo', index: 0, details: {} }, { source: 'text', details: {} }] });
    const a = new CarAutomation(cfg(), store, deps({ details: {}, carPhotoIndexes: [] }, { read: down as unknown as Deps['read'] }));
    await a.onMessage(event('sc0', 'text', SCORPIO));
    await a.onMessage(event('sc1', 'image', '📎 Image received'));
    a.stop();
    await a.processBatch(sender, true);
    const said = replies.at(-1)!;
    expect(said).toContain('Scorpio');
    expect(said).toContain('Rs 14,00,000');
    expect(said).toContain('84,000 km');
    expect(said).toContain('could not be read automatically');
    expect(said).not.toMatch(/Audi|Ciaz/);
  });

  it('photos only and no AI: asks for the car name instead of listing the first models A-Z', async () => {
    const a = new CarAutomation(cfg(), store, deps({ details: {}, carPhotoIndexes: [0] }));
    await a.onMessage(event('ph1', 'image', '📎 Image received'));
    a.stop();
    await a.processBatch(sender, true);
    expect(replies.at(-1)).toContain('• Car model and variant');
    expect(asked.at(-1)).toEqual([]);
  });

  it('a corrected model drops the old variant', async () => {
    await store.set(keys.pending(BOT, DEALER), JSON.stringify({ details: { make: 'Mahindra', model: 'Thar Roxx', variant: 'AX7L', year: 2026, kilometers: 22000, price: 2075000, exteriorColor: 'White', fuel: 'Diesel' }, photoMessageIds: [], askedAt: 1 }));
    const a = new CarAutomation(cfg(), store, deps({ details: {}, carPhotoIndexes: [] }));
    await a.onMessage(event('t1', 'text', 'model: Thar LX\ninterior: Black\nvin: TESTTHAR0000SIM01'));
    a.stop();
    await a.processBatch(sender);
    expect(created[0]).toMatchObject({ trimId: 745 });
    expect(created[0].details.variant).toBeUndefined();
  });

  it('skips stock numbers Dealersip already has', async () => {
    let calls = 0;
    const create = vi.fn(async (_s, _c, input) => {
      calls++;
      if (calls < 3) throw new DealersipError('Dealersip rejected the listing: Duplicate stock number. If stock number is not available then it can be left empty.');
      created.push(input);
      return 502;
    }) as unknown as Deps['create'];
    const a = new CarAutomation(cfg(), store, deps({ details: {}, carPhotoIndexes: [] }, { create }));
    await a.onMessage(event('t1', 'text', 'make: Maruti Suzuki\nmodel: Ciaz ZXI\nyear: 2014\nkm: 66000\nprice: 450000\ncolor: Black\ninterior: Beige\nvin: MA3ERLF1S00123499'));
    a.stop();
    await a.processBatch(sender);
    expect(created[0].stockNumber).toBe('W261123003');
    expect(replies[0]).toContain('*Stock no:* 502');
    expect(created[0].stockNumber).toBe('W261123003');
  });

  it('"done" re-checks a held car without new messages', async () => {
    await store.set(keys.pending(BOT, DEALER), JSON.stringify({ details: { make: 'Maruti Suzuki', model: 'Ciaz ZXI', year: 2014, kilometers: 66000, price: 450000, exteriorColor: 'Black', interiorColor: 'Beige', vin: 'MA3ERLF1S00120001' }, photoMessageIds: [], askedAt: 1 }));
    const a = new CarAutomation(cfg(), store, deps({ details: {}, carPhotoIndexes: [] }));
    expect(await a.onMessage(event('t9', 'text', 'done'))).toBe('done');
    a.stop();
    await a.processBatch(sender, true);
    expect(created).toHaveLength(1);
  });

  it('does not answer an auto-reply bot: no car in the batch, or nothing new for a held car', async () => {
    const a = new CarAutomation(cfg(), store, deps({ details: {}, carPhotoIndexes: [] }));
    await a.onMessage(event('b1', 'text', 'Thanks for your message. Could you tell me a little more about what you need?'));
    a.stop();
    await a.processBatch(sender);
    expect(replies).toHaveLength(0);

    const held = { details: { make: 'Tata', model: 'Harrier', year: 2023, kilometers: 46000, exteriorColor: 'Black', interiorColor: 'Red' }, photoMessageIds: ['p1'], askedAt: 1 };
    await store.set(keys.pending(BOT, DEALER), JSON.stringify(held));
    await a.onMessage(event('b2', 'text', "Thanks for your patience. I'm passing this to a teammate."));
    a.stop();
    await a.processBatch(sender); // timer run: nothing new -> silent
    await a.processBatch(sender); // stale timer with an empty batch -> silent
    expect(replies).toHaveLength(0);
    await a.processBatch(sender, true); // dealer sent "done" -> asked again
    expect(replies).toHaveLength(1);
    expect(replies[0]).toContain('*2023 Tata Harrier*'); // the held car's next question
  });

  it('fills a car from its RC number: only rc, price, km and photos needed; lookup cached', async () => {
    const lookup = vi.fn(async (_s: unknown, rc: string) => parseRcResponse(rc, RC_SAMPLE));
    const a = new CarAutomation(cfg(), store, deps({ details: {}, carPhotoIndexes: [0] }, { lookupRc: lookup as unknown as Deps['lookupRc'] }));
    await a.onMessage(event('r1', 'text', `rc: MH 12 AB 1234
interior: Black
price: 350000
km: 60000`));
    await a.onMessage(event('r2', 'image', '📎 Image received'));
    a.stop();
    await a.processBatch(sender);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ trimId: 394, details: { vin: 'MA3TESTVIN0000001', year: 2019, fuel: 'Petrol', registration: 'MH12AB1234', exteriorColor: 'Pearl Arctic White', price: 350000 } });
    expect(replies[0]).toContain('*RC:* MH12AB1234');

    // Same RC again (e.g. a retry): no second paid lookup.
    await store.srem(keys.vins, 'MA3TESTVIN0000001');
    await store.srem(keys.vins, 'MH12AB1234');
    await a.onMessage(event('r3', 'text', `rc: MH12AB1234
interior: Black
price: 360000
km: 61000
color: White`));
    a.stop();
    await a.processBatch(sender);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(created[1]).toMatchObject({ details: { exteriorColor: 'White', price: 360000 } });
  });

  it('a typed model overrides the RC trim; an unknown RC is reported and the car is held', async () => {
    const lookup = vi.fn(async (_s: unknown, rc: string) => rc === 'MH12AB1234' ? parseRcResponse(rc, RC_SAMPLE) : { rc, found: false, error: 'RC not found' });
    const a = new CarAutomation(cfg(), store, deps({ details: {}, carPhotoIndexes: [] }, { lookupRc: lookup as unknown as Deps['lookupRc'] }));
    await a.onMessage(event('u1', 'text', `rc: MH31ZZ0001
price: 450000
km: 66000`));
    a.stop();
    await a.processBatch(sender);
    expect(created).toHaveLength(0);
    expect(replies[0]).toContain('*RC MH31ZZ0001 not found.*');

    await store.del(keys.pending(BOT, DEALER));
    await a.onMessage(event('u2', 'text', `rc: MH12AB1234
model: Maruti Suzuki Ciaz ZXI
interior: Black
price: 450000
km: 66000`));
    a.stop();
    await a.processBatch(sender);
    // RC MH12AB1234 is a Maruti Baleno, the dealer typed a Maruti Ciaz: a conflict, nothing is posted.
    expect(created).toHaveLength(0);
    expect(replies[1]).toContain('*RC and car do not match.*');
  });

  it('two different cars in one batch: nothing is posted, the photos are kept and the dealer says which car it is', async () => {
    const vision = {
      details: { make: 'Tata', model: 'Harrier' }, carPhotoIndexes: [0],
      parts: [
        { source: 'card', index: 1, details: { make: 'Kia', model: 'Seltos HTX+', year: 2021 } },
        { source: 'text', details: { make: 'Tata', model: 'Harrier Dark Edition', year: 2023 } },
      ],
    };
    const a = new CarAutomation(cfg(), store, deps(vision as any));
    await a.onMessage(event('m1', 'image', '📎 Image received'));
    await a.onMessage(event('m2', 'image', '📎 Image received'));
    await a.onMessage(event('m3', 'text', 'TATA HARRIER DARK EDITION 2023'));
    a.stop();
    await a.processBatch(sender);
    expect(created).toHaveLength(0);
    expect(replies[0]).toContain('*Which car is this?*');
    expect(replies[0]).toMatch(/\*1\* Tata Harrier\n\*2\* Kia Seltos\n\*3\* Two different cars/); // the typed car comes first
    expect(await store.lrange(keys.batch(BOT, DEALER))).toEqual([]);
  });

  it('a different car while one is held: nothing is dropped, the new car is held back and the dealer chooses', async () => {
    await store.set(keys.pending(BOT, DEALER), JSON.stringify({ details: { make: 'Maruti Suzuki', model: 'Baleno', year: 2016, price: 350000 }, photoMessageIds: ['old1'], askedAt: 1 }));
    const a = new CarAutomation(cfg(), store, deps({ details: {}, carPhotoIndexes: [] }));
    await a.onMessage(event('n1', 'text', 'model: Maruti Suzuki Ciaz ZXI\nyear: 2014\nkm: 66000\nprice: 450000\ncolor: Black\ninterior: Beige\nvin: MA3ERLF1S00777777'));
    a.stop();
    await a.processBatch(sender);
    // The Ciaz is not posted and the Baleno is still open.
    expect(created).toHaveLength(0);
    expect(uploads).toEqual([]);
    expect(replies[0]).toContain('*Still open: 2016 Maruti Suzuki Baleno*');
    expect(replies[0]).toContain('*done* → post 2016 Maruti Suzuki Baleno now');
    expect(await store.get(keys.pending(BOT, DEALER))).not.toBeNull();
  });

  it('a price that cannot be right is never posted', async () => {
    const a = new CarAutomation(cfg(), store, deps({ details: {}, carPhotoIndexes: [] }));
    await a.onMessage(event('p1', 'text', 'model: Maruti Suzuki Ciaz ZXI\nyear: 2014\nkm: 66000\nprice: 100\ncolor: Black\ninterior: Beige\nvin: MA3ERLF1S00888888'));
    a.stop();
    await a.processBatch(sender);
    expect(created).toHaveLength(0);
    expect(replies[0]).toContain('*Price looks wrong:* Rs 100');
    await a.onMessage(event('p2', 'text', 'price: 1850000'));
    a.stop();
    await a.processBatch(sender);
    expect(created[0].details.price).toBe(1850000);
  });

  it('a message that arrives while the car is being read is included before posting', async () => {
    let a: CarAutomation;
    const read = vi.fn(async () => {
      // The dealer corrects the price while the AI is reading.
      if (read.mock.calls.length === 1) await a.onMessage(event('late', 'text', 'price: 480000'));
      return { details: {}, carPhotoIndexes: [], detailCardIndexes: [] };
    });
    a = new CarAutomation(cfg(), store, deps({ details: {}, carPhotoIndexes: [] }, { read: read as unknown as Deps['read'] }));
    await a.onMessage(event('e1', 'text', 'Maruti Suzuki Ciaz ZXI 2014 for sale\nmodel: Maruti Suzuki Ciaz ZXI\nyear: 2014\nkm: 66000\nprice: 450000\ncolor: Black\ninterior: Beige\nvin: MA3ERLF1S00999999'));
    a.stop();
    await a.processBatch(sender);
    expect(created).toHaveLength(0); // not posted with the old price
    a.stop();
    await a.processBatch(sender);
    expect(created).toHaveLength(1);
    expect(created[0].details.price).toBe(480000);
  });

  it('RC service down: remembered briefly, checked again on "done"', async () => {
    let calls = 0;
    const lookup = vi.fn(async (_s: unknown, rc: string) => (++calls === 1
      ? parseRcResponse(rc, { status: 'error', message: "Government's RC Verification is down. Please try after some time." })
      : parseRcResponse(rc, RC_SAMPLE)));
    const a = new CarAutomation(cfg(), store, deps({ details: {}, carPhotoIndexes: [] }, { lookupRc: lookup as unknown as Deps['lookupRc'] }));
    await a.onMessage(event('d1', 'text', 'rc: MH12AB1234\nprice: 350000\nkm: 60000\ninterior: Black'));
    a.stop();
    await a.processBatch(sender);
    expect(created).toHaveLength(0);
    expect(replies[0]).toContain('*RC check not available right now*');
    expect(JSON.parse((await store.get(keys.rc('MH12AB1234')))!)).toMatchObject({ temporary: true });
    await a.processBatch(sender); // another message soon after: no second wait for the service
    expect(lookup).toHaveBeenCalledTimes(1);
    await a.processBatch(sender, true); // dealer sends "done"
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(created[0]).toMatchObject({ trimId: 394 });
  });

  it('instant "Received" once per car, never to an auto-reply bot', async () => {
    const a = new CarAutomation(cfg(), store, deps({ details: {}, carPhotoIndexes: [] }));
    await a.onMessage(event('q0', 'text', 'Thanks for your message. Could you tell me a little more?'));
    expect(acks).toHaveLength(0);
    await a.onMessage(event('q1', 'image', '📎 Image received'));
    await a.onMessage(event('q2', 'image', '📎 Image received'));
    await a.onMessage(event('q3', 'text', 'rc: MH12AB1234'));
    await a.onMessage(event('q4', 'text', 'done'));
    await a.onMessage(event('q4b', 'text', 'done')); // sent twice: one answer
    a.stop();
    expect(acks).toHaveLength(2);
    expect(acks[0]).toContain('*Received.*');
    expect(acks[1]).toContain('*Checking your car now.*'); // also when "Received" went out before it
    await a.processBatch(sender, true);
    await a.onMessage(event('q5', 'text', 'price: 450000')); // mid-conversation: the next question answers, no "Received"
    a.stop();
    expect(acks).toHaveLength(2);
  });

  it('no RC sent: the number plate read from the photos is looked up; two different plates are not', async () => {
    expect(parseImageReading({ kind: 'car_photo', plate: 'mh 12 ab 1234', details: {} }).plate).toBe('MH12AB1234');
    expect(parseImageReading({ kind: 'car_photo', plate: 'MH12A?1234', details: {} }).plate).toBeUndefined();
    expect(parseImageReading({ kind: 'details_card', plate: 'MH12AB1234', details: {} }).plate).toBeUndefined();

    const lookup = vi.fn(async (_s: unknown, rc: string) => parseRcResponse(rc, RC_SAMPLE));
    const one = { details: {}, carPhotoIndexes: [0, 1], plates: ['MH12AB1234', 'MH12AB1234'] };
    const a = new CarAutomation(cfg(), store, deps(one as any, { lookupRc: lookup as unknown as Deps['lookupRc'] }));
    await a.onMessage(event('pl1', 'image', '📎 Image received'));
    await a.onMessage(event('pl2', 'image', '📎 Image received'));
    await a.onMessage(event('pl3', 'text', 'price: 450000\nkm: 40000\ninterior: Black'));
    a.stop();
    await a.processBatch(sender);
    expect(lookup).toHaveBeenCalledWith(expect.anything(), 'MH12AB1234', expect.anything());
    expect(created[0]).toMatchObject({ trimId: 394, details: { registration: 'MH12AB1234', vin: 'MA3TESTVIN0000001' } });

    const lookup2 = vi.fn();
    const two = { details: {}, carPhotoIndexes: [0, 1], plates: ['MH12AB1234', 'MH31CD5678'] };
    const b = new CarAutomation(cfg(), new MemoryStore(), deps(two as any, { lookupRc: lookup2 as unknown as Deps['lookupRc'] }));
    await (b as any).store.set(keys.session, 'ASP.NET_SessionId=good');
    await b.onMessage(event('pl4', 'image', '📎 Image received'));
    await b.onMessage(event('pl5', 'image', '📎 Image received'));
    b.stop();
    await b.processBatch(sender);
    expect(lookup2).not.toHaveBeenCalled();
  });

  it('a photo with another make badge is left off the listing', async () => {
    const vision = {
      details: { make: 'Maruti Suzuki', model: 'Ciaz ZXI' }, carPhotoIndexes: [0, 1],
      parts: [
        { source: 'photo', index: 0, details: { make: 'Kia' } },
        { source: 'photo', index: 1, details: {} },
        { source: 'text', details: { make: 'Maruti Suzuki', model: 'Ciaz ZXI' } },
      ],
    };
    const a = new CarAutomation(cfg(), store, deps(vision as any));
    await a.onMessage(event('k1', 'image', '📎 Image received'));
    await a.onMessage(event('k2', 'image', '📎 Image received'));
    await a.onMessage(event('k3', 'text', 'Maruti Ciaz for sale\nmodel: Maruti Suzuki Ciaz ZXI\nyear: 2014\nkm: 66000\nprice: 450000\ncolor: Black\ninterior: Beige\nvin: MA3ERLF1S00555555'));
    a.stop();
    await a.processBatch(sender);
    expect(created).toHaveLength(1);
    expect(uploads).toHaveLength(1); // only the second photo
    expect(replies[0]).toContain('*1 photo not used:* it looks like a Kia');
  });

  it('shows the Dealersip choices when the model is not in the list', async () => {
    const a = new CarAutomation(cfg(), store, deps({ details: {}, carPhotoIndexes: [] }));
    await a.onMessage(event('c1', 'text', 'model: Maruti Suzuki Ciaz Alpha\nyear: 2019\nkm: 30000\nprice: 750000\ncolor: Grey\ninterior: Beige\nvin: MA3ERLF1S00666666'));
    a.stop();
    await a.processBatch(sender);
    expect(created).toHaveLength(0);
    expect(replies[0]).toContain('is not in the Dealersip model list');
    expect(replies[0]).toContain('choose *Other* and type it');
    expect(replies[0]).toContain('Maruti Suzuki Ciaz ZXI BSIV');
    expect(asked[0]).toContain('car_trim_854');
  });

  it('never posts the same VIN twice', async () => {
    await store.sadd(keys.vins, 'MA3ERLF1S00123456');
    const a = new CarAutomation(cfg(), store, deps({ details: {}, carPhotoIndexes: [] }));
    await a.onMessage(event('t1', 'text', 'make: Maruti Suzuki\nmodel: Ciaz ZXI\nyear: 2014\nkm: 66000\nprice: 450000\ncolor: Black\ninterior: Beige\nvin: MA3ERLF1S00123456'));
    a.stop();
    await a.processBatch(sender);
    expect(created).toHaveLength(0);
    expect(replies[0]).toContain('*Already listed*');
  });

  it('cancel drops the car', async () => {
    const a = new CarAutomation(cfg(), store, deps({ details: {}, carPhotoIndexes: [] }));
    await a.onMessage(event('p1', 'image', '📎 Image received'));
    expect(await a.onMessage(event('t1', 'text', 'cancel'))).toBe('cancelled');
    expect(await store.lrange(keys.batch(BOT, DEALER))).toEqual([]);
    a.stop();
  });

  it('a lost Dealersip login keeps the batch and posts it after a new login', async () => {
    await store.del(keys.session);
    const alert = vi.fn(async () => {});
    const a = new CarAutomation(cfg({ alertTo: '919999999999' }), store, deps({ details: {}, carPhotoIndexes: [] }, { alert }));
    await a.onMessage(event('t1', 'text', 'make: Maruti Suzuki\nmodel: Ciaz ZXI\nyear: 2014\nkm: 66000\nprice: 450000\ncolor: Black\ninterior: Beige\nvin: MA3ERLF1S00123457'));
    a.stop();
    await a.processBatch(sender);
    expect(created).toHaveLength(0);
    expect(await store.smembers(keys.waiting)).toEqual([`${BOT}|${DEALER}|lead1`]);
    expect(alert).toHaveBeenCalled();

    expect((await a.setSession('bad')).ok).toBe(false);
    const ok = await a.setSession('good');
    expect(ok).toMatchObject({ ok: true, requeued: 1 });
    a.stop();
    await a.processBatch(sender);
    expect(created).toHaveLength(1);
  });
});

// ── Dealersip keep-alive ────────────────────────────────────────────────────────────────

describe('keepAlive', () => {
  // Fake Dealersip: the short session "old" has ended; the "keep me signed in" cookie (KEEP)
  // logs back in when a page is opened and a new session cookie is issued.
  function fakeDealersip(): typeof fetch {
    return (async (url: string, init: RequestInit) => {
      const cookie = new Headers(init.headers).get('Cookie') ?? '';
      const loggedIn = cookie.includes('ASP.NET_SessionId=new');
      if (String(url).includes('/home/ka')) {
        return loggedIn ? new Response('ok', { status: 200 }) : new Response('', { status: 302, headers: { location: '/Login' } });
      }
      if (cookie.includes('KEEP=1')) {
        const res = new Response('dashboard', { status: 200 });
        (res.headers as any).getSetCookie = () => ['ASP.NET_SessionId=new; path=/; HttpOnly'];
        return res;
      }
      return new Response('', { status: 302, headers: { location: '/Login' } });
    }) as unknown as typeof fetch;
  }

  it('logs back in with the "keep me signed in" cookie and returns the new session cookie', async () => {
    const r = await keepAlive('https://dealersip.test', 'ASP.NET_SessionId=old; KEEP=1', fakeDealersip());
    expect(r.ok).toBe(true);
    expect(r.cookie).toContain('ASP.NET_SessionId=new');
    expect(r.cookie).toContain('KEEP=1');
  });

  it('reports logged out without the long cookie', async () => {
    const r = await keepAlive('https://dealersip.test', 'ASP.NET_SessionId=old', fakeDealersip());
    expect(r).toEqual({ ok: false, cookie: 'ASP.NET_SessionId=old' });
  });

  it('the service stores the refreshed cookie', async () => {
    const store = new MemoryStore();
    await store.set(keys.session, 'ASP.NET_SessionId=old; KEEP=1');
    const a = new CarAutomation(cfg(), store, {
      keepAlive: async () => ({ ok: true, cookie: 'ASP.NET_SessionId=new; KEEP=1' }),
      alert: async () => {},
    } as unknown as Deps);
    expect(await a.keepAliveTick()).toBe(true);
    expect(await store.get(keys.session)).toBe('ASP.NET_SessionId=new; KEEP=1');
  });
});

// ── One-tap login link ──────────────────────────────────────────────────────────────────

describe('remote login', () => {
  function fakeRes() {
    const r: any = { status: 0, body: '', headers: {} };
    r.writeHead = (s: number, h: any) => { r.status = s; r.headers = h ?? {}; return r; };
    r.end = (b?: any) => { r.body = b === undefined ? '' : String(b); };
    return r;
  }
  const req = (method = 'GET') => ({ method }) as any;

  it('link -> phone page -> taps and typing reach the browser -> login saved -> link dead', async () => {
    const events: string[] = [];
    let loggedIn = false;
    const saved: string[] = [];
    const rl = new RemoteLogin({
      baseUrl: 'https://dealersip.test',
      publicUrl: 'https://automation.test/',
      saveSession: async (c) => { saved.push(c); return true; },
      openBrowser: async () => ({
        screenshot: async () => Buffer.from('jpeg'),
        tap: async (x: number, y: number) => { events.push(`tap ${x},${y}`); },
        type: async (t: string) => { events.push(`type ${t.length} chars`); },
        press: async (k: string) => { events.push(`key ${k}`); if (k === 'Enter') loggedIn = true; },
        loggedInCookies: async () => (loggedIn ? 'ASP.NET_SessionId=fresh' : null),
        close: async () => { events.push('closed'); },
      }),
    });
    const link = rl.createLink();
    expect(link).toMatch(/^https:\/\/automation\.test\/login\/[A-Za-z0-9_-]{20,}$/);
    const path = new URL(link).pathname;

    const page = fakeRes();
    expect(await rl.handle(req(), page, path, async () => '')).toBe(true);
    expect(page.status).toBe(200);
    expect(page.body).toContain('Dealersip login');

    const shot = fakeRes();
    await rl.handle(req(), shot, `${path}/screen.jpg`, async () => '');
    expect(shot.headers['Content-Type']).toBe('image/jpeg');

    await rl.handle(req('POST'), fakeRes(), `${path}/tap`, async () => '{"x":100,"y":200}');
    await rl.handle(req('POST'), fakeRes(), `${path}/key`, async () => '{"text":"secret-password"}');
    await rl.handle(req('POST'), fakeRes(), `${path}/key`, async () => '{"key":"Enter"}');
    expect(events).toEqual(['tap 100,200', 'type 15 chars', 'key Enter']);

    await (rl as any).check(); // the once-a-second check
    expect(saved).toEqual(['ASP.NET_SessionId=fresh']);
    expect(events).toContain('closed');

    const status = fakeRes();
    await rl.handle(req(), status, `${path}/status`, async () => '');
    expect(JSON.parse(status.body).state).toBe('done');
    const again = fakeRes();
    await rl.handle(req(), again, path, async () => '');
    expect(again.status).toBe(410); // used once
  });

  it('a wrong or expired token gets nothing', async () => {
    let now = 0;
    const rl = new RemoteLogin({ baseUrl: 'x', publicUrl: 'https://a.test', saveSession: async () => true, now: () => now, openBrowser: async () => { throw new Error('must not open'); } });
    const path = new URL(rl.createLink()).pathname;
    const wrong = fakeRes();
    await rl.handle(req(), wrong, '/login/AAAAAAAAAAAAAAAAAAAAAAAA', async () => '');
    expect(wrong.status).toBe(410);
    now = 25 * 3600_000;
    const late = fakeRes();
    await rl.handle(req(), late, path, async () => '');
    expect(late.status).toBe(410);
  });

  it('the login-expired alert carries the link', async () => {
    const store = new MemoryStore();
    await store.set(keys.session, 'ASP.NET_SessionId=old');
    const alerts: string[] = [];
    const a = new CarAutomation(cfg({ alertTo: '919999999999' }), store, {
      keepAlive: async () => false,
      alert: async (t: string) => { alerts.push(t); },
      loginLink: () => 'https://automation.test/login/abc',
    } as unknown as Deps);
    await a.keepAliveTick();
    expect(alerts[0]).toContain('*Dealersip login needed*');
    expect(alerts[0]).toContain('https://automation.test/login/abc');
  });
});

// ── RC lookup ───────────────────────────────────────────────────────────────────────────

const RC_SAMPLE = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'dealersip-rc-sample.json'), 'utf8'));

describe('rc', () => {
  it('chooses the plate from several photo readings', () => {
    // Real Ertiga test 2026-11-28: 5 photos read MH08AN5571, one misread N as W.
    expect(choosePlate(['MH08AN5571', 'MH08AN5571', 'MH08AW5571', 'MH08AN5571', 'MH08AN5571', 'MH08AN5571'])).toBe('MH08AN5571');
    expect(choosePlate(['MH08AN5571'])).toBe('MH08AN5571');
    expect(choosePlate(['MH08AN5571', 'MH08AW5571'])).toBe('MH08AN5571'); // one character apart: a misread
    expect(choosePlate(['MH08AN5571', 'MH31CD1234'])).toBeNull();         // another car, no majority
    expect(choosePlate(['MH08AN5571', 'MH08AN5571', 'MH31CD1234'])).toBe('MH08AN5571');
    expect(choosePlate([])).toBeNull();
  });

  it('normalizes RC numbers and finds them in text', () => {
    expect(normalizeRc('mh 12 ab 1234')).toBe('MH12AB1234');
    expect(normalizeRc('MH-12-AB-1234')).toBe('MH12AB1234');
    expect(normalizeRc('22 BH 1234 AA')).toBe('22BH1234AA');
    expect(normalizeRc('Call 9000000000')).toBeNull();
    expect(normalizeRc('XX12AB1234')).toBeNull();
    expect(findRcInText([`TATA HARRIER
2023 MODEL
RC MH31FA1234`])).toBe('MH31FA1234');
  });

  it('keeps car fields from a Dealersip RC response and drops personal data', () => {
    const info = parseRcResponse('MH12AB1234', RC_SAMPLE);
    expect(info).toMatchObject({ found: true, vin: 'MA3TESTVIN0000001', fuel: 'Petrol', year: 2019, trimId: 394, trimName: 'Maruti Suzuki Baleno DELTA', color: 'Pearl Arctic White' });
    expect(JSON.stringify(info)).not.toMatch(/owner_name|address|mobile|father/i);
    expect(rcDetails(info)).toMatchObject({ make: 'Maruti Suzuki', model: 'Baleno DELTA', vin: 'MA3TESTVIN0000001', registration: 'MH12AB1234' });
    expect(makeFromTrim('Maruti Suzuki Baleno DELTA', 'MARUTI SUZUKI INDIA LTD')).toBe('Maruti Suzuki');
    expect(parseRcResponse('MH12AB1234', { status: 'error', message: 'Invalid RC' })).toMatchObject({ found: false, error: 'Invalid RC' });
    // masked chassis numbers are not used as a VIN
    const masked = JSON.parse(JSON.stringify(RC_SAMPLE)); masked.message.vehicle_chasi_number = 'MA3TESTVIN00*****';
    expect(parseRcResponse('MH12AB1234', masked).vin).toBeUndefined();
  });
});

// ── Conversation: one question at a time, options to tap ────────────────────────────────

describe('parseClient', () => {
  it('takes name and number in any order, and nothing without a full number', () => {
    expect(parseClient('9172003735')).toBe('9172003735');
    expect(parseClient('Ramesh 9172003735')).toBe('Ramesh 9172003735');
    expect(parseClient('9172003735, Ramesh Patil')).toBe('Ramesh Patil 9172003735');
    expect(parseClient('client: Ramesh - 91720-03735')).toBe('Ramesh 9172003735');
    expect(parseClient('Ramesh')).toBeNull();
    expect(parseClient('Ramesh 12345')).toBeNull();
    expect(parseClient('price: 1850000000')).toBeNull();
    expect(parseClient('Swift 2019 white 45000 km price 5 lakh owner first call 9172003735 today')).toBeNull();
  });
});

describe('conversation answers', () => {
  const ask = (field: any) => questionFor(field).ask;

  it('reads taps, numbers and plain answers for the open question', () => {
    expect(tappedChoice('[Button Clicked: car_post | Post now]')).toBe('car_post');
    expect(interpretAnswer(ask('kilometers'), '54000')).toMatchObject({ consumed: true, details: { kilometers: 54000 } });
    expect(interpretAnswer(ask('kilometers'), '54k km')).toMatchObject({ consumed: true, details: { kilometers: 54000 } });
    expect(interpretAnswer(ask('price'), '7.85 lakh')).toMatchObject({ consumed: true, details: { price: 785000 } });
    expect(interpretAnswer(ask('price'), 'Rs 3,50,000/-')).toMatchObject({ consumed: true, details: { price: 350000 } });
    expect(interpretAnswer(ask('year'), '2019')).toMatchObject({ consumed: true, details: { year: 2019 } });
    expect(interpretAnswer(ask('interiorColor'), '2')).toMatchObject({ consumed: true, details: { interiorColor: 'Beige' } });
    expect(interpretAnswer(ask('interiorColor'), '[Button Clicked: car_interior_black | Black]')).toMatchObject({ details: { interiorColor: 'Black' } });
    expect(interpretAnswer(ask('exteriorColor'), 'pearl white')).toMatchObject({ details: { exteriorColor: 'Pearl White' } });
    expect(interpretAnswer(ask('vin'), 'MA3EWB22SGJ236452')).toMatchObject({ details: { vin: 'MA3EWB22SGJ236452' } });
    expect(interpretAnswer(ask('vin'), 'mh 08 an 5571')).toMatchObject({ details: { registration: 'MH08AN5571' } });
    const confirm = { field: 'confirm' as const, choices: [
      { id: 'car_web', title: 'Website only' }, { id: 'car_all', title: 'Website + Facebook + Instagram' }, { id: 'car_cancel', title: 'Cancel' },
    ] };
    expect(interpretAnswer(confirm, 'haan')).toMatchObject({ action: 'post' });
    expect(interpretAnswer(confirm, '1')).toMatchObject({ action: 'post', channels: { facebook: false, instagram: false } });
    expect(interpretAnswer(confirm, '2')).toMatchObject({ action: 'post', channels: { facebook: true, instagram: true } });
    expect(interpretAnswer(confirm, '3')).toMatchObject({ action: 'cancel' });
    expect(interpretAnswer(confirm, 'change')).toMatchObject({ action: 'change' });
    expect(interpretAnswer(confirm, '[Button Clicked: car_cancel | Cancel]')).toMatchObject({ action: 'cancel' });
  });

  it('does not take other messages as answers', () => {
    expect(interpretAnswer(ask('kilometers'), 'price: 450000').consumed).toBe(false); // names its own field
    expect(interpretAnswer(ask('kilometers'), 'the car is very clean, single owner').consumed).toBe(false);
    expect(interpretAnswer(ask('price'), 'call me').consumed).toBe(false);
    expect(interpretAnswer(ask('model'), 'TATA HARRIER\nDARK EDITION\n2023 MODEL').consumed).toBe(false); // a full description
    expect(interpretAnswer(null, '54000').consumed).toBe(false); // nothing was asked
    expect(interpretAnswer({ field: 'confirm', choices: [] }, 'what is the price on the site?').consumed).toBe(false);
  });

  it('found in the button test: "54k" is no model, old taps mean nothing, Cancel always works', () => {
    expect(interpretAnswer(ask('model'), '54k').consumed).toBe(false);
    expect(interpretAnswer(ask('model'), '7.5 lakh').consumed).toBe(false);
    expect(interpretAnswer(ask('model'), 'Fortuner 4x4')).toMatchObject({ consumed: true, details: { model: 'Fortuner 4x4' } });
    const stale = interpretAnswer(ask('model'), '[Button Clicked: car_post | Post now]');
    expect(stale).toEqual({ consumed: true });
    expect(interpretAnswer(ask('kilometers'), '[Button Clicked: car_cancel | Cancel]')).toMatchObject({ action: 'cancel' });
  });
});

describe('conversation flow', () => {
  let store: MemoryStore;
  let sent: Array<{ text: string; choices: string[] }>;
  let created: Array<Record<string, any>>;
  let reads: number;
  const sender: Sender = { botPhoneId: BOT, from: DEALER, leadId: 'lead1' };
  const vision = { details: { make: 'Maruti Suzuki', model: 'Ciaz ZXI', year: 2014, exteriorColor: 'Black' }, carPhotoIndexes: [0], detailCardIndexes: [] };

  function make(extra: Partial<Config> = {}, more: Partial<Deps> = {}): CarAutomation {
    return new CarAutomation(cfg({ confirmBeforePost: true, ...extra }), store, {
      download: async () => ({ bytes: new Uint8Array([1]), mimeType: 'image/jpeg' }),
      read: (async () => { reads++; return vision; }) as unknown as Deps['read'],
      openDealersip: () => ({}) as any,
      loadForm: async () => FORM_HTML,
      create: (async (_s: unknown, _c: unknown, input: any) => { created.push(input); return 601; }) as unknown as Deps['create'],
      upload: (async () => {}) as unknown as Deps['upload'],
      lookupRc: (async (_s: unknown, rc: string) => ({ rc, found: false, error: 'RC not found' })) as unknown as Deps['lookupRc'],
      keepAlive: async () => true,
      reply: async (_s, text) => { sent.push({ text, choices: [] }); },
      ask: async (_s, text, choices) => { sent.push({ text, choices: choices.map((c) => c.id) }); },
      alert: async () => {},
      now: () => Date.parse('2026-11-28T08:00:00Z'),
      ...more,
    });
  }
  const last = () => sent[sent.length - 1];
  async function say(a: CarAutomation, id: string, text: string, type = 'text') {
    await a.onMessage(event(id, type, text));
    a.stop();
    await a.processBatch(sender);
  }

  beforeEach(async () => {
    store = new MemoryStore();
    await store.set(keys.session, 'ASP.NET_SessionId=good');
    sent = []; created = []; reads = 0;
  });

  it('photo + text -> one message for price and km -> interior (tap) -> summary -> "1" posts', async () => {
    const a = make();
    await a.onMessage(event('f1', 'image', '📎 Image received'));
    await say(a, 'f2', 'Ciaz 2014 black\nvin: MA3ERLF1S00424242');
    expect(last().text).toContain('• Price\n• Kilometres\n• Interior colour');
    expect(reads).toBe(1);

    await say(a, 'f3', '4.5 lakh, 66000 km');
    expect(last().text).toContain('*Interior colour?*');
    expect(last().choices).toEqual(['car_interior_black', 'car_interior_beige', 'car_interior_grey', 'car_other']);
    await say(a, 'f5', '[Button Clicked: car_interior_beige | Beige]', 'interactive');

    expect(last().text).toContain('*Ready to post*');
    expect(last().text).toContain('*Price:* Rs 4,50,000');
    expect(last().text).toContain('*Kilometres:* 66,000 km');
    expect(last().text).toContain('*Interior:* Beige');
    expect(last().choices).toEqual(['car_web', 'car_all', 'car_cancel']);
    expect(created).toHaveLength(0); // nothing posted before the dealer says so

    await say(a, 'f6', '2');
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ trimId: 854, details: { price: 450000, kilometers: 66000, interiorColor: 'Beige', vin: 'MA3ERLF1S00424242' } });
    expect(last().text).toContain('*Car listed on the website*');
    expect(reads).toBe(2); // the car, and the one reply with price and km; taps need no AI
  });

  it('a whole car typed with mistakes, then a price put right at the summary, posts the right values', async () => {
    const a = make();
    await a.onMessage(event('t1', 'image', '📎 Image received'));
    await say(a, 't2', 'Ciaz 2014 black\nvin: MA3ERLF1S00515151');
    await say(a, 't3', '4,5 lak 66000 kn');
    expect(last().text).toContain('*Interior colour?*');
    await say(a, 't4', 'biege');
    expect(last().text).toContain('*Price:* Rs 4,50,000');
    expect(last().text).toContain('*Kilometres:* 66,000 km');
    expect(last().text).toContain('*Interior:* Beige');
    await say(a, 't5', 'sorry price 4 lakh 20 thousand');
    expect(last().text).toContain('*Price:* Rs 4,20,000');
    expect(created).toHaveLength(0);
    await say(a, 't6', 'yes sir');
    expect(created[0]).toMatchObject({ details: { price: 420000, kilometers: 66000, interiorColor: 'Beige' } });
  });

  it('a photo with a badly typed caption: the summary shows the Dealersip car name', async () => {
    const misread = { details: { make: 'maruti suzuki', model: 'caiz zxi', year: 2014, exteriorColor: 'Black' }, carPhotoIndexes: [0], detailCardIndexes: [] };
    const a = make({}, { read: (async () => misread) as unknown as Deps['read'] });
    await a.onMessage(event('c1', 'image', 'maruthi caiz zxi 2014 blak 4,5 lak 66000 kn'));
    await say(a, 'c2', 'vin: MA3ERLF1S00525252\ninterior: beige');
    expect(last().text).toContain('*Car:* Maruti Suzuki Ciaz ZXI BSIV');
    expect(last().text).toContain('*Price:* Rs 4,50,000');
    expect(last().text).toContain('*Kilometres:* 66,000 km');
  });

  it('a model Dealersip does not have: "Other", type it, and it is posted under that name, not asked again', async () => {
    const unknown = { details: { make: 'Mahindra', model: 'Thar Roxx', year: 2024, exteriorColor: 'Black' }, carPhotoIndexes: [0], detailCardIndexes: [] };
    const a = make({ askClient: true }, { read: (async () => unknown) as unknown as Deps['read'] });
    await a.onMessage(event('o1', 'image', '📎 Image received'));
    await say(a, 'o2', 'price: 15 lakh\nkm: 9000\ninterior: black');
    expect(last().text).toContain('choose *Other* and type it');
    await say(a, 'o3', '[Button Clicked: car_other | Other]', 'interactive');
    expect(last().text).toContain('*Type the make, model and variant*');
    await say(a, 'o4', 'Mahindra Thar Roxx');
    expect(last().text).toContain('is not in the Dealersip model list.\nIt goes to Facebook and Instagram');
    expect(last().text).toContain('*Client details?*');
    expect(last().text).not.toContain('Send the RC number');
    await say(a, 'o5', '2');
    expect(last().text).toContain('*Not listed on the website* (model not in the Dealersip list)');
    expect(created).toHaveLength(0);
  });

  it('client number: "1" then the number is stored on the car and shown in the completion, never posted', async () => {
    const a = make({ askClient: true });
    await a.onMessage(event('k1', 'image', '📎 Image received'));
    await say(a, 'k2', 'Ciaz 2014 black\nvin: MA3ERLF1S00454545\nprice: 4.5 lakh\nkm: 66000\ninterior: beige');
    expect(last().text).toContain('*Client details?*');
    expect(last().choices).toEqual(['car_client_add', 'car_client_skip']);
    expect(created).toHaveLength(0);
    await say(a, 'k3', '1');
    expect(last().text).toContain('*Type the client name and number*');
    await say(a, 'k4', '+91 91720 03735');
    expect(last().text).toContain('*Client:* 919172003735');
    expect(last().choices).toEqual(['car_web', 'car_all', 'car_cancel']);
    await say(a, 'k5', '1');
    expect(created[0]).toMatchObject({ client: '919172003735' });
    expect(last().text).toContain('*Client:* 919172003735');
    expect(last().text).not.toMatch(/#|Instagram caption/);
  });

  it('client number: "2" skips the step; nothing stored', async () => {
    const a = make({ askClient: true });
    await a.onMessage(event('s1', 'image', '📎 Image received'));
    await say(a, 's2', 'Ciaz 2014 black\nvin: MA3ERLF1S00464646\nprice: 4.5 lakh\nkm: 66000\ninterior: beige');
    await say(a, 's3', '2');
    expect(last().text).toContain('*Ready to post*');
    expect(last().text).not.toContain('*Client:*');
    await say(a, 's4', '1');
    expect(created[0].client).toBeUndefined();
  });

  it('client: name and number are stored together; "2" while typing continues without a client', async () => {
    const a = make({ askClient: true });
    await a.onMessage(event('g1', 'image', '📎 Image received'));
    await say(a, 'g2', 'Ciaz 2014 black\nvin: MA3ERLF1S00484848\nprice: 4.5 lakh\nkm: 66000\ninterior: beige');
    await say(a, 'g3', '1');
    await say(a, 'g4', 'Ramesh Patil +91 91720 03735');
    expect(last().text).toContain('*Client:* Ramesh Patil 919172003735');
    await say(a, 'g5', '1');
    expect(created[0]).toMatchObject({ client: 'Ramesh Patil 919172003735' });

    await a.onMessage(event('h1', 'image', '📎 Image received'));
    await say(a, 'h2', 'Ciaz 2014 black\nvin: MA3ERLF1S00494949\nprice: 4.5 lakh\nkm: 66000\ninterior: beige');
    await say(a, 'h3', '1');
    await say(a, 'h4', '2');
    expect(last().text).toContain('*Ready to post*');
    expect(last().text).not.toContain('*Client:*');
  });

  it('"no number" answers the open RC / VIN question; it is not ignored as nothing new', async () => {
    const a = make({ askClient: false });
    await a.onMessage(event('n1', 'image', '📎 Image received'));
    await say(a, 'n2', 'Ciaz 2014 black\nprice: 4.5 lakh\nkm: 66000\ninterior: beige');
    expect(last().text).toContain('*Send the RC number or the VIN*');
    await say(a, 'n3', 'no number');
    expect(last().text).not.toContain('*Send the RC number or the VIN*');
    // The website is impossible without RC or VIN: posted at once, nothing to choose.
    expect(last().choices).toEqual([]);
    expect(last().text).toContain('*Not listed on the website*');
  });

  it('uses the number plate as the VIN when the RC check finds none, and asks nothing', async () => {
    const down = async (_s: unknown, rc: string) => ({ rc, found: false, temporary: true, error: 'service down' });
    const a = make({ askClient: false }, { lookupRc: down as unknown as Deps['lookupRc'] });
    await a.onMessage(event('v1', 'image', '📎 Image received'));
    await say(a, 'v2', 'Ciaz 2014 black\nrc: MH49AC4222\nprice: 4.5 lakh\nkm: 66000\ninterior: beige');
    expect(last().text).toContain('*Ready to post*');
    expect(last().text).toContain('*VIN:* RCMH49AC4222 (number plate)');
    await say(a, 'v4', '2');
    expect(created).toHaveLength(1);
    expect(created[0].details).toMatchObject({ registration: 'MH49AC4222', vin: 'RCMH49AC4222' });
  });

  it('goes to the website also when the dealer adds "no vin" to a car with a number plate', async () => {
    const down = async (_s: unknown, rc: string) => ({ rc, found: false, temporary: true, error: 'service down' });
    const a = make({ askClient: false }, { lookupRc: down as unknown as Deps['lookupRc'] });
    await a.onMessage(event('s1', 'image', '📎 Image received'));
    await say(a, 's2', 'Ciaz 2014 black\nrc: MH49AC4333\nprice: 4.5 lakh\nkm: 66000\ninterior: beige\nno vin');
    expect(last().text).toContain('*VIN:* RCMH49AC4333 (number plate)');
  });

  it('a real VIN typed by the dealer or found by a later RC check replaces the number plate', async () => {
    let up = false;
    const lookup = async (_s: unknown, rc: string) => (up ? parseRcResponse(rc, RC_SAMPLE) : { rc, found: false, temporary: true, error: 'service down' });
    const held = async () => JSON.parse((await store.get(keys.pending(BOT, DEALER)))!).details.vin;
    const a = make({ askClient: false }, { lookupRc: lookup as unknown as Deps['lookupRc'] });
    await a.onMessage(event('q1', 'image', '📎 Image received'));
    await say(a, 'q2', 'model: Maruti Suzuki Baleno DELTA\nyear: 2019\nrc: MH12AB1234\nkm: 66000');
    expect(await held()).toBe('RCMH12AB1234');
    await say(a, 'q3', 'vin: MA3ERLF1S00313131');
    expect(await held()).toBe('MA3ERLF1S00313131');
    await store.del(keys.pending(BOT, DEALER));
    await a.onMessage(event('q4', 'image', '📎 Image received'));
    await say(a, 'q5', 'model: Maruti Suzuki Baleno DELTA\nyear: 2019\nrc: MH12AB1234\nkm: 66000');
    expect(await held()).toBe('RCMH12AB1234');
    up = true;
    await store.del(keys.rc('MH12AB1234')); // the failed check is kept for two minutes
    await say(a, 'q6', 'km: 67000');
    expect(await held()).toBe('MA3TESTVIN0000001');
  });

  it('tells the dealer why the website refused a car', async () => {
    const create = async () => { throw new DealersipError('Dealersip rejected the listing: VIN is required'); };
    const a = make({ askClient: false }, { create: create as unknown as Deps['create'] });
    await a.onMessage(event('x1', 'image', '📎 Image received'));
    await say(a, 'x2', 'Ciaz 2014 black\nprice: 4.5 lakh\nkm: 66000\ninterior: beige\nvin: MA3ERLF1S00323232');
    await say(a, 'x3', '2');
    expect(last().text).toContain('The website said: VIN is required');
  });

  it('the RC warning is said once and posting is announced', async () => {
    let up = false;
    const lookup = async (_s: unknown, rc: string) => (up
      ? parseRcResponse(rc, RC_SAMPLE)
      : { rc, found: false, temporary: true, error: 'service down' });
    const a = make({ askClient: false }, { lookupRc: lookup as unknown as Deps['lookupRc'] });
    await a.onMessage(event('w1', 'image', '📎 Image received'));
    await say(a, 'w2', 'Ciaz 2014 black\nrc: MH12AB1234\nvin: MA3ERLF1S00343434\nprice: 4.5 lakh\nkm: 66000');
    expect(last().text).toContain('*RC check not available right now*');
    await say(a, 'w3', 'interior: beige');
    expect(last().text).toContain('Ready to post');
    expect(last().text).not.toContain('*RC check not available right now*');
    up = true;
    await say(a, 'w4', '2');
    const posting = sent.findIndex((m) => m.text.startsWith('*Posting your car now.*'));
    expect(posting).toBeGreaterThan(-1);
    expect(created).toHaveLength(1);
  });

  it('a model the dealer chose is not replaced when the RC check works later', async () => {
    let up = false;
    const lookup = async (_s: unknown, rc: string) => (up
      ? parseRcResponse(rc, RC_SAMPLE)
      : { rc, found: false, temporary: true, error: 'service down' });
    const a = make({ askClient: false }, { lookupRc: lookup as unknown as Deps['lookupRc'] });
    await a.onMessage(event('m1', 'image', '📎 Image received'));
    await say(a, 'm2', 'rc: MH12AB1234\nvin: MA3ERLF1S00353535\nmodel: Maruti Suzuki Baleno DELTA (CVT)\nyear: 2019\ncolor: Black\nprice: 4.5 lakh\nkm: 66000\ninterior: beige');
    expect(last().choices[2]).toBe('car_trim_362');
    await say(a, 'm3', '3'); // after the own name, the dealer picks a model while the RC service is down
    up = true;
    await store.del(keys.rc('MH12AB1234')); // the 2 minutes have passed
    await say(a, 'm4', '2');
    expect(created).toHaveLength(1);
    expect(created[0].trimId).toBe(362); // not RC_SAMPLE's 394
  });

  it('a car without RC or VIN: told it is posted after the client step, and can be cancelled there', async () => {
    const a = make({ askClient: true });
    await a.onMessage(event('q1', 'image', '📎 Image received'));
    await say(a, 'q2', 'Ciaz 2014 black\nprice: 4.5 lakh\nkm: 66000\ninterior: beige');
    await say(a, 'q3', 'no number');
    expect(last().text).toContain('After this the car is posted on Facebook and Instagram');
    await say(a, 'q4', 'cancel');
    expect(created).toEqual([]);
    expect(last().text).toContain('*Cancelled*');
  });

  it('a car without VIN is posted right after the client step', async () => {
    const a = make({ askClient: true });
    await a.onMessage(event('r1', 'image', '📎 Image received'));
    await say(a, 'r2', 'Ciaz 2014 black\nprice: 4.5 lakh\nkm: 66000\ninterior: beige');
    await say(a, 'r3', 'no number');
    await say(a, 'r4', '2');
    expect(last().text).toContain('*Not listed on the website*');
    expect(sent.map((m) => m.text).join('\n')).not.toContain('Where do you want to post');
  });

  const ALTO_TRIMS = [
    { id: 501, name: 'Maruti Suzuki Alto 800 VXI' },
    { id: 502, name: 'Maruti Suzuki Alto 800 LXI' },
    { id: 503, name: 'Maruti Suzuki 800 AC' },
    { id: 504, name: 'Maruti Suzuki Swift VXI' },
    { id: 505, name: 'Maruti Suzuki Swift Dzire VXI' },
    { id: 506, name: 'Maruti Suzuki Dzire VXI' },
  ];
  const ALTO_FORM = `<input name="__RequestVerificationToken" type="hidden" value="t" /><select name="intTrimID">${ALTO_TRIMS.map((t) => `<option value="${t.id}">${t.name}</option>`).join('')}</select>`;
  const photo = (model: string, index = 0) => ({ source: 'photo' as const, index, details: { make: 'Maruti Suzuki', model } });
  const typed = (model: string) => ({ source: 'text' as const, details: { model } });

  it('photos of one Alto whose "VXI" badge was read as a model are one car', async () => {
    const seen = {
      details: { make: 'Maruti Suzuki', model: 'VXI' }, carPhotoIndexes: [0, 1], detailCardIndexes: [],
      parts: [photo('Alto 800', 0), photo('VXI', 1), { source: 'text', details: {} }],
    };
    const a = make({ askClient: false }, { loadForm: async () => ALTO_FORM, read: (async () => seen) as unknown as Deps['read'] });
    await a.onMessage(event('v1', 'image', '📎 Image received'));
    await a.onMessage(event('v2', 'image', '📎 Image received'));
    await say(a, 'v3', 'done');
    expect(last().text).not.toContain('Two different cars');
    expect(last().text).toContain('2 photos');
  });

  // One Venue was refused twice because a photo was read as an Exter.
  const VENUE_TRIMS = [{ id: 601, name: 'Hyundai Venue SX' }, { id: 602, name: 'Hyundai Exter SX' }, { id: 603, name: 'Kia SONET D1.5 6MT HTK(O)' }, { id: 604, name: 'Kia SELTOS D1.5 6AT HTX' }, { id: 605, name: 'Mercedes-Benz AMG GT S' }];
  const VENUE_FORM = `<input name="__RequestVerificationToken" type="hidden" value="t" /><select name="intTrimID">${VENUE_TRIMS.map((t) => `<option value="${t.id}">${t.name}</option>`).join('')}</select>`;
  const VENUE_TEXT = 'Car name - Hyundai Venue\nCAR MODEL - SX\nYEAR - 2021\nKM - 72,000\nColour - Silver\nInterior - Black\nVIN - MALFC81DLMM123456\nPrice - 750000';
  const venueRead = {
    details: { make: 'Kia', model: 'Seltos' }, carPhotoIndexes: [0, 1], detailCardIndexes: [],
    parts: [{ source: 'photo', index: 0, details: { make: 'Kia', model: 'Seltos' } }, { source: 'photo', index: 1, details: {} }, { source: 'text', details: {} }],
  };
  let clock = 0;
  const venueOpen = () => venue();
  const venue = async () => {
    const read = vi.fn(async () => venueRead);
    clock = Date.parse('2026-11-28T08:00:00Z');
    const a = make({ askClient: false }, { loadForm: async () => VENUE_FORM, read: read as unknown as Deps['read'], now: () => clock });
    await a.onMessage(event('w1', 'image', '📎 Image received'));
    await a.onMessage(event('w2', 'image', '📎 Image received'));
    await say(a, 'w3', VENUE_TEXT);
    expect(last().text).toContain('*Which car is this?*');
    expect(last().text).toMatch(/I see two names: Hyundai Venue and Kia Seltos/); // the typed name first
    expect(last().choices).toEqual(['car_which_0', 'car_which_1', 'car_cancel']);
    return { a, read };
  };

  it.each(['1', 'same car', 'venue', 'yes'])('two names in one batch: "%s" keeps the photos and goes on with that car', async (answer) => {
    const { a, read } = await venue();
    await say(a, 'w4', answer);
    expect(read).toHaveBeenCalledTimes(1); // nothing is read or sent again
    expect(last().text).toContain('*Car:* Hyundai Venue SX');
    expect(last().text).toContain('*Photos:* 2');
    await say(a, 'w5', '2');
    expect(created).toHaveLength(1);
    expect(created[0].details).toMatchObject({ year: 2021, kilometers: 72000, price: 750000 });
  });

  // "Which car is this?" was asked for many cars only because a photo was read as a sister model.
  let offered: string[] = [];
  const batch = async (texts: string[], photos: Array<{ make?: string; model?: string }>, textDetails: object = {}, form = VENUE_FORM) => {
    const read = vi.fn(async () => ({
      details: Object.assign({}, ...photos, textDetails), carPhotoIndexes: photos.map((_, i) => i), detailCardIndexes: [],
      parts: [...photos.map((details, index) => ({ source: 'photo', index, details })), { source: 'text', details: textDetails }],
    }));
    offered = [];
    const a = make({ askClient: false }, {
      loadForm: async () => form, read: read as unknown as Deps['read'],
      ask: async (_s, text, choices) => { offered.push(...choices.map((c) => c.description ?? c.title)); sent.push({ text, choices: choices.map((c) => c.id) }); },
    });
    for (let i = 0; i < photos.length; i++) await a.onMessage(event(`b${i}`, 'image', '📎 Image received'));
    for (const [i, t] of texts.entries()) await say(a, `bt${i}`, t);
    return { a, read };
  };

  it('a photo read as a sister model of the typed car asks nothing: the typed name is used', async () => {
    await batch([VENUE_TEXT], [{ make: 'Hyundai', model: 'Exter' }, {}]);
    expect(sent.map((m) => m.text).join('\n')).not.toContain('Which car is this?');
    expect(last().text).toContain('*Car:* Hyundai Venue SX');
    expect(last().text).toContain('*Photos:* 2');
  });

  it('one photo read as another make, more photos with the typed make: no question, that photo is left out', async () => {
    await batch([VENUE_TEXT], [{ make: 'Hyundai' }, { make: 'Kia', model: 'Seltos' }, { make: 'Hyundai' }]);
    expect(last().text).toContain('*Car:* Hyundai Venue SX');
    expect(last().text).toContain('*Photos:* 2');
    expect(last().text).toContain('not used');
  });

  it('details sent while "Which car is this?" is open are kept', async () => {
    const { a, read } = await venueOpen();
    read.mockResolvedValueOnce({ details: {}, carPhotoIndexes: [], detailCardIndexes: [], parts: [{ source: 'text', details: { price: 290000 } }] } as never);
    await say(a, 'k1', 'Venue sx model. 2013 km 78 000 second owner colour white price 290000');
    await say(a, 'k2', 'MH12KT5970');
    await say(a, 'k3', '1');
    expect(last().text).toContain('*Year:* 2013');
    expect(last().text).toContain('*Kilometres:* 78,000 km');
    expect(last().text).toContain('*Price:* Rs 2,90,000');
    expect(last().text).toContain('*RC:* MH12KT5970');
  });

  it('what the AI leaves out of a typed message is filled in', async () => {
    await batch(['Venue SX,\n2025, JUN,\nDIESEL,\n1st OWNER,\n32,000 KM,\nprice 21 lakh'], [{ make: 'Hyundai' }], { make: 'Hyundai', model: 'Venue SX', exteriorColor: 'White', interiorColor: 'Black' });
    expect(last().text).toContain('2025 Hyundai Venue SX');
    expect(last().text).toContain('32,000 km');
    expect(last().text).not.toContain('Which year');
    expect(last().text).not.toContain('Send these in one message');
  });

  it('an insurance date is never taken as the year', async () => {
    await batch(['Venue SX\nprice 5 lakh\nInsurance valid till 12/06/2026\n32,000 km'], [{ make: 'Hyundai' }], { make: 'Hyundai', model: 'Venue SX', exteriorColor: 'White', interiorColor: 'Black' });
    expect(last().text).toContain('• Year');
  });

  it('a Maruti 800 is not taken for an Alto or a Zen', async () => {
    const form = ALTO_FORM.replace('Maruti Suzuki 800 AC', 'Maruti Suzuki Zen LXI');
    await batch(['Car name - Maruti Suzuki 800\nCAR MODEL - MPI BS III AC\nYEAR - 2014\nKM - 60000\nPrice - 90000\nColour - White\nInterior - Grey\nNumber - MH27AR8697'],
      [{ make: 'Maruti Suzuki', model: 'Alto' }, { make: 'Maruti Suzuki', model: 'Zen' }], {}, form);
    expect(last().text).not.toContain('Which car is this?');
    expect(last().choices[0]).toBe('car_own');
    expect(offered[0]).toContain('Maruti Suzuki 800');
  });

  it('a petrol car is not offered a diesel version', async () => {
    const names = ['Hyundai i20 ASTA', 'Hyundai i20 ASTA (DIESEL)', 'Hyundai i20 ASTA (O) DIESEL', 'Hyundai i20 ASTA TURBO'];
    const form = `<input name="__RequestVerificationToken" type="hidden" value="t" /><select name="intTrimID">${names.map((n, i) => `<option value="${700 + i}">${n}</option>`).join('')}</select>`;
    await batch(['model: Hyundai i20 Elite VTVT\nyear: 2014\nkm: 66000\nprice: 451000\ncolour: Brown\ninterior: Black\nfuel: Petrol\nrc: MH30AA4885'], [{}], {}, form);
    expect(offered.join('\n')).toContain('Hyundai i20 ASTA TURBO');
    expect(offered.join('\n')).not.toContain('DIESEL');
  });

  it('photos that were on the way when the question went out are kept without asking again', async () => {
    const { a } = await venueOpen();
    const before = sent.length;
    clock += 1_000;
    await a.onMessage(event('p1', 'image', '📎 Image received'));
    a.stop();
    await a.processBatch(sender);
    expect(sent.slice(before).map((m) => m.text).join('\n')).not.toContain('Which car is this?');
  });

  it('"done" sent before the question went out does not ask it twice', async () => {
    const { a } = await venueOpen();
    const before = sent.length;
    await a.onMessage(event('d1', 'text', 'D'));
    a.stop();
    await a.processBatch(sender, true, -1); // the "done" is older than the question
    expect(sent).toHaveLength(before);
  });

  it('two names in one batch: more photos are kept, unclear text is silent, "done" asks again, 3 drops', async () => {
    const { a } = await venue();
    const before = sent.length;
    await say(a, 'x1', 'what happened');
    expect(sent).toHaveLength(before);
    clock += 60_000;
    await a.onMessage(event('x2', 'image', '📎 Image received'));
    await say(a, 'x3', 'done');
    expect(last().text).toContain('*Which car is this?*');
    await say(a, 'x4', '3');
    expect(last().text).toContain('*Cancelled*');
    expect(created).toHaveLength(0);
  });

  const own = async (name: string, overrides: Partial<Deps> = {}) => {
    const typedCar = { details: {}, carPhotoIndexes: [0], detailCardIndexes: [], parts: [{ source: 'text', details: {} }] };
    const a = make({ askClient: false }, { loadForm: async () => VENUE_FORM, read: (async () => typedCar) as unknown as Deps['read'], ...overrides });
    await a.onMessage(event('o1', 'image', '📎 Image received'));
    await say(a, 'o2', `model: ${name}\nyear: 2021\nkm: 85300\nprice: 851000\ncolour: White\ninterior: Beige\nvin: MALFC81DLMM654321`);
    return a;
  };

  it('a model the website does not list: the first choice keeps the own name of the dealer, without the website', async () => {
    const rows: Array<{ car: string }> = [];
    const a = await own('Kia Sonet HTX', { stockRow: async (row) => { rows.push(row); } });
    expect(last().choices[0]).toBe('car_own');
    expect(last().text).toContain('The first choice keeps your name');
    await say(a, 'o3', '1');
    expect(created).toHaveLength(0);
    expect(sent.map((m) => m.text).join('\n')).toContain('*Not listed on the website*');
    await vi.waitFor(() => expect(rows[0]?.car).toBe('2021 Kia Sonet HTX'));
  });

  it('the closest website model is picked: posts and stock keep the own name of the dealer', async () => {
    const rows: Array<{ car: string }> = [];
    const a = await own('Kia Sonet HTX', { stockRow: async (row) => { rows.push(row); } });
    await say(a, 'o3', '2');
    expect(last().text).toContain('*Name on Facebook and Instagram:* Kia Sonet HTX');
    expect(last().text).toContain('*Name on the website:* Kia SONET D1.5 6MT HTK(O)');
    await say(a, 'o4', '2');
    expect(created).toHaveLength(1);
    await vi.waitFor(() => expect(rows[0]?.car).toBe('2021 Kia Sonet HTX'));
  });

  it('a name the list does have gets no own-name choice, and the list name is posted', () => {
    const list: TrimOption[] = [{ id: 1, name: 'Toyota Corolla LE' }, { id: 2, name: 'Toyota Corolla XLE' }, { id: 3, name: 'Mercedes-Benz AMG GT S' }, { id: 4, name: 'Kia SONET D1.5 6MT HTK(O)' }, { id: 5, name: 'Kia SELTOS HTX' }];
    expect(missingFromList('Toyota Corolla', list.slice(0, 2))).toBe(false);
    expect(missingFromList('Mercedes-Benz GLC', [list[2]])).toBe(true);
    expect(saysAnotherCar('Toyota Corolla', 'Toyota Corolla LE', list)).toBe(false);
    expect(saysAnotherCar('Mercedes-Benz GLC', 'Mercedes-Benz AMG GT S', list)).toBe(true);
    expect(saysAnotherCar('Kia Sonet HTX', 'Kia SONET D1.5 6MT HTK(O)', list)).toBe(true);
    expect(saysAnotherCar(undefined, 'Kia SELTOS HTX', list)).toBe(false);
    // "W4" came from a photo, not from the dealer: it is not part of their name.
    expect(nameAsTyped({ make: 'Mahindra', model: 'XUV500', variant: 'W4' }, ['Mahindra XUV500\n2017\n1st owner'])).toBe('Mahindra XUV500');
  });

  it('half a plate is never used as the VIN, and the whole plate sent after it goes on', async () => {
    const down = async (_s: unknown, rc: string) => ({ rc, found: false, temporary: true, error: 'service down' });
    for (const [n, stuck] of [['a', undefined], ['b', 'RCNOMH49']] as const) {
      const a = make({ askClient: false }, { lookupRc: down as unknown as Deps['lookupRc'] });
      await store.del(keys.pending(BOT, DEALER), keys.batch(BOT, DEALER));
      await a.onMessage(event(`h1${n}`, 'image', '📎 Image received'));
      await say(a, `h2${n}`, 'Ciaz 2014 black\nrc: MH49\nprice: 4.5 lakh\nkm: 66000\ninterior: beige');
      expect(last().text).toContain('*Send the RC number or the VIN*');
      const held = JSON.parse((await store.get(keys.pending(BOT, DEALER)))!);
      expect(held.details.vin).toBeUndefined();
      // A car that an earlier version left with the broken VIN goes on too.
      if (stuck) await store.set(keys.pending(BOT, DEALER), JSON.stringify({ ...held, details: { ...held.details, registration: 'MH49', vin: stuck } }));
      await say(a, `h3${n}`, 'RCMH49BR4925');
      expect(last().text).toContain('*Ready to post*');
      expect(last().text).toContain('*VIN:* RCMH49BR4925 (number plate)');
    }
  });

  it('a plate typed as the VIN is taken as the plate, in every way dealers write it', async () => {
    const down = async (_s: unknown, rc: string) => ({ rc, found: false, temporary: true, error: 'service down' });
    for (const typed of ['RCMH49AC4222', 'rc:MH49AC4222', 'MH49AC4222', 'RC MH 49 AC 4222', 'vin: MH49AC4222', 'VIN MH49AC4222']) {
      const a = make({ askClient: false }, { lookupRc: down as unknown as Deps['lookupRc'] });
      await store.del(keys.pending(BOT, DEALER), keys.batch(BOT, DEALER));
      await a.onMessage(event(`p1${typed}`, 'image', '📎 Image received'));
      await say(a, `p2${typed}`, 'Ciaz 2014 black\nprice: 4.5 lakh\nkm: 66000\ninterior: beige');
      expect(last().text).toContain('*Send the RC number or the VIN*');
      await say(a, `p3${typed}`, typed);
      expect([typed, last().text]).toEqual([typed, expect.stringContaining('*Ready to post*')]);
      expect(JSON.parse((await store.get(keys.pending(BOT, DEALER)))!).details).toMatchObject({ registration: 'MH49AC4222', vin: 'RCMH49AC4222' });
    }
    expect(created).toHaveLength(0);
    expect(['MH49AC4222', 'DL1C1234'].map(plateAsVin)).toEqual(['RCMH49AC4222', 'RCNODL1C1234']);
  });

  it('a real chassis number is still a VIN', () => {
    for (const vin of ['MA3ERLF1S00313131', 'MALFC81DLMM123456', 'MA3EYD81S00']) expect([vin, plateInVin(vin)]).toEqual([vin, null]);
    for (const plate of ['RCMH49AC4222', 'MH49AC4222', 'RC 22BH1234AA', 'VINMH31FR8937']) expect(plateInVin(plate)).toMatch(/^(MH|22BH)/);
  });

  it('"Required Hyundai venue" with no car open is Buy, not a new car', async () => {
    const ai: boolean[] = [];
    const a = make({ askClient: false }, { setAi: async (_s: Sender, on: boolean) => { ai.push(on); } });
    await say(a, 'b1', 'Required Hyundai venue');
    expect(last().text).toContain('*Buy a car is on.*');
    expect(last().text).toContain('example: Hyundai venue');
    expect(ai.at(-1)).toBe(true);
    const before = sent.length;
    await say(a, 'b2', 'Hyundai venue'); // the Wapkit AI answers now
    expect(sent).toHaveLength(before);
  });

  it('tells a wish for a car from a car to post', () => {
    for (const t of ['Required Hyundai venue', 'Required venue', 'venue chahiye', 'mala swift pahije', 'need automatic car']) expect([t, asksToBuy(t)]).toEqual([t, true]);
    for (const t of ['Hyundai venue 2021', 'model: venue\nprice: 5 lakh', 'done', '5 lakh, 54000 km', 'Hi', 'rc: MH12AB1234', 'Mahindra XUV500 2017 1st owner diesel insurance lapsed']) expect([t, asksToBuy(t)]).toEqual([t, false]);
  });

  it('tells a variant badge or a part of the name from a second car', () => {
    const cars = (...parts: Parameters<typeof carsInBatch>[0]) => carsInBatch(badgeAsVariant(parts, ALTO_TRIMS), ALTO_TRIMS).length;
    expect(cars(photo('Alto'), photo('VXI'))).toBe(0);
    expect(cars(photo('Alto'), typed('800 VXI'))).toBe(0);
    expect(cars(photo('Alto'), photo('Swift'))).toBe(2);
    expect(cars(photo('Swift'), typed('Dzire'))).toBe(2);
    expect(badgeAsVariant([photo('VXI')], ALTO_TRIMS)[0].details).toEqual({ make: 'Maruti Suzuki', variant: 'VXI' });
  });

  it('reads the dealer\'s "Car name - / CAR MODEL -" message', () => {
    const text = 'Car name - Maruti Suzuki Alto\n\nCAR MODEL - 800 VXI\n\nYEAR - 2018\n\nOWNER - 2ND OWNER\n\nInsur :- Lapsed\n\nKM - 51,380 (Original)\n\nFuel - Petrol\n\nNumber - mh34bf4623\n\nPrice - ₹2,50,000';
    expect(parseKeyValueText(text)).toEqual({
      model: 'Maruti Suzuki Alto 800 VXI', year: 2018, owners: '2ND OWNER', insurance: 'Lapsed',
      kilometers: 51380, fuel: 'Petrol', registration: 'mh34bf4623', price: 250000,
    });
  });

  it('does not repeat words written on both the car name and the model line', () => {
    expect(parseKeyValueText('Car name - Maruti Suzuki Alto\nCar model - Alto 800').model).toBe('Maruti Suzuki Alto 800');
  });

  it('"cancel" sent while the car is being read: nothing more is said about that car', async () => {
    let a!: CarAutomation;
    const read = async () => { await a.onMessage(event('k9', 'text', 'Cancel')); a.stop(); return vision; };
    a = make({ askClient: false }, { read: read as unknown as Deps['read'] });
    await a.onMessage(event('k1', 'image', '📎 Image received'));
    await say(a, 'k2', 'Ciaz 2014 black\nprice: 4.5 lakh');
    expect(last().text).toContain('*Cancelled*');
    expect(await store.get(keys.pending(BOT, DEALER))).toBeNull();
  });

  it('a car not on the website never says the website listing is done when social posting fails', async () => {
    const withMake = { askClient: false, make: { webhookUrl: 'https://hook.example/x', webhookUrlInstagram: '', apiKey: 'K' }, mediaBaseUrl: 'https://bot.example' };
    const a = make(withMake, { makePost: async () => { throw new Error('make down'); } });
    await a.onMessage(event('s1', 'image', '📎 Image received'));
    await say(a, 's2', 'Ciaz 2014 black\nprice: 4.5 lakh\nkm: 66000\ninterior: beige');
    await say(a, 's3', 'no number');
    expect(last().text).toMatch(/not sent this time/);
    expect(last().text).not.toMatch(/website listing is done/);
  });

  it('a car that is not on the website gives its own photos to the stock sheet', async () => {
    const rows: Array<{ stockNo: string; link?: string | null; photos: number }> = [];
    const a = make({ askClient: false }, { stockRow: async (row, photos = []) => { rows.push({ stockNo: row.stockNo, link: row.link, photos: photos.length }); } });
    await a.onMessage(event('o1', 'image', '📎 Image received'));
    await say(a, 'o2', 'Ciaz 2014 black\nprice: 4.5 lakh\nkm: 66000\ninterior: beige');
    await say(a, 'o3', 'no number');
    expect(created).toEqual([]);
    expect(rows).toEqual([{ stockNo: expect.stringMatching(/^NONUM/), link: null, photos: 1 }]);
  });

  it('"hi" shows Sell / Buy; 1 starts car posting, 2 gives the buy reply, hi shows the menu again', async () => {
    const a = make({ askClient: false });
    await say(a, 'm1', 'hi');
    expect(last().text).toContain('*1* Sell a car');
    expect(last().text).toContain('*2* Buy a car');
    await say(a, 'm2', '2');
    expect(last().text).toContain('*Buy a car*');
    const beforeText = last().text;
    await a.onMessage(event('m2b', 'text', 'Maruti Swift 2019')); // buy mode: bot silent, the Wapkit AI answers
    a.stop();
    expect(last().text).toBe(beforeText);
    await say(a, 'm3', 'hi');
    expect(last().text).toContain('*1* Sell a car');
    await say(a, 'm4', '1');
    expect(last().text).toContain('*Sell a car*');
    await a.onMessage(event('m5', 'image', '📎 Image received'));
    await say(a, 'm6', 'Ciaz 2014 black\nprice: 4.5 lakh\nkm: 66000\ninterior: beige\nvin: MA3ERLF1S00777777');
    expect(last().text).not.toContain('*1* Sell a car');
  });

  it('client: a non-number while typing asks again', async () => {
    const a = make({ askClient: true });
    await a.onMessage(event('n1', 'image', '📎 Image received'));
    await say(a, 'n2', 'Ciaz 2014 black\nvin: MA3ERLF1S00474747\nprice: 4.5 lakh\nkm: 66000\ninterior: beige');
    await say(a, 'n3', '1');
    await say(a, 'n4', 'ramesh bhai');
    expect(last().text).toContain('*Type the client name and number*');
    expect(created).toHaveLength(0);
  });

  it('one reply can carry everything, "no vin" included', async () => {
    const a = make({ askClient: false });
    await a.onMessage(event('e1', 'image', '📎 Image received'));
    await say(a, 'e2', 'Ciaz 2014 black\ninterior: beige');
    expect(last().text).toContain('VIN (or write *no vin*)');
    await say(a, 'e3', '4.5 lakh, 66000 km, no vin');
    expect(last().text).toContain('*Not listed on the website*');
  });

  it('an unreadable reply with numbers is asked again, an auto-reply with a phone number is not', async () => {
    const a = make();
    await a.onMessage(event('g1', 'image', '📎 Image received'));
    await say(a, 'g2', 'Ciaz 2014 black\nvin: MA3ERLF1S00484848\ninterior: beige');
    const before = sent.length;
    await say(a, 'g3', '440000 54000');
    expect(sent.length).toBe(before + 1);
    expect(last().text).toContain('*Send these in one message:*');
    await say(a, 'g4', 'Thanks! Call 9876543210');
    expect(sent.length).toBe(before + 1);
  });

  it('words about something else are not saved as the colour or the model', () => {
    const colour = { field: 'interiorColor' as const, choices: [] };
    expect(interpretAnswer(colour, 'no vin').consumed).toBe(false);
    expect(interpretAnswer(colour, 'second owner').consumed).toBe(false);
    expect(interpretAnswer(colour, 'Tan').consumed).toBe(true);
    expect(interpretAnswer({ field: 'model', choices: [] }, 'price 4 lakh').consumed).toBe(false);
    expect(interpretAnswer({ field: 'model', choices: [] }, 'Swift VXI').consumed).toBe(true);
  });

  it('Change -> Price -> new price -> summary again -> "haan" posts the corrected price', async () => {
    const a = make();
    await a.onMessage(event('c1', 'image', '📎 Image received'));
    await say(a, 'c2', 'Ciaz 2014 black\nkm: 66000\nprice: 4.5 lakh\ninterior: beige\nvin: MA3ERLF1S00434343');
    expect(last().text).toContain('*Ready to post*');
    await say(a, 'c3', 'change');
    expect(last().text).toContain('*What do you want to change?*');
    await say(a, 'c4', '1'); // Price
    expect(last().text).toContain('*What is the price?*');
    await say(a, 'c5', '4.75 lakh');
    expect(last().text).toContain('*Price:* Rs 4,75,000');
    await say(a, 'c6', 'haan');
    expect(created[0].details.price).toBe(475000);
  });

  it('a free message during a question is read normally; "Other" asks again without options; Cancel drops', async () => {
    const a = make();
    await a.onMessage(event('o1', 'image', '📎 Image received'));
    await say(a, 'o2', 'Ciaz 2014\nvin: MA3ERLF1S00444444\nprice: 4.5 lakh\nkm: 66000');
    expect(last().text).toContain('*Interior colour?*');
    await say(a, 'o3', '[Button Clicked: car_other | Other]', 'interactive');
    expect(last().text).toContain('*Type the interior colour*');
    expect(last().choices).toEqual([]);

    // Not an answer to "interior colour": a whole new description -> AI reading again.
    const readsBefore = reads;
    await say(a, 'o4', 'Sorry, details: Maruti Ciaz ZXI 2014 black, first owner, insurance till 2027');
    expect(reads).toBe(readsBefore + 1);
    expect(last().text).toContain('*Type the interior colour*'); // still the open question

    await say(a, 'o5', 'Tan');
    expect(last().text).toContain('*Interior:* Tan');
    await say(a, 'o6', '[Button Clicked: car_cancel | Cancel]', 'interactive');
    expect(last().text).toContain('*Cancelled*');
    expect(created).toHaveLength(0);
    expect(await store.get(keys.pending(BOT, DEALER))).toBeNull();
  });
});

// ── HTTP server ─────────────────────────────────────────────────────────────────────────

describe('server', () => {
  it('calls its own public address so the host does not stop it, and nothing without one', async () => {
    vi.useFakeTimers();
    try {
      const request = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(new Response('{}'));
      const stop = stayAwake('https://car.test/', request as never);
      await vi.advanceTimersByTimeAsync(20 * 60_000); // a failed call does not end it
      expect(request.mock.calls.map((c) => c[0])).toEqual(['https://car.test/health', 'https://car.test/health']);
      stop();
      stayAwake('', request as never);
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects unsigned webhooks, accepts signed ones, protects /admin', async () => {
    const store = new MemoryStore();
    const replies: string[] = [];
    const c = cfg();
    const a = new CarAutomation(c, store, {
      download: async () => ({ bytes: new Uint8Array(), mimeType: 'image/jpeg' }),
      read: vi.fn() as unknown as Deps['read'],
      openDealersip: () => ({}) as any,
      loadForm: async () => FORM_HTML,
      create: vi.fn() as unknown as Deps['create'],
      lookupRc: vi.fn() as unknown as Deps['lookupRc'],
      upload: vi.fn() as unknown as Deps['upload'],
      keepAlive: async (cookie) => cookie === 'ASP.NET_SessionId=good',
      reply: async (_s, t) => { replies.push(t); },
      ask: async (_s, t) => { replies.push(t); },
      alert: async () => {},
      now: () => Date.now(),
    });
    const server = createServer(a, c).listen(0);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const body = JSON.stringify(event('m1', 'image', '📎 Image received'));
      const unsigned = await fetch(`${base}/webhooks/wapkit`, { method: 'POST', body });
      expect(unsigned.status).toBe(401);
      const sig = crypto.createHmac('sha256', SECRET).update(body).digest('hex');
      const signed = await fetch(`${base}/webhooks/wapkit`, { method: 'POST', body, headers: { 'X-Wapkit-Signature': sig } });
      expect(await signed.json()).toEqual({ status: 'queued' });

      expect((await fetch(`${base}/admin/dealersip-session`, { method: 'POST', body: '{"cookie":"good"}' })).status).toBe(401);
      const set = await fetch(`${base}/admin/dealersip-session`, { method: 'POST', body: '{"cookie":"good"}', headers: { Authorization: 'Bearer admintoken' } });
      expect(set.status).toBe(200);
      expect(await (await fetch(`${base}/health`)).json()).toMatchObject({ ok: true, dealersipSessionStored: true });

      await store.set(keys.media('link1'), JSON.stringify({ messageId: 'm9', kind: 'original' }));
      const photo = await fetch(`${base}/media/link1`);
      expect([photo.status, photo.headers.get('content-type')]).toEqual([200, 'image/jpeg']);
      expect((await fetch(`${base}/media/unknown`)).status).toBe(404);
    } finally {
      a.stop();
      server.close();
    }
  });
});

describe('typing mistakes', () => {
  it('reads a price or kilometres typed wrongly', () => {
    for (const price of ['4.4 lak', '4.4 lack', '4,4 lakh', '4 lakh 40 thousand', '4 lakh 40 hazar', '4 lakh 40']) {
      expect([price, parseIndianNumber(price)]).toEqual([price, 440_000]);
    }
    expect(parseIndianNumber('54 hazar')).toBe(54_000);
    expect(parseDealerText('4.4 lak 54000 kn')).toEqual({ price: 440_000, kilometers: 54_000 });
    expect(parseDealerText('4 lakh 54k km')).toEqual({ price: 400_000, kilometers: 54_000 });
    expect(parseKeyValueText('prise: 440000\nkn: 54000')).toEqual({ price: 440_000, kilometers: 54_000 });
    expect(interpretAnswer(questionFor('kilometers').ask, '54000 kn')).toEqual({ consumed: true, details: { kilometers: 54_000 } });
  });

  it('knows the command words with a wrong spelling, and nothing else', () => {
    for (const word of ['dnoe', 'doen', 'Done sir', 'done 👍']) expect([word, isDoneWord(word)]).toEqual([word, true]);
    for (const word of ['cancle', 'cancal it', 'cancel this car']) expect([word, isCancelWord(word)]).toEqual([word, true]);
    for (const word of ['novin', 'no vim', 'i dont have vin', 'vin nahi hai', 'no vin sir']) expect([word, isNoNumberWord(word)]).toEqual([word, true]);
    for (const word of ['hlo', 'hi sir']) expect([word, isGreetingWord(word)]).toEqual([word, true]);
    for (const word of ['dont', 'one', 'cancelled insurance', 'vin 123', 'white']) {
      expect([word, isDoneWord(word), isCancelWord(word), isNoNumberWord(word), isGreetingWord(word)]).toEqual([word, false, false, false, false]);
    }
  });

  it('writes a wrongly typed car name the way Dealersip does, and leaves unclear ones', () => {
    const trims = ['Maruti Suzuki Wagon R VXI', 'Maruti Suzuki Alto 800 LXI', 'Maruti Suzuki Swift Dzire VXI', 'Hyundai Creta SX', 'Toyota Innova Crysta GX',
      'Toyota Fortuner 4x2', 'Mahindra XUV700 AX5', 'Hyundai Aura S', 'Tata Tigor XZ'].map((name, id) => ({ id: id + 1, name }));
    const model = (typed: string, make?: string) => spellLikeDealersip({ model: typed, ...(make ? { make } : {}) }, trims).model;
    expect(model('wagnor vxi')).toBe('Wagon R vxi');
    expect(model('alto800')).toBe('Alto 800');
    expect(model('swift dezire')).toBe('swift Dzire');
    expect(model('crata')).toBe('Creta');
    expect(model('inova')).toBe('Innova');
    expect(model('fortunar')).toBe('Fortuner');
    expect(model('xuv 700')).toBe('XUV700');
    expect(spellLikeDealersip({ make: 'maruthi', model: 'alto 800' }, trims)).toEqual({ make: 'Maruti', model: 'alto 800' });
    expect(model('Aria', 'Tata')).toBe('Aria');
    expect(model('Tiago', 'Tata')).toBe('Tiago');
    expect(model('Nexon XZ')).toBe('Nexon XZ');
    const variants = [{ id: 1, name: 'Tata Nexon XZ+ (DIESEL)' }];
    expect(spellLikeDealersip({ model: 'nexon xz diesel' }, variants).model).toBe('nexon xz diesel');
  });

  it('reads a colour typed wrongly', () => {
    const colour = questionFor('exteriorColor').ask;
    for (const [typed, meant] of [['blak', 'Black'], ['wite', 'White'], ['gray', 'Grey'], ['Green', 'Green']]) {
      expect(interpretAnswer(colour, typed)).toEqual({ consumed: true, details: { exteriorColor: meant } });
    }
  });

  it('asks Groq when Gemini fails too, each with its own model', async () => {
    const asked: Array<Record<string, unknown>> = [];
    const service = (provider: string, model: string, works: boolean): VisionProvider => ({ provider, model, client: { chat: { completions: { create: vi.fn(async (body: Record<string, unknown>) => {
      asked.push(body);
      if (!works) throw new Error('down');
      return { choices: [] };
    }) } } } as never });
    const both = chain([service('gemini', 'g', false), service('groq', 'q', true)]);
    await both.client.chat.completions.create({ model: 'g', messages: [], chat_template_kwargs: {} } as never);
    expect(asked.map((b) => b.model)).toEqual(['g', 'q']);
    expect(asked.some((b) => 'chat_template_kwargs' in b)).toBe(false);
    expect(backupProvider({ provider: 'nvidia' }, { GROQ_API_KEY: 'k' })).toMatchObject({ provider: 'groq', model: 'qwen/qwen3.8-27b' });
  });

  it('uses the second AI key when the first is out of quota or wrong', async () => {
    const answering = (status?: number) => ({ chat: { completions: { create: vi.fn(async () => {
      if (status) throw Object.assign(new Error('refused'), { status });
      return { choices: [] };
    }) } } });
    const second = answering();
    await rotateKeys([answering(429), second] as never).chat.completions.create({ model: 'm', messages: [] });
    expect(second.chat.completions.create).toHaveBeenCalledTimes(1);
    const unused = answering();
    await expect(rotateKeys([answering(500), unused] as never).chat.completions.create({ model: 'm', messages: [] })).rejects.toThrow('refused');
    expect(unused.chat.completions.create).not.toHaveBeenCalled();
  });
});
