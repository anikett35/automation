// The car-listing automation.
//
//   Wapkit webhook (message.received) -> onMessage()
//     only allowed senders on watched numbers; each message is added to the sender's batch
//     and a timer runs the batch once the sender has been quiet for BATCH_IDLE_SECONDS
//     (or at once when they send "done")
//   processBatch()
//     1. photos are downloaded from Wapkit (GET /api/v1/media/:id)
//     2. the AI reads the details card / text and tells car photos from the card
//     3. "key: value" text wins over the AI; the car is matched to a Dealersip trim
//     4. anything missing -> the car is kept as "pending" and the dealer is asked for exactly that
//     5. otherwise the Dealersip record is created, photos uploaded, and the dealer told the result
//
// Never posts guessed values. One car per VIN. A lost Dealersip login keeps the batch and posts
// it after a new login is stored (setSession).

import type { Config } from './config';
import { isCarSender, normalizePhone } from './config';
import { keys, type Store } from './store';
import { log } from './log';
import type { MessageReceivedEvent, WapkitClient } from './wapkit';
import {
  createPurchase, keepAlive, listingUrl, loadPurchaseForm, normalizeSessionCookie, openSession, uploadPhoto,
  DealersipError, DealersipSessionExpiredError, type DealersipSession,
} from './dealersip/client';
import { carTitle, mergeDetails, missingFields, parseKeyValueText, type CarDetails, type RequiredField } from './dealersip/parse';
import { matchTrim, parseTrimOptions, tokens, type TrimOption } from './dealersip/trims';
import { readCarMessages, type VisionImage, type VisionResult } from './dealersip/vision';
import * as replies from './replies';
import { badgeAsVariant, carsInBatch, differentCars, identify, missingFromList, modelChoiceOptions, nameAsTyped, parseDealerText, priceLooksWrong, saysAnotherCar, spellLikeDealersip, trustTypedName, withoutIdentity } from './conflicts';
import { carCaption, facebookEnabled, type FacebookPhoto } from './facebook';
import { makeEnabled, sendToMake, type MakePayload } from './make';
import type { Channels } from './conversation';
import { cacheGet, cachePut, LINK_TTL_MS, newPhotoId, type Photo, type PhotoKind } from './media-store';
import { storyCaption } from './story';
import { toInstagramJpeg } from './instagram-image';
import { savePhotos, type StockPhoto, listingPhotos, markStockSold, requestWapkitSync, sheetEnabled, soldCommand, upsertStockRow, type StockRow } from './sheet';
import {
  ASK_ORDER, DETAIL_NAMES, manyQuestion, changeQuestion, clientNumberQuestion, clientQuestion, confirmQuestion, interpretAnswer, numberedOptions, questionFor, summaryLine,
  type Ask, type Choice, type Question,
  whichCarQuestion,
} from './conversation';
import { choosePlate, findRcInText, lookupRc, normalizeRc, plateAsVin, plateInVin, rcDetails, type RcInfo } from './dealersip/rc';

/** Message types whose content is text the dealer wrote or tapped. */
const TEXT_TYPES = new Set(['text', 'interactive', 'button']);

const LOCK_MS = 5 * 60_000;
const DONE_GRACE_MS = 4_000;
/** A typed reply to an open question is read this soon: photos are waited for longer. */
const ANSWER_WAIT_MS = 3_000;
/** Wapkit sends a message again after 1 minute when this server was still waking up. */
const LATE_MESSAGES_MS = 75_000;
/** A message handled this soon after a question was written before the question was read. */
const JUST_ASKED_MS = 5_000;
const BATCH_TTL_MS = 2 * 24 * 3600_000;
const PENDING_TTL_MS = 2 * 24 * 3600_000;

export interface Sender {
  botPhoneId: string;
  from: string;
  leadId: string;
}

export interface PendingCar {
  details: CarDetails;
  /** Message ids of car photos already received (downloaded again at upload time). */
  photoMessageIds: string[];
  askedAt: number;
  /** The question the bot asked last; the next message is read as its answer first. */
  ask?: Ask;
  /** Model the dealer picked from the Dealersip list. */
  trimId?: number;
  /** Client's phone number for this car (internal: Dealersip note and completion message only). */
  client?: string;
  /** Client question answered (number typed or skipped). */
  clientDone?: boolean;
  trimName?: string;
  /** The dealer chose or typed the model: a later RC result does not replace it. */
  picked?: boolean;
  /** Dealer said "no number": post to Facebook / Instagram only, no website listing. */
  noNumber?: boolean;
  /** "Other" was chosen for the model: the next model typed is the dealer's own name for it. */
  otherModel?: boolean;
  /** The car's name as the dealer wrote it, for the posts when the list has no such model. */
  typedName?: string;
  /** The cars one batch seemed to hold, while the dealer is asked which one it is. */
  candidates?: Array<{ details: CarDetails; typedName?: string }>;
  /** The car's model is not in the Dealersip list: posted under the typed name, not on the website. */
  ownModel?: boolean;
}

interface StoredMessage {
  id: string;
  type: string;
  content: string;
}

export interface Deps {
  /** Sends a photo with a caption (status-ready card). Optional: skipped when not set. */
  replyImage?(sender: Sender, url: string, caption: string): Promise<void>;
  download(messageId: string): Promise<{ bytes: Uint8Array; mimeType: string }>;
  read: typeof readCarMessages;
  openDealersip(cookie: string | null): DealersipSession;
  loadForm: typeof loadPurchaseForm;
  create: typeof createPurchase;
  upload: typeof uploadPhoto;
  lookupRc: typeof lookupRc;
  /** true/false, or the result with refreshed cookies (see client.keepAlive). */
  keepAlive(cookie: string | null): Promise<boolean | { ok: boolean; cookie: string | null }>;
  reply(sender: Sender, text: string): Promise<void>;
  /** Switches Wapkit's AI agent on or off in this sender's chat. Left out = not managed. */
  setAi?(sender: Sender, on: boolean): Promise<void>;
  /** A question with options: buttons/list when available, else the options as numbered text. */
  ask(sender: Sender, text: string, choices: Choice[]): Promise<void>;
  /** `link`: the login link, put into the fallback template outside the 24-hour window. */
  alert(text: string, link?: string | null): Promise<void>;
  /** One-tap login link for the alert (see remote-login.ts); null when not set up. */
  loginLink?(): string | null;
  now(): number;
  /** Posts the car to the Facebook Page (see facebook.ts). Left out in tests. */
  /** Sends the car to Make.com, which posts it to Facebook. */
  makePost?(payload: MakePayload): Promise<void>;
  /** Adds or updates the car in the stock sheet that Wapkit's AI reads. Left out in tests = off. */
  /** `photos`: the dealer's own photos, for a car that has no website page to take links from. */
  stockRow?(row: StockRow, photos?: StockPhoto[]): Promise<void>;
  /** Sets a car to Sold in the stock sheet; the car's name, or null when the stock number is unknown. */
  markSold?(stockNo: string): Promise<string | null>;
}

export function defaultDeps(cfg: Config, wapkit: WapkitClient): Deps {
  return {
    download: (id) => wapkit.getMedia(id),
    read: readCarMessages,
    openDealersip: (cookie) => openSession(cfg.dealersip.baseUrl, cookie),
    loadForm: loadPurchaseForm,
    create: createPurchase,
    upload: uploadPhoto,
    lookupRc,
    keepAlive: (cookie) => keepAlive(cfg.dealersip.baseUrl, cookie),
    async reply(sender, text) { await wapkit.sendText(sender.leadId, sender.botPhoneId, text); },
    async setAi(sender, on) { await wapkit.setAi(sender.leadId, on); },
    async replyImage(sender, url, caption) { await wapkit.sendImage(sender.leadId, sender.botPhoneId, url, caption); },
    async ask(sender, text, choices) {
      if (choices.length > 0 && cfg.wapkit.interactive) {
        try {
          await wapkit.sendOptions(sender.leadId, sender.botPhoneId, text, choices);
          return;
        } catch (error) {
          log.warn('options_send_failed', { error }); // older Wapkit: numbered text below
        }
      }
      await wapkit.sendText(sender.leadId, sender.botPhoneId, choices.length > 0 ? `${text}\n\n${numberedOptions(choices)}` : text);
    },
    async alert(text, link) {
      if (!cfg.alertTo || !cfg.wapkit.botPhoneIds[0]) return;
      const t = cfg.alertTemplate;
      await wapkit.sendTextTo(cfg.alertTo, cfg.wapkit.botPhoneIds[0], text,
        t.name ? { name: t.name, language: t.language, params: [link ?? 'npm run session:capture'] } : undefined);
    },
    now: () => Date.now(),
    async makePost(payload) { await sendToMake(cfg.make, payload); },
    ...(sheetEnabled(cfg.sheet) ? {
      async stockRow(row: StockRow, own: StockPhoto[] = []) {
        // The website page has the public photo links; the AI sends them when a customer asks.
        // A car that is not on the website gets links to its own photos, saved in Google Drive.
        let photos = row.link && !row.photos ? await listingPhotos(row.link) : [];
        if (!photos.length && !row.photos && own.length) photos = await savePhotos(cfg.sheet, row.stockNo, own);
        await upsertStockRow(cfg.sheet, photos.length ? { ...row, photos: photos.join('\n') } : row);
        await requestWapkitSync(cfg.sheet, cfg.wapkit.apiKey);
      },
      async markSold(stockNo: string) {
        const car = await markStockSold(cfg.sheet, stockNo);
        if (car) await requestWapkitSync(cfg.sheet, cfg.wapkit.apiKey);
        return car;
      },
    } : {}),
  };
}

/** The car as a stock-sheet row. */
export function stockRowFor(details: CarDetails, carName: string, stockNo: string, link: string | null, postedOn: string): StockRow {
  return {
    stockNo, car: [details.year, carName].filter(Boolean).join(' '), make: details.make, model: details.model, variant: details.variant,
    year: details.year, fuel: details.fuel, transmission: details.transmission, km: details.kilometers, owners: details.owners,
    colour: details.exteriorColor, price: details.price, status: 'Available', link, postedOn,
  };
}

/** True when some Dealersip trim carries every word of the typed model: then it is picked from the list. */
function inTrimList(model: string | undefined, trims: TrimOption[]): boolean {
  const words = tokens(model ?? '').filter((t) => !/^((19|20)\d{2}|petrol|diesel|cng|electric|ev|hybrid|mt|at|amt|manual|automatic|auto)$/.test(t));
  return words.length === 0 || trims.some((o) => {
    const named = tokens(o.name);
    return words.every((w) => named.includes(w));
  });
}

export function isDoneWord(text: string): boolean {
  return /^\s*(done|don|dne|doen|dnoe|donee|dome|post|list|upload|ok done)(\s+(sir|bhai|ji))?\s*(?:[.!]|👍|✅)*\s*$/iu.test(text);
}

export function isGreetingWord(text: string): boolean {
  return /^\s*(hi+|hello|hey|helo|hlo|hy|start|menu|namaste|namaskar)(\s+(sir|bhai|ji))?\s*[.!]*\s*$/i.test(text);
}

/** How long the Sell / Buy choice is remembered. */
const MODE_TTL_MS = 2 * 60 * 60_000;
/** How long the AI switch is trusted before it is set again (someone may edit the tag in Wapkit). */
const AI_STATE_TTL_MS = 10 * 60_000;

export function isCancelWord(text: string): boolean {
  return /^\s*(cancel|cancle|cancal|cansel|cancell|cancl|canel|cacel|cencel|stop listing|discard)(\s+(it|this|this car|car|karo|kar do|kardo))?(\s+(sir|bhai|ji))?\s*[.!]*\s*$/i.test(text);
}

const WANTS_CAR = /\b(required?|requirement|requird|want(?:ed)?|need(?:ed)?|looking for|chahiye|chaiye|chahie|chaiyye|pahije|pahijet)\b|चाहिए|चाहिये|पाहिजे/i;

/** "Required Hyundai Venue", "venue chahiye": the dealer looks for a car, and has none to post. */
export function asksToBuy(text: string): boolean {
  const said = text.trim();
  return WANTS_CAR.test(said) && said.length <= 120 && !said.includes('\n') && !findRcInText([said])
    && Object.keys(parseKeyValueText(said)).length === 0 && (looksLikeCar('text', said) || said.split(/\s+/).length <= 6);
}

/** The car in "Required Hyundai venue", to show the dealer what to send. */
function wantedCar(text: string): string {
  return text.replace(new RegExp(WANTS_CAR.source, 'gi'), ' ')
    .replace(/\b(i|we|a|an|the|mujhe|mala|muze|hai|sir|bhai|urgent(?:ly)?)\b/gi, ' ')
    .replace(/[^\p{L}\p{M}\p{N}.+ -]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
}

/** Dealer says the car has no RC and no VIN: post to Facebook / Instagram only. */
export function isNoNumberWord(text: string): boolean {
  return /^\s*(no ?(rc|vin|vim|number|no)( number| no)?|without (number|rc|vin)( number)?|(i )?(do not|don'?t|dont|not) (have|haved) (the |a )?(vin|rc|number)( number| no)?|(vin|rc)( number| no)? (nahi|nahin|nhi|not available)( hai| he)?|social only|no number yet)(\s+(sir|bhai|ji))?\s*[.!]*\s*$/i.test(text);
}

/** Whether the Facebook / Instagram note says the post went out. */
function wasSent(socialNote: string | null): boolean {
  return !!socialNote && !socialNote.includes('not sent');
}

/** True when a text is only "key: value" lines (the AI is not needed to read it). */
function onlyKeyValueLines(text: string): boolean {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.length > 0 && lines.every((l) => /^[a-zA-Z][a-zA-Z _]{0,20}\s*[:=]/.test(l));
}

function indiaDate(now: number): { iso: string; compact: string } {
  const iso = new Date(now + 5.5 * 3600_000).toISOString().slice(0, 10);
  return { iso, compact: iso.slice(2).replace(/-/g, '') };
}

export function senderId(s: Sender): string {
  return `${s.botPhoneId}|${s.from}|${s.leadId}`;
}

export function parseSender(id: string): Sender | null {
  const [botPhoneId, from, leadId] = id.split('|');
  return botPhoneId && from && leadId ? { botPhoneId, from, leadId } : null;
}

function looksLikeCar(type: string, text: string): boolean {
  if (type === 'image') return true;
  if (Object.keys(parseKeyValueText(text)).length > 0) return true;
  if (findRcInText([text])) return true;
  return !!identify({ make: text })?.make;
}

const CAR_FIELDS: Array<keyof CarDetails> = ['make', 'model', 'variant', 'year', 'kilometers', 'price', 'vin', 'registration'];
function hasCarInfo(d: CarDetails): boolean {
  return CAR_FIELDS.some((k) => d[k] !== undefined && d[k] !== null && d[k] !== '');
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export class CarAutomation {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private sessionAlive = true;

  constructor(private readonly cfg: Config, private readonly store: Store, private readonly deps: Deps) {}

  // ── Intake ────────────────────────────────────────────────────────────────────────────

  /** Handles one verified message.received event. Returns what happened (for logs/tests). */
  async onMessage(event: MessageReceivedEvent): Promise<'ignored' | 'queued' | 'done' | 'cancelled' | 'sold' | 'menu'> {
    const { message, lead } = event.data;
    const sender: Sender = { botPhoneId: lead.botPhoneId ?? '', from: normalizePhone(lead.phoneNumber), leadId: lead.id };
    if (message.direction && message.direction !== 'INBOUND') {
      log.info('ignored_event', { reason: 'not_inbound', direction: message.direction });
      return 'ignored';
    }
    if (!isCarSender(this.cfg, sender.botPhoneId, sender.from)) {
      log.info('ignored_event', { reason: 'sender_or_phone_not_watched', botPhoneId: sender.botPhoneId, from: sender.from });
      return 'ignored';
    }

    // Tapped buttons / list rows arrive as "[Button Clicked: id | title]".
    const text = TEXT_TYPES.has(message.type) ? message.content ?? '' : '';
    const modeKey = keys.mode(sender.botPhoneId, sender.from);
    const carOpen = !!(await this.store.get(keys.pending(sender.botPhoneId, sender.from))) ||
      (await this.store.lrange(keys.batch(sender.botPhoneId, sender.from))).length > 0;
    const mode = await this.store.get(modeKey);
    const buying = mode === 'buy' && !carOpen;
    // One assistant per chat: the Wapkit AI answers in Buy, this bot answers everywhere else.
    // Not awaited: a slow Wapkit must not change the order of the dealer's photos and details.
    if (!isGreetingWord(text)) void this.switchAi(sender, buying);
    const soldStock = soldCommand(text);
    if (soldStock) {
      await this.markSold(sender, soldStock);
      return 'sold';
    }
    // Buy: the Wapkit AI (inventory + trained model) answers, so the bot is silent until "hi".
    if (buying && !isGreetingWord(text)) {
      await this.store.set(modeKey, 'buy', { ttlMs: MODE_TTL_MS }); // 2 hours from the last message
      return 'ignored';
    }
    if (isCancelWord(text)) {
      // Also the "Received" / "done" markers, so the next car is answered like any new one.
      await this.store.del(keys.batch(sender.botPhoneId, sender.from), keys.pending(sender.botPhoneId, sender.from), keys.mode(sender.botPhoneId, sender.from),
        keys.acked(sender.botPhoneId, sender.from), keys.late(sender.botPhoneId, sender.from));
      await this.store.srem(keys.active, senderId(sender));
      await this.deps.reply(sender, replies.cancelled()).catch((e) => log.warn('reply_failed', { error: e }));
      log.info('batch_cancelled', { leadId: sender.leadId });
      return 'cancelled';
    }

    // "Required Hyundai Venue" with no car open is Buy, not a new car to post. The AI was off when this
    // message came in, so the dealer sends the name once more.
    if (!carOpen && TEXT_TYPES.has(message.type) && asksToBuy(text)) {
      await this.store.set(modeKey, 'buy', { ttlMs: MODE_TTL_MS });
      await this.switchAi(sender, true, true);
      await this.deps.reply(sender, replies.buyOn(wantedCar(text))).catch((e) => log.warn('reply_failed', { error: e }));
      return 'menu';
    }

    // Menu: with no car open, the dealer first chooses Sell (car posting) or Buy (buyer done reply).
    if (isGreetingWord(text)) await this.switchAi(sender, false, true); // before the menu goes out
    if (!carOpen && !isDoneWord(text)) {
      if (mode === 'menu') {
        if (/^\s*(1|(sell|sel|sale|sall|seel)(\s+(a|my))?(\s+car)?)(\s+(sir|bhai|ji))?\s*[.!]*\s*$/i.test(text)) {
          await this.store.set(modeKey, 'sell', { ttlMs: MODE_TTL_MS });
          await this.deps.reply(sender, replies.sellStart()).catch((e) => log.warn('reply_failed', { error: e }));
          return 'menu';
        }
        if (/^\s*(2|(buy|by|bay|buuy)(\s+(a|my))?(\s+car)?)(\s+(sir|bhai|ji))?\s*[.!]*\s*$/i.test(text)) {
          await this.store.set(modeKey, 'buy', { ttlMs: MODE_TTL_MS });
          await this.switchAi(sender, true);
          await this.deps.reply(sender, replies.buyAsk()).catch((e) => log.warn('reply_failed', { error: e }));
          return 'menu';
        }
        // "hi" again: show the menu once more. Any other text: silent, so an auto-reply bot cannot loop with us.
        if (isGreetingWord(text)) await this.deps.reply(sender, replies.menu()).catch((e) => log.warn('reply_failed', { error: e }));
        return 'ignored';
      }
      if (mode !== 'sell' || isGreetingWord(text)) {
        if (mode !== 'sell' && looksLikeCar(message.type, text)) {
          await this.store.set(modeKey, 'sell', { ttlMs: MODE_TTL_MS }); // a car sent without the menu goes straight in
        } else if (isGreetingWord(text)) {
          await this.store.set(modeKey, 'menu', { ttlMs: MODE_TTL_MS });
          await this.deps.reply(sender, replies.menu()).catch((e) => log.warn('reply_failed', { error: e }));
          return 'menu';
        } else {
          return 'ignored'; // other text before "hi": silent (auto-reply bots get no answer)
        }
      }
    }
    await this.store.sadd(keys.active, senderId(sender));
    await this.store.set(keys.last(sender.botPhoneId, sender.from), String(this.deps.now()), { ttlMs: BATCH_TTL_MS });
    const ackKey = keys.acked(sender.botPhoneId, sender.from);
    if (isDoneWord(text)) {
      // Instant answer: reading photos and checking the RC can take a minute.
      // Its own key: "Received" went out before it, and must not keep this answer back.
      if (await this.store.set(`${ackKey}:done`, '1', { nx: true, ttlMs: 60_000 })) {
        await this.deps.reply(sender, replies.checking()).catch((e) => log.warn('reply_failed', { error: e }));
      }
      // A few seconds of grace: photos sent just before "done" can arrive after it (uploads are slower).
      this.schedule(sender, DONE_GRACE_MS, true);
      return 'done';
    }
    const snapshot: StoredMessage = { id: message.id, type: message.type, content: message.content ?? '' };
    await this.store.set(keys.message(message.id), JSON.stringify(snapshot), { ttlMs: BATCH_TTL_MS });
    await this.store.rpush(keys.batch(sender.botPhoneId, sender.from), message.id);
    // An answer to the open question ("54000", a tap, "2") is handled at once: the next question
    // follows within a second or two, no waiting.
    const heldRaw = await this.store.get(keys.pending(sender.botPhoneId, sender.from));
    const held: PendingCar | null = heldRaw ? JSON.parse(heldRaw) : null;
    if (held?.ask && interpretAnswer(held.ask, text).consumed) {
      this.schedule(sender, 800);
      log.info('answer_queued', { leadId: sender.leadId, field: held.ask.field });
      return 'queued';
    }
    this.schedule(sender, held?.ask && TEXT_TYPES.has(message.type) ? ANSWER_WAIT_MS : this.cfg.batchIdleMs);
    // Instant "received" once per car, only for messages that look like a car (a photo, "key: value"
    // details, an RC number or a car make): an auto-reply bot's "Thanks for your message" gets none.
    // Mid-conversation (a question is open) the next question is the answer, so no "Received".
    if (!held?.ask && looksLikeCar(message.type, text) && (await this.store.set(ackKey, '1', { nx: true, ttlMs: 10 * 60_000 }))) {
      await this.deps.reply(sender, replies.received(Math.round(this.cfg.batchIdleMs / 1000))).catch((e) => log.warn('reply_failed', { error: e }));
    }
    log.info('message_queued', { leadId: sender.leadId, type: message.type });
    return 'queued';
  }

  /**
   * Sets who answers in this chat. Never throws: a failed call is tried again on the next message.
   * `force`: write the tag even when it was written minutes ago, as someone may have removed it in the inbox.
   */
  private async switchAi(sender: Sender, on: boolean, force = false): Promise<void> {
    if (!this.deps.setAi) return;
    const key = keys.ai(sender.botPhoneId, sender.from);
    const wanted = on ? 'on' : 'off';
    try {
      if (!force && (await this.store.get(key)) === wanted) return;
      if (on) await this.store.sadd(keys.aiOn, senderId(sender)); // first: aiTick must find it after a crash
      await this.deps.setAi(sender, on);
      await this.store.set(key, wanted, { ttlMs: AI_STATE_TTL_MS });
      if (!on) await this.store.srem(keys.aiOn, senderId(sender));
      log.info('wapkit_ai_switched', { leadId: sender.leadId, on });
    } catch (error) {
      log.warn('wapkit_ai_switch_failed', { leadId: sender.leadId, on, error });
    }
  }

  /** Buy ends 2 hours after the last message: the Wapkit AI is then switched off in that chat again. */
  async aiTick(): Promise<void> {
    try {
      for (const id of await this.store.smembers(keys.aiOn)) {
        const sender = parseSender(id);
        if (!sender || (await this.store.get(keys.mode(sender.botPhoneId, sender.from))) === 'buy') continue;
        await this.switchAi(sender, false);
      }
    } catch (error) {
      log.warn('wapkit_ai_tick_failed', { error });
    }
  }

  /** (Re)starts the sender's timer: the batch runs `delayMs` after their last message. */
  /** `asked`: the dealer sent "done", so a held car is checked and answered even with nothing new. */
  schedule(sender: Sender, delayMs: number, asked = false, requestedAt = this.deps.now()) {
    const id = senderId(sender);
    clearTimeout(this.timers.get(id));
    const timer = setTimeout(() => {
      this.timers.delete(id);
      this.processBatch(sender, asked, requestedAt).catch((error) => log.error('batch_crashed', { leadId: sender.leadId, error }));
    }, delayMs);
    timer.unref?.();
    this.timers.set(id, timer);
  }

  /** After a restart: run every open batch (timers are in memory, batches are in the store). */
  async resume(): Promise<number> {
    const active = await this.store.smembers(keys.active);
    let n = 0;
    for (const id of active) {
      const sender = parseSender(id);
      if (!sender) continue;
      // A run that was cut off by the restart left its lock behind: free it.
      await this.store.del(keys.lock(sender.botPhoneId, sender.from));
      if ((await this.store.lrange(keys.batch(sender.botPhoneId, sender.from))).length > 0) {
        this.schedule(sender, 5_000);
        n++;
      }
    }
    return n;
  }

  stop() {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  // ── Dealersip session ─────────────────────────────────────────────────────────────────

  async getSession(): Promise<string | null> {
    return this.store.get(keys.session);
  }

  /** Stores a new Dealersip login cookie after checking it works, then posts waiting cars. */
  async setSession(cookie: string): Promise<{ ok: boolean; requeued: number; message: string }> {
    const value = normalizeSessionCookie(cookie);
    const check = await this.deps.keepAlive(value);
    if (!(typeof check === 'boolean' ? check : check.ok)) {
      return { ok: false, requeued: 0, message: 'This Dealersip session does not work (expired or wrong). Log in again and copy a new one.' };
    }
    await this.store.set(keys.session, value);
    this.sessionAlive = true;
    const waiting = await this.store.smembers(keys.waiting);
    for (const id of waiting) {
      const sender = parseSender(id);
      await this.store.srem(keys.waiting, id);
      if (sender) this.schedule(sender, 1_000);
    }
    log.info('session_stored', { requeued: waiting.length });
    return { ok: true, requeued: waiting.length, message: 'Session works.' };
  }

  /** WhatsApp alert with the one-tap login link. Also sent on demand (POST /admin/login-alert). */
  async sendLoginAlert(): Promise<boolean> {
    if (!this.cfg.alertTo) { log.warn('login_alert_skipped', { reason: 'ALERT_TO is not set' }); return false; }
    const link = this.deps.loginLink?.() ?? null;
    try {
      await this.deps.alert(replies.loginNeeded(link), link);
      log.info('login_alert_sent', { to: this.cfg.alertTo });
      return true;
    } catch (error) {
      log.warn('login_alert_failed', { error });
      return false;
    }
  }

  /** Called every few minutes: keeps the login alive; alerts once when it is lost. */
  private keepAliveChain: Promise<unknown> = Promise.resolve();

  /** One keep-alive at a time: two checks using the same single-use login cookie would cancel each other. */
  keepAliveTick(): Promise<boolean> {
    const run = this.keepAliveChain.then(() => this.keepAliveOnce(), () => this.keepAliveOnce());
    this.keepAliveChain = run.catch(() => false);
    return run;
  }

  /** Dealersip may hand out a new login cookie on any call: always keep the newest one. */
  private async persistCookie(session: DealersipSession): Promise<void> {
    const now = typeof session.cookieHeader === 'function' ? session.cookieHeader() : null;
    const stored = await this.getSession();
    if (now && stored && now !== stored) {
      await this.store.set(keys.session, now);
      log.info('session_cookie_updated', { andvChanged: cookieValue(stored, 'andv') !== cookieValue(now, 'andv') });
    }
  }

  private async keepAliveOnce(): Promise<boolean> {
    const stored = await this.getSession();
    let check = await this.deps.keepAlive(stored);
    // One failed ping is often a network blip or Render waking up: check again before alerting.
    if (!(typeof check === 'boolean' ? check : check.ok) && stored && this.sessionAlive) {
      await new Promise((r) => setTimeout(r, this.cfg.keepAliveRetryMs ?? 20_000));
      check = await this.deps.keepAlive(stored);
    }
    const alive = typeof check === 'boolean' ? check : check.ok;
    // Dealersip issued a new session cookie (e.g. logged back in with "keep me signed in"): keep it.
    if (alive && typeof check === 'object' && check.cookie && check.cookie !== stored) {
      await this.store.set(keys.session, check.cookie);
      log.info('session_refreshed', { hasAndv: /(^|;\s*)andv=/.test(check.cookie), andvChanged: !!stored && cookieValue(stored, 'andv') !== cookieValue(check.cookie, 'andv') });
    }
    if (!alive && this.sessionAlive) {
      log.error('session_lost', { hasAndv: !!stored && /(^|;\s*)andv=/.test(stored), hint: 'Log in to Dealersip and store the new session (POST /admin/dealersip-session or npm run session:set).' });
      await this.sendLoginAlert();
    }
    if (alive && !this.sessionAlive) log.info('session_restored');
    this.sessionAlive = alive;
    return alive;
  }

  /** Writes the car to the stock sheet. Never throws: the listing is already done; the dealer is told if it failed. */
  private async recordStock(sender: Sender, row: StockRow, photos: StockPhoto[] = []): Promise<void> {
    if (!this.deps.stockRow) return;
    try {
      await this.deps.stockRow(row, photos);
      log.info('stock_sheet_updated', { stockNo: row.stockNo });
    } catch (error) {
      log.error('stock_sheet_failed', { stockNo: row.stockNo, error: error instanceof Error ? error.message : String(error) });
      await this.deps.reply(sender, `*Stock sheet:* not updated for ${row.stockNo}. Add it by hand so the WhatsApp assistant knows this car.`).catch(() => {});
    }
  }

  /** "sold W251218001": the car leaves the stock sheet's Available list, so the assistant stops offering it. */
  private async markSold(sender: Sender, stockNo: string): Promise<void> {
    if (!this.deps.markSold) {
      await this.deps.reply(sender, '*Sold:* the stock sheet is not connected yet.').catch(() => {});
      return;
    }
    try {
      const car = await this.deps.markSold(stockNo);
      await this.deps.reply(sender, car ? `*Marked sold:* ${car} (${stockNo}).` : `*Not found:* no car with stock number ${stockNo} in the stock sheet.`);
      log.info('stock_marked_sold', { stockNo, found: Boolean(car) });
    } catch (error) {
      log.error('stock_sold_failed', { stockNo, error: error instanceof Error ? error.message : String(error) });
      await this.deps.reply(sender, `*Sold:* could not update ${stockNo} now. Try again in a minute.`).catch(() => {});
    }
  }

  /**
   * Posts the car to the channels the dealer chose (Facebook / Instagram) through Make.com.
   * Returns a note for the dealer, or null when nothing is posted.
   */
  private async postSocial(caption: string, photos: FacebookPhoto[], link: string | null, stockNumber: string, channels: Channels, replyTo: string): Promise<string | null> {
    if (!channels.facebook && !channels.instagram) return null;
    if (!makeEnabled(this.cfg.make) || !this.deps.makePost) return '*Facebook / Instagram:* not sent, Make is not set up.';
    if (photos.length === 0) return '*Facebook / Instagram:* not sent, no photos.';
    if (!this.cfg.mediaBaseUrl) {
      log.warn('make_skipped', { reason: 'MEDIA_BASE_URL is not set' });
      return '*Facebook / Instagram:* not sent, server setting missing.';
    }
    try {
      // Links only: Make / Instagram fetch each photo from Wapkit through /media (see servePhoto).
      const withId = photos.filter((p) => p.messageId);
      if (withId.length === 0) return '*Facebook / Instagram:* not sent, photos not available.';
      const urls = await Promise.all(withId.map((p) => this.photoLink(p.messageId!, 'original')));
      // Instagram gets a 4:5 JPEG copy of every photo (see instagram-image.ts). Falls back to the original.
      const igPhotos = await Promise.all(withId.map((p) => this.photoLink(p.messageId!, 'instagram')));
      await this.deps.makePost({ caption, link, stockNumber, photos: urls, photoUrl: igPhotos[0], igPhotos, channels, replyTo });
      const where = [channels.facebook ? 'Facebook' : null, channels.instagram ? 'Instagram' : null].filter(Boolean).join(' and ');
      const pages = [channels.facebook ? this.cfg.pages.facebook : '', channels.instagram ? this.cfg.pages.instagram : ''].filter(Boolean);
      return [`*${where}:* sent. The post shows there in a few minutes.`, ...pages].join('\n');
    } catch (error) {
      log.error('make_post_failed', { error: error instanceof Error ? error.message : String(error) });
      // No "website listing is done" here: a social-only car is not on the website.
      return '*Facebook / Instagram:* not sent this time.';
    }
  }

  /** A public link to one Wapkit photo. Only the message id is stored, not the photo. */
  private async photoLink(messageId: string, kind: PhotoKind): Promise<string> {
    const id = newPhotoId();
    await this.store.set(keys.media(id), JSON.stringify({ messageId, kind }), { ttlMs: LINK_TTL_MS });
    return `${this.cfg.mediaBaseUrl}/media/${id}`;
  }

  /**
   * Serves one /media/<id> link for Make / Instagram. Bytes come from Wapkit on demand and sit in a
   * small cache for a few minutes. Null when the link is unknown or Wapkit no longer has the photo.
   */
  async servePhoto(id: string): Promise<Photo | null> {
    const hit = cacheGet(id, this.deps.now());
    if (hit) return hit;
    const raw = await this.store.get(keys.media(id));
    if (!raw) return null;
    const link = JSON.parse(raw) as { messageId: string; kind: PhotoKind };
    let out: Photo;
    try {
      out = await this.deps.download(link.messageId);
    } catch (error) {
      log.warn('media_fetch_failed', { messageId: link.messageId, error: error instanceof Error ? error.message : String(error) });
      return null;
    }
    if (link.kind === 'instagram') {
      try {
        out = { bytes: await toInstagramJpeg(out.bytes), mimeType: 'image/jpeg' };
      } catch (error) {
        log.warn('instagram_resize_failed', { error: error instanceof Error ? error.message : String(error) });
      }
    }
    cachePut(id, out.bytes, out.mimeType, this.deps.now());
    return out;
  }

  /** Status-ready photo + text, sent after a successful Facebook / Instagram post. Skipped on failure. */
  private async sendStoryCard(sender: Sender, details: CarDetails, trimName: string, photos: FacebookPhoto[], posted: boolean): Promise<void> {
    if (!posted || !this.deps.replyImage || !this.cfg.mediaBaseUrl || photos.length === 0) return;
    try {
      const first = photos[0];
      if (!first.messageId) return;
      const url = await this.photoLink(first.messageId, 'original');
      const caption = storyCaption({
        title: [details.year, trimName].filter(Boolean).join(' '),
        kilometers: details.kilometers, fuel: details.fuel,
        owners: details.owners, insurance: details.insurance,
      });
      await this.deps.replyImage(sender, url, caption);
      log.info('story_card_sent', { leadId: sender.leadId });
    } catch (error) {
      log.warn('story_card_failed', { error: error instanceof Error ? error.message : String(error) });
    }
  }

  /** Sends the Facebook / Instagram post links back to the dealer (called from /webhooks/make-result). */
  async sendSocialLinks(replyTo: string, links: { facebook?: string; instagram?: string }): Promise<boolean> {
    const sender = parseSender(replyTo);
    if (!sender) return false;
    const lines = [
      links.facebook ? `*Facebook:* ${links.facebook}` : null,
      links.instagram ? `*Instagram:* ${links.instagram}` : null,
    ].filter(Boolean) as string[];
    if (lines.length === 0) return false;
    await this.deps.reply(sender, `*Posted links*\n${lines.join('\n')}`);
    log.info('social_links_sent', { leadId: sender.leadId, facebook: !!links.facebook, instagram: !!links.instagram });
    return true;
  }

  /** What the dealer typed, without photos: the AI reader first, what it leaves out by the plain reader. */
  private async readTyped(texts: string[]): Promise<CarDetails> {
    const keyValue = mergeDetails(...texts.map(parseKeyValueText));
    const plain = mergeDetails(...texts.map((t) => parseDealerText(t, true)));
    const rc = findRcInText(texts);
    let ai: CarDetails | undefined;
    const open = texts.filter((t) => /\d/.test(t) && !onlyKeyValueLines(t));
    if (open.length > 0) {
      try {
        const read = await this.deps.read({ texts: open, images: [], model: this.cfg.visionModel || undefined });
        ai = (read.parts ?? []).find((p) => p.source === 'text')?.details;
      } catch (error) {
        log.warn('typed_text_not_read', { error });
      }
    }
    return mergeDetails(plain, ai, keyValue, rc ? { registration: rc } : null);
  }

  /** Downloads the photos not yet in hand, a few at a time: one by one made posting slow. */
  private async fetchPhotos(ids: string[], into: Map<string, { id: string; bytes: Uint8Array; mimeType: string }>): Promise<void> {
    const missing = ids.filter((id) => !into.has(id));
    for (let i = 0; i < missing.length; i += 4) {
      await Promise.all(missing.slice(i, i + 4).map(async (id) => {
        try {
          into.set(id, { id, ...(await this.deps.download(id)) });
        } catch (error) {
          log.warn('media_download_failed', { messageId: id, error });
        }
      }));
    }
  }

  /**
   * RC lookup, cached per RC number: each Dealersip lookup can cost a paid credit. "Service down"
   * is remembered for 2 minutes so every answer does not wait for it again; `retry` ("done") asks anew.
   */
  private async rcInfo(session: DealersipSession, rc: string, formHtml: string, retry: boolean): Promise<RcInfo> {
    const cached = await this.store.get(keys.rc(rc));
    if (cached) {
      const info = JSON.parse(cached) as RcInfo;
      if (!info.temporary || !retry) return info;
    }
    try {
      const info = await this.deps.lookupRc(session, rc, formHtml);
      // Found: keep 30 days. Not found: 1 hour. Government service down: 2 minutes.
      await this.store.set(keys.rc(rc), JSON.stringify(info), { ttlMs: info.temporary ? 2 * 60_000 : info.found ? 30 * 24 * 3600_000 : 3600_000 });
      log.info('rc_lookup', { rc, found: info.found, temporary: info.temporary, trimId: info.trimId, vin: !!info.vin });
      return info;
    } catch (error) {
      if (error instanceof DealersipSessionExpiredError) throw error;
      log.warn('rc_lookup_failed', { rc, error });
      const info: RcInfo = { rc, found: false, temporary: true, error: 'lookup failed or timed out' };
      await this.store.set(keys.rc(rc), JSON.stringify(info), { ttlMs: 2 * 60_000 });
      return info;
    }
  }

  // ── Listing ───────────────────────────────────────────────────────────────────────────

  async processBatch(sender: Sender, asked = false, requestedAt = this.deps.now()): Promise<void> {
    const { botPhoneId, from, leadId } = sender;
    const lockKey = keys.lock(botPhoneId, from);
    const token = `${this.deps.now()}-${Math.random()}`;
    if (!(await this.store.set(lockKey, token, { nx: true, ttlMs: LOCK_MS }))) {
      this.schedule(sender, 30_000, asked, requestedAt); // another run for this dealer is in progress
      return;
    }

    try {
      const batchKey = keys.batch(botPhoneId, from);
      const ids = await this.store.lrange(batchKey);
      const pendingRaw = await this.store.get(keys.pending(botPhoneId, from));
      let pending: PendingCar | null = pendingRaw ? JSON.parse(pendingRaw) : null;
      // "done" sent before the open question went out was answered by that question: it is not asked twice.
      if (asked && pending?.ask && pending.askedAt > requestedAt) asked = false;
      // Nothing new and no held car: nothing to do. A held car with no new messages ("done") is
      // checked again, e.g. after a Dealersip model was added or the matching improved.
      if (ids.length === 0 && !(pending && asked)) {
        // "done" with nothing to read (the photos never reached the bot, or were already handled):
        // answer it, never leave "Checking your car now" without a follow-up.
        if (asked && !pending) {
          if (await this.store.set(keys.late(botPhoneId, from), '1', { nx: true, ttlMs: 5 * 60_000 })) {
            this.schedule(sender, LATE_MESSAGES_MS, true, requestedAt);
            log.info('done_waits_for_late_messages', { leadId });
            return;
          }
          await this.store.del(keys.acked(botPhoneId, from));
          await this.store.srem(keys.active, senderId(sender));
          await this.deps.reply(sender, replies.nothingReceived());
          log.warn('done_without_messages', { leadId });
        }
        return;
      }
      await this.store.del(keys.acked(botPhoneId, from));

      const messages: StoredMessage[] = [];
      for (const id of ids) {
        const raw = await this.store.get(keys.message(id));
        if (raw) messages.push(JSON.parse(raw));
      }
      const allTexts = messages.filter((m) => TEXT_TYPES.has(m.type)).map((m) => m.content)
        .concat(messages.filter((m) => m.type === 'image' && !/^📎/.test(m.content)).map((m) => m.content))
        .filter((t) => t && t.trim());

      // Answers to the open question ("54000", "2", a tap) need no AI reading.
      const answer: { details: CarDetails; action?: 'post' | 'change' | 'cancel'; channels?: Channels; changeField?: RequiredField; trim?: { id: number; name: string }; other?: boolean; client?: string | 'skip'; clientTyping?: boolean; ownName?: boolean; which?: number; any: boolean } = { details: {}, any: false };
      const texts: string[] = [];
      for (const t of allTexts) {
        const r = interpretAnswer(pending?.ask, t);
        if (!r.consumed) { texts.push(t); continue; }
        answer.any = true;
        answer.details = mergeDetails(answer.details, r.details);
        if (r.action) answer.action = r.action;
        if (r.channels) answer.channels = r.channels;
        if (r.changeField) answer.changeField = r.changeField;
        if (r.trim) answer.trim = r.trim;
        if (r.other) answer.other = true;
        if (r.client !== undefined) answer.client = r.client;
        if (r.clientTyping) answer.clientTyping = true;
        if (r.ownName) answer.ownName = true;
        if (r.which !== undefined) answer.which = r.which;
      }
      if (answer.action === 'cancel') {
        await this.store.del(keys.pending(botPhoneId, from));
        await this.store.lshift(batchKey, ids.length);
        for (const id of ids) await this.store.del(keys.message(id));
        await this.store.srem(keys.active, senderId(sender));
        await this.deps.reply(sender, replies.cancelled());
        return;
      }
      const imageMessages = messages.filter((m) => m.type === 'image').slice(0, this.cfg.maxPhotos + 2);

      // "Which car is this?" is open: the answer makes that car the held one. Anything else sent
      // meanwhile is added to what is kept, and the question is asked again.
      if (pending?.candidates && pending.ask?.field === 'whichCar') {
        const chosen = answer.which === undefined ? undefined : pending.candidates[answer.which];
        if (!chosen) {
          const typed = withoutIdentity(await this.readTyped(texts));
          // Sent while the question was on its way: kept without asking the same again.
          const justAsked = !asked && this.deps.now() - pending.askedAt < JUST_ASKED_MS;
          const kept: PendingCar = {
            ...pending, askedAt: justAsked ? pending.askedAt : this.deps.now(),
            photoMessageIds: Array.from(new Set([...pending.photoMessageIds, ...imageMessages.map((m) => m.id)])).slice(0, this.cfg.maxPhotos),
            candidates: pending.candidates.map((c) => ({ ...c, details: mergeDetails(c.details, typed) })),
          };
          await this.store.set(keys.pending(botPhoneId, from), JSON.stringify(kept), { ttlMs: PENDING_TTL_MS });
          await this.store.lshift(batchKey, ids.length);
          for (const id of ids) if (!kept.photoMessageIds.includes(id)) await this.store.del(keys.message(id));
          if (!justAsked && (asked || imageMessages.length > 0 || texts.some((t) => looksLikeCar('text', t)))) {
            const q = whichCarQuestion(pending.ask.choices.filter((c) => c.id.startsWith('car_which_')).map((c) => c.description ?? c.title));
            await this.deps.ask(sender, q.text, q.ask.choices);
          }
          return;
        }
        pending = { ...pending, details: chosen.details, typedName: chosen.typedName, candidates: undefined, ask: undefined };
      }

      const got = new Map<string, { id: string; bytes: Uint8Array; mimeType: string }>();
      await this.fetchPhotos(imageMessages.map((m) => m.id), got);
      const downloaded = imageMessages.map((m) => got.get(m.id)).filter((p): p is { id: string; bytes: Uint8Array; mimeType: string } => !!p);

      const keyValue = mergeDetails(...texts.map(parseKeyValueText));
      let vision: VisionResult = { details: {}, carPhotoIndexes: [], detailCardIndexes: [] };
      if (downloaded.length > 0 || texts.some((t) => !onlyKeyValueLines(t) && !isNoNumberWord(t))) {
        const images: VisionImage[] = downloaded.map((d, index) => ({ index, bytes: d.bytes, mimeType: d.mimeType }));
        // After "send these in one message", the AI is told what was asked, to place bare numbers.
        const askedFor = pending?.ask?.field === 'many' ? missingFields(pending.details, !!pending.trimId).map((f) => DETAIL_NAMES[f][0]) : undefined;
        vision = await this.deps.read({ texts, images, model: this.cfg.visionModel || undefined, ...(askedFor ? { asked: askedFor } : {}) });
      }

      const session = this.deps.openDealersip(await this.getSession());
      const formHtml = await this.deps.loadForm(session);
      await this.persistCookie(session);
      const trimOptions = parseTrimOptions(formHtml);

      // "cancel" sent while this run was reading: the car is gone, so nothing more is said about it.
      const dropped = async () => (ids.length > 0
        ? (await this.store.lrange(batchKey))[0] !== ids[0]
        : !(await this.store.get(keys.pending(botPhoneId, from))));
      if (await dropped()) {
        log.info('cancelled_while_reading', { leadId });
        return;
      }
      // A make or model typed (or read) wrongly is written the Dealersip way before anything compares it.
      const spell = (d: CarDetails) => spellLikeDealersip(d, trimOptions);
      answer.details = spell(answer.details);
      vision = { ...vision, details: spell(vision.details) };
      // A variant badge read off a photo ("VXI") is not a model.
      if (vision.parts) {
        const read = vision.parts.map((p) => ({ ...p, details: spell(p.details) }));
        const cleaned = badgeAsVariant(read, trimOptions);
        vision = { ...vision, parts: cleaned, details: mergeDetails(...cleaned.map((p) => p.details)) };
      }

      // What this batch says, source by source. Typed "key: value" lines win inside the text part.
      let parts = (vision.parts ?? []).filter((p) => p.source !== 'text');
      const aiText = (vision.parts ?? []).find((p) => p.source === 'text')?.details;
      const plainRead = mergeDetails(...texts.map((t) => parseDealerText(t, !!pending)));
      const plainText = hasCarInfo(aiText ?? {}) ? null : plainRead;
      // The AI read the text but left something out ("32,000 KM"): only the gaps are filled, never the name.
      const gaps = plainText ? null : withoutIdentity(plainRead);
      const textPart = spell(mergeDetails(gaps, plainText, aiText, keyValue));
      parts.push({ source: 'text', details: textPart });

      // Conflict 1: two different cars in one batch (e.g. a Kia card and a Harrier text).
      const typedCar = identify(textPart);
      // The car the dealer wrote comes first: a badly read photo is the usual reason for the second name.
      const isTyped = (car: NonNullable<typeof typedCar>) => Number(!!typedCar && !differentCars(car, typedCar, trimOptions));
      const trusted = trustTypedName(parts, typedCar, trimOptions);
      if (trusted.parts.some((p, i) => p !== parts[i])) {
        parts = trusted.parts;
        vision = { ...vision, parts, details: mergeDetails(...parts.filter((p) => p.source !== 'text').map((p) => p.details), aiText) };
      }
      const mixed = carsInBatch(trusted.forNames, trimOptions).sort((a, b) => isTyped(b) - isTyped(a));
      if (mixed.length === 2 && !pending) {
        // Nothing has to be sent again: the photos are kept and the dealer says which car it is.
        const plate = findRcInText(texts) ?? choosePlate(vision.plates ?? []);
        const candidates = mixed.map((car) => {
          const same = (d: CarDetails) => { const id = identify(d); return !id || !differentCars(id, car, trimOptions); };
          const details = mergeDetails(...parts
            .filter((p) => p.source === 'text' || same(p.details))
            .map((p) => (same(p.details) ? p.details : withoutIdentity(p.details))));
          if (!details.registration && plate) details.registration = plate;
          return { details, ...(typedCar && same(textPart) ? { typedName: nameAsTyped(textPart, texts) } : {}) };
        });
        const photoMessageIds = vision.carPhotoIndexes.map((i) => downloaded[i]?.id).filter((id): id is string => !!id).slice(0, this.cfg.maxPhotos);
        const q = whichCarQuestion(mixed.map((c) => c.label));
        const kept: PendingCar = {
          details: {}, photoMessageIds, askedAt: this.deps.now(), ask: q.ask, candidates,
          ...(texts.some((t) => t.split(/[\n,;]+/).some(isNoNumberWord)) ? { noNumber: true } : {}),
        };
        await this.store.set(keys.pending(botPhoneId, from), JSON.stringify(kept), { ttlMs: PENDING_TTL_MS });
        await this.store.lshift(batchKey, ids.length);
        for (const id of ids) if (!photoMessageIds.includes(id)) await this.store.del(keys.message(id));
        await this.deps.ask(sender, q.text, q.ask.choices);
        log.info('which_car_asked', { leadId, cars: mixed.map((c) => c.label) });
        return;
      }
      if (mixed.length > 0) {
        await this.store.lshift(batchKey, ids.length);
        for (const id of ids) await this.store.del(keys.message(id));
        await this.deps.reply(sender, replies.mixedCars(mixed.map((c) => c.label)));
        log.info('mixed_cars', { leadId, cars: mixed.map((c) => c.label) });
        return;
      }
      const sent = identify(textPart) ?? parts.map((p) => identify(p.details)).find(Boolean) ?? null;

      // Conflict 2: a different car while another one waits for details. The new car wins.
      const notes: string[] = [];
      if (vision.failed && downloaded.length > 0) notes.push(replies.photosNotRead());
      let held = pending;
      // The waiting car is never dropped silently: the new car's messages are set aside, and the dealer
      // finishes the waiting car with "done" (post it) or "cancel" (drop it), then sends the next car.
      if (held && differentCars(identify(held.details), sent, trimOptions)) {
        await this.store.lshift(batchKey, ids.length);
        for (const id of ids) await this.store.del(keys.message(id));
        await this.deps.reply(sender, replies.carWaiting(carTitle(held.details), sent?.label ?? 'the new car'));
        log.info('new_car_held_back', { leadId });
        return;
      }

      // RC number ("rc: MH12AB1234" or a plate written in the text): Dealersip's RC lookup fills
      // VIN, make/model/trim, year, fuel, owners and insurance, so the dealer types much less.
      // No RC written anywhere: use the number plate read from the photos (see choosePlate).
      const plateRc = choosePlate(vision.plates ?? []);
      const rcNumber = normalizeRc(keyValue.registration) ?? findRcInText(texts) ?? normalizeRc(held?.details.registration) ?? plateRc;
      if (rcNumber && rcNumber === plateRc && !normalizeRc(held?.details.registration)) notes.push(replies.plateRead(plateRc));
      const rc = rcNumber ? await this.rcInfo(session, rcNumber, formHtml, asked) : null;
      if (await dropped()) {
        log.info('cancelled_while_reading', { leadId });
        return;
      }
      let fromRc = rc ? rcDetails(rc) : null;
      // Conflict 3: the RC belongs to a different car than the one described: use neither guess.
      const described = sent ?? identify(held?.details);
      const rcMismatch = !!(rc?.found && differentCars(identify(fromRc), described, trimOptions));
      const rcIsNew = !!rc && normalizeRc(held?.details.registration) !== rc.rc;
      const heldVin = plateInVin(held?.details.vin) ? undefined : held?.details.vin; // a real one, not the plate
      if (rcMismatch) {
        notes.push(replies.rcMismatch(rc!.rc, identify(fromRc)?.label ?? 'different car', described?.label ?? 'different car'));
        fromRc = null;
      } else if (rc && !rc.found) {
        // Said once, and again on "done": repeating it above every question confused the dealer.
        if (asked || rcIsNew) notes.push(rc.temporary ? replies.rcUnavailable(rc.rc) : replies.rcNotFound(rc.rc, rc.error));
      } else if (rc?.found && (rcIsNew || (rc.vin && !heldVin))) { // shown once, also when a later retry works
        notes.push(replies.rcFound(rc.rc, [rc.trimName ?? rc.makerModel, rc.year, rc.fuel, rc.vin && `VIN ${rc.vin}`].filter(Boolean).join(', ')));
      }
      const rcColor = fromRc?.exteriorColor;
      if (fromRc) delete fromRc.exteriorColor; // RC colour codes ("PEARL_ARCTIC_WHITE") only fill a gap

      // Priority: typed "key: value" > RC record > AI reading > held car > defaults.
      const details = mergeDetails(
        this.cfg.dealersip.defaultInteriorColor ? { interiorColor: this.cfg.dealersip.defaultInteriorColor } : null,
        gaps,
        held?.details,
        vision.details,
        plainText,
        fromRc,
        keyValue,
        answer.details,
      );
      if (!details.exteriorColor && rcColor) details.exteriorColor = rcColor;
      if (rcMismatch) delete details.registration;
      else if (rcNumber) details.registration = rcNumber; // "MH 12 AB 1234" -> "MH12AB1234"
      // No chassis number known: the number plate takes its place, so the dealer is never asked for a VIN
      // once the plate is known. A real VIN that a later RC check finds replaces it.
      // Only a whole plate counts ("MH49" is half of one), and a VIN too short for the website is no VIN.
      if (!details.vin || details.vin.length < 11 || plateInVin(details.vin)) {
        const plate = normalizeRc(details.registration);
        if (plate) details.vin = plateAsVin(plate);
        else delete details.vin;
      }
      // A corrected model ("model: Mahindra Thar LX") drops the variant read for the old model.
      if ((keyValue.model || answer.details.model) && !keyValue.variant) delete details.variant;
      // Conflict 4: a price that cannot be right (Rs 100, Rs 50 crore) is never posted.
      if (priceLooksWrong(details.price)) {
        notes.push(replies.priceLooksWrong(details.price!));
        delete details.price;
      }

      // Conflict 6: a photo whose badge shows another make (a Kia photo with a Tata Harrier) is not
      // put on this listing; the dealer is told.
      const carMake = identify(details)?.make;
      const otherMake = new Set((vision.parts ?? [])
        .filter((p) => p.source === 'photo' && p.index !== undefined && carMake && identify(p.details)?.make && identify(p.details)!.make !== carMake)
        .map((p) => p.index!));
      if (otherMake.size > 0) {
        const labels = [...new Set([...otherMake].map((i) => identify((vision.parts ?? []).find((p) => p.index === i)!.details)?.label).filter(Boolean))];
        const label = labels.length > 0 ? labels.join(' or ') : 'another car';
        notes.push(replies.photosNotUsed(otherMake.size, label));
      }
      const newPhotos = vision.carPhotoIndexes.filter((i) => !otherMake.has(i)).map((i) => downloaded[i]).filter(Boolean);
      const photoIds = Array.from(new Set([...(held?.photoMessageIds ?? []), ...newPhotos.map((p) => p.id)])).slice(0, this.cfg.maxPhotos);
      // "model: Hyundai Alcazar ..." after an earlier Maruti car: the new model names another make,
      // so the old make must not stick to it.
      if (keyValue.model && !keyValue.make && details.make) {
        const first = tokens(keyValue.model)[0];
        const makes = new Set(trimOptions.map((o) => tokens(o.name)[0]));
        if (first && makes.has(first) && !tokens(details.make).includes(first)) delete details.make;
      }
      // Dealersip resolves the RC to its own trim; a "model:" typed by the dealer still overrides it.
      const typedModel = !!(keyValue.model || answer.details.model);
      const sameCar = !held?.details.registration || !details.registration || normalizeRc(held.details.registration) === details.registration;
      const chosenBefore = !!(held?.picked && held.trimId && sameCar);
      let trim = null as ReturnType<typeof matchTrim>;
      if (answer.trim) {
        trim = { trim: answer.trim, score: 100 };
      } else if (typedModel) {
        trim = matchTrim(trimOptions, details);
      } else if (chosenBefore) {
        trim = { trim: { id: held!.trimId!, name: held!.trimName ?? '' }, score: 100 };
      } else if (rc?.trimId && !rcMismatch) {
        trim = { trim: trimOptions.find((o) => o.id === rc.trimId) ?? { id: rc.trimId, name: rc.trimName ?? '' }, score: 100 };
      } else if (held?.trimId) {
        trim = { trim: { id: held.trimId, name: held.trimName ?? '' }, score: 100 };
      } else {
        trim = matchTrim(trimOptions, details);
      }
      if (trim && trim.score === 100) delete details.variant;
      const picked = !!answer.trim || (typedModel && trim?.score === 100) || chosenBefore;
      // The RC names another variant than the one the dealer chose: say which one will be posted.
      if (picked && trim && rc?.found && !rcMismatch && rc.trimId && rc.trimId !== trim.trim.id && (rcIsNew || !heldVin)) {
        notes.push(replies.modelKept(trim.trim.name));
      }
      const title = trim ? [details.year, trim.trim.name].filter(Boolean).join(' ') : carTitle(details);
      // The dealer chose "Other" and typed a model Dealersip does not have. Asking again would go
      // round for ever, so the typed name is used and the car goes to Facebook / Instagram only.
      const typingOwn = !!held?.otherModel && typedModel;
      const typedName = answer.details.model ? carTitle({ ...details, year: undefined }) : nameAsTyped(textPart, texts) ?? held?.typedName;
      if (answer.ownName && typedName) { // the dealer's own words, without what a photo added
        if (!typedName.toLowerCase().startsWith((details.make ?? '').toLowerCase())) delete details.make;
        details.model = typedName;
        delete details.variant;
      }
      const ownModel = !trim && (!!held?.ownModel || !!answer.ownName || (typingOwn && !inTrimList(details.model, trimOptions)));
      if (ownModel && !held?.ownModel) notes.push(replies.ownModel(carTitle(details)));
      // The picked list model says another car than the dealer wrote: only the website gets the list name.
      const fromList = !!answer.trim || (chosenBefore && !typedModel);
      const postName = !trim ? carTitle({ ...details, year: undefined })
        : fromList && saysAnotherCar(typedName, trim.trim.name, trimOptions) ? typedName! : trim.trim.name;
      const nameNote = trim && postName !== trim.trim.name ? replies.socialName(postName, trim.trim.name) : null;
      // No RC and no VIN, and the dealer said so: post to Facebook / Instagram only (no website listing).
      // Remembered on the pending car: the "no number" text is only in the message that said it.
      // "no number" is an answer to the open RC / VIN question, so it is never "nothing new".
      // Also as one part of a line: "4.4 lakh, 54000 km, no vin".
      const saidNoNumber = texts.some((t) => t.split(/[\n,;]+/).some(isNoNumberWord));
      const noNumber = !!held?.noNumber || saidNoNumber;
      // The website refuses a car without a VIN ("VIN is required"), even with its RC number.
      // "no number" = no VIN: such a car goes to Facebook / Instagram only.
      const socialOnly = ownModel || (noNumber && !details.vin);
      const missing = missingFields(details, !!trim || ownModel).filter((f) => !(socialOnly && f === 'vin'));
      // Client number: asked once per car, after the details, before the posting menu. Stored on the
      // car (Dealersip note, completion message). Never posted to website / Facebook / Instagram.
      let client = held?.client;
      let clientDone = !!held?.clientDone;
      if (answer.client === 'skip') { client = undefined; clientDone = true; }
      else if (answer.client) { client = answer.client; clientDone = true; }

      const keep = (ask?: Ask): PendingCar => ({
        details, photoMessageIds: photoIds, askedAt: this.deps.now(), ask,
        ...(noNumber ? { noNumber: true } : {}),
        ...(ownModel ? { ownModel: true } : {}),
        // Kept until a model is typed: a price sent in between does not lose the choice.
        ...((answer.other && held?.ask?.field === 'model') || (held?.otherModel && !typedModel) ? { otherModel: true } : {}),
        ...(typedName ? { typedName } : {}),
        ...(client ? { client } : {}),
        ...(clientDone ? { clientDone: true } : {}),
        ...(trim && trim.score === 100 ? { trimId: trim.trim.id, trimName: trim.trim.name } : {}),
        ...(picked ? { picked: true } : {}),
      });

      // Bot-to-bot loop guard: the sender's phone may run its own auto-reply bot ("Thanks for your
      // message..."). Never answer a batch that holds no car, and never repeat the same question
      // when nothing new arrived, unless the dealer explicitly sent "done".
      const nothingFound = !held && newPhotos.length === 0 && !hasCarInfo(details);
      // A car-like message (photo, details, RC, make) during an open question gets the question again;
      // an auto-reply bot's text does not.
      const carLike = imageMessages.length > 0 || texts.some((t) => looksLikeCar('text', t));
      // A short reply with numbers to "send these in one message" that could not be read is asked
      // again, never ignored. A phone number in it means an auto-reply, which gets no answer.
      const triedToAnswer = held?.ask?.field === 'many' && texts.some((t) => t.length <= 60 && /\d/.test(t) && !/\d{10}/.test(t));
      const nothingNew = !!held && !asked && !answer.any && !saidNoNumber && !triedToAnswer && !(held.ask && carLike) && sameJson(held.details, details) && sameJson(held.photoMessageIds, photoIds);
      if (missing.length > 0 && (nothingFound || nothingNew)) {
        await this.store.lshift(batchKey, ids.length);
        for (const id of ids) await this.store.del(keys.message(id));
        if (nothingFound && (await this.store.lrange(batchKey)).length === 0) await this.store.srem(keys.active, senderId(sender));
        log.info(nothingFound ? 'ignored_no_car' : 'ignored_nothing_new', { leadId, messages: ids.length });
        return;
      }

      // What to ask next: a field the dealer chose to change, "Other" for the same field, the change
      // list, or the first missing detail. One question at a time.
      let question: Question | null = null;
      const lastField = held?.ask?.field;
      if (answer.changeField) question = questionFor(answer.changeField, { modelOptions: modelChoiceOptions(trimOptions, details, 9), modelGiven: details.model });
      else if (answer.other && lastField && lastField !== 'many' && lastField !== 'whichCar' && lastField !== 'confirm' && lastField !== 'change' && lastField !== 'client' && lastField !== 'clientNumber') question = questionFor(lastField, { noChoices: true });
      else if (answer.action === 'change') question = changeQuestion();
      else if (missing.length > 0) {
        const field = ASK_ORDER.find((f) => missing.includes(f))!;
        // Same question still open after "Other": keep asking it without options.
        const typing = lastField === field && held?.ask?.choices.length === 0;
        const modelOptions = field === 'model' ? modelChoiceOptions(trimOptions, details, 9) : [];
        // Several typed details are asked together. A list of models to tap is asked on its own.
        if (missing.length > 1 && modelOptions.length === 0) question = manyQuestion(ASK_ORDER.filter((f) => missing.includes(f)));
        else question = questionFor(field, { rc: details.registration, modelOptions, modelGiven: details.model ? carTitle(details) : undefined, ownName: details.model && missingFromList(typedName, modelOptions) ? typedName : undefined, noChoices: typing && field !== 'model' && field !== 'price' && field !== 'kilometers' && field !== 'year' && field !== 'vin' });
      }
      if (question) {
        await this.store.set(keys.pending(botPhoneId, from), JSON.stringify(keep(question.ask)), { ttlMs: PENDING_TTL_MS });
        await this.store.lshift(batchKey, ids.length);
        for (const id of ids) if (!photoIds.includes(id)) await this.store.del(keys.message(id));
        await this.deps.ask(sender, replies.questionMessage(title, summaryLine(details, trim?.trim.name ?? null, photoIds.length), notes, question.text), question.ask.choices);
        log.info('waiting_for_details', { leadId, missing, asking: question.ask.field });
        return;
      }

      // Client number step: "1" add (then the number is typed), "2" skip. Not optional: the car waits here.
      if (this.cfg.askClient && (!clientDone || answer.clientTyping)) {
        const typingNumber = !!answer.clientTyping || (lastField === 'clientNumber' && !answer.client);
        const cq = typingNumber ? clientNumberQuestion(socialOnly) : clientQuestion(socialOnly);
        await this.store.set(keys.pending(botPhoneId, from), JSON.stringify(keep(cq.ask)), { ttlMs: PENDING_TTL_MS });
        await this.store.lshift(batchKey, ids.length);
        for (const id of ids) if (!photoIds.includes(id)) await this.store.del(keys.message(id));
        await this.deps.ask(sender, replies.questionMessage(title, summaryLine(details, trim?.trim.name ?? null, photoIds.length), notes, cq.text), cq.ask.choices);
        log.info('waiting_for_client', { leadId, typingNumber });
        return;
      }

      // Everything is there. Show it and ask before posting, unless the dealer already said "post"
      // (or "done" on the summary), or confirmation is switched off. A car without a VIN goes to
      // Facebook and Instagram at once: there is no website choice to make.
      const confirmed = socialOnly || answer.action === 'post' || (asked && lastField === 'confirm') || !this.cfg.confirmBeforePost;
      if (!confirmed) {
        const q = confirmQuestion();
        await this.store.set(keys.pending(botPhoneId, from), JSON.stringify(keep(q.ask)), { ttlMs: PENDING_TTL_MS });
        await this.store.lshift(batchKey, ids.length);
        await this.deps.ask(sender, replies.readyToPost({
          trimName: trim!.trim.name, year: details.year, price: details.price!, kilometers: details.kilometers!,
          color: details.exteriorColor, interior: details.interiorColor, rc: details.registration, vin: details.vin, photos: photoIds.length, owners: details.owners, insurance: details.insurance,
          client, notes: nameNote ? [...notes, nameNote] : notes,
        }) + '\n\n' + q.text, q.ask.choices);
        log.info('waiting_for_confirm', { leadId });
        return;
      }

      // Conflict 5: the dealer sent a correction while this run was reading: read again first.
      if ((await this.store.lrange(batchKey)).length > ids.length) {
        log.info('rerun_for_new_messages', { leadId });
        this.schedule(sender, 0, asked);
        return;
      }

      if (socialOnly) {
        await this.deps.reply(sender, replies.posting()).catch((e) => log.warn('reply_failed', { error: e }));
        await this.store.del(keys.pending(botPhoneId, from));
        await this.store.lshift(batchKey, ids.length);
        if ((await this.store.lrange(batchKey)).length === 0) await this.store.srem(keys.active, senderId(sender));
        const inMemory = new Map(newPhotos.map((p) => [p.id, p]));
        const socialPhotos: FacebookPhoto[] = [];
        for (const id of photoIds) {
          try {
            const photo = inMemory.get(id) ?? { id, ...(await this.deps.download(id)) };
            const ext = /png/i.test(photo.mimeType) ? 'png' : 'jpg';
            socialPhotos.push({ bytes: photo.bytes, mimeType: photo.mimeType, name: `NONUM-${socialPhotos.length + 1}.${ext}`, messageId: id });
          } catch (error) {
            log.warn('social_photo_failed', { leadId, messageId: id, error });
          }
        }
        for (const id of ids) await this.store.del(keys.message(id));
        const day = indiaDate(this.deps.now());
        const stockNumber = `NONUM${day.compact}${String(this.deps.now() % 100000).padStart(5, '0')}`;
        const caption = carCaption({
          trimName: postName, year: details.year, price: details.price!,
          kilometers: details.kilometers!, color: details.exteriorColor, rc: details.registration, link: null,
        });
        const socialNote = await this.postSocial(caption, socialPhotos, null, stockNumber, answer.channels ?? { facebook: true, instagram: true }, senderId(sender));
        await this.deps.reply(sender, `*${title}*\n*Not listed on the website* (${ownModel ? 'model not in the Dealersip list' : details.registration ? 'no VIN' : 'no RC or VIN'}).${client ? `\n*Client:* ${client}` : ''}\n${socialNote ?? ''}`);
        await this.sendStoryCard(sender, details, postName, socialPhotos, wasSent(socialNote));
        await this.recordStock(sender, stockRowFor(details, postName, stockNumber, null, day.iso), socialPhotos);
        await this.store.del(keys.mode(sender.botPhoneId, sender.from)); // car posted: next message shows the menu
        log.info('social_only_posted', { leadId, photos: socialPhotos.length });
        return;
      }

      // A car is known by its VIN and by its RC number: either one already listed means listed.
      const vin = details.vin?.toUpperCase();
      const carNumbers = [vin, details.registration?.toUpperCase()].filter(Boolean) as string[];
      const listedBefore = await Promise.all(carNumbers.map((n) => this.store.sismember(keys.vins, n)));
      if (listedBefore.some(Boolean)) {
        await this.store.del(keys.pending(botPhoneId, from));
        await this.store.lshift(batchKey, ids.length);
        await this.store.srem(keys.active, senderId(sender));
        // Already on the website: the website is not posted again, but Facebook / Instagram still get it when chosen.
        const channels = answer.channels ?? { facebook: false, instagram: false };
        let socialNote: string | null = null;
        if (channels.facebook || channels.instagram) {
          const inMemory = new Map(newPhotos.map((p) => [p.id, p]));
          const socialPhotos: FacebookPhoto[] = [];
          for (const id of photoIds) {
            try {
              const photo = inMemory.get(id) ?? { id, ...(await this.deps.download(id)) };
              const ext = /png/i.test(photo.mimeType) ? 'png' : 'jpg';
              socialPhotos.push({ bytes: photo.bytes, mimeType: photo.mimeType, name: `SOCIAL-${socialPhotos.length + 1}.${ext}`, messageId: id });
            } catch (error) {
              log.warn('social_photo_failed', { leadId, messageId: id, error });
            }
          }
          const day = indiaDate(this.deps.now());
          const stockNumber = `SOCIAL${day.compact}${String(this.deps.now() % 100000).padStart(5, '0')}`;
          const caption = carCaption({
            trimName: postName, year: details.year, price: details.price!,
            kilometers: details.kilometers!, color: details.exteriorColor, rc: details.registration, link: null,
          });
          socialNote = await this.postSocial(caption, socialPhotos, null, stockNumber, channels, senderId(sender));
        }
        for (const id of ids) await this.store.del(keys.message(id));
        await this.deps.reply(sender, replies.alreadyListed(title, vin ? `VIN ${vin}` : `RC ${details.registration}`, client) + (socialNote ? `\n\n${socialNote}` : ''));
        log.info('already_listed_social', { leadId, social: !!socialNote });
        return;
      }

      await this.deps.reply(sender, replies.posting()).catch((e) => log.warn('reply_failed', { error: e }));

      // Stock number "W" + yymmdd + 3-digit counter = 10 chars (Dealersip's limit). Dealersip refuses
      // a number it already has (e.g. after the counter was reset), so try the next one.
      const day = indiaDate(this.deps.now());
      let stockNumber = '';
      let pid = 0;
      for (let attempt = 0; ; attempt++) {
        const n = await this.store.incr(keys.stock(day.compact));
        stockNumber = `W${day.compact}${String(n % 1000).padStart(3, '0')}`;
        try {
          pid = await this.deps.create(session, this.cfg.dealersip, { details, trimId: trim!.trim.id, stockNumber, purchaseDate: day.iso, client }, formHtml);
          break;
        } catch (error) {
          const duplicate = error instanceof DealersipError && /duplicate stock number/i.test(error.message);
          if (!duplicate || attempt >= 30) throw error;
        }
      }
      // The car now exists in Dealersip: clear the batch first so nothing can post it twice.
      for (const n of carNumbers) await this.store.sadd(keys.vins, n);
      await this.store.del(keys.pending(botPhoneId, from));
      await this.store.lshift(batchKey, ids.length);
      if ((await this.store.lrange(batchKey)).length === 0) await this.store.srem(keys.active, senderId(sender));

      const inMemory = new Map(newPhotos.map((p) => [p.id, p]));
      let uploaded = 0;
      const fbPhotos: FacebookPhoto[] = [];
      await this.fetchPhotos(photoIds, inMemory);
      // Uploaded one at a time: the website keeps them in the order they arrive (the first is the cover).
      for (const [i, id] of photoIds.entries()) {
        try {
          const photo = inMemory.get(id) ?? { id, ...(await this.deps.download(id)) };
          const ext = /png/i.test(photo.mimeType) ? 'png' : 'jpg';
          const name = `${stockNumber}-${i + 1}.${ext}`;
          await this.deps.upload(session, pid, photo.bytes, name, photo.mimeType);
          fbPhotos.push({ bytes: photo.bytes, mimeType: photo.mimeType, name, messageId: id });
          uploaded++;
        } catch (error) {
          log.warn('photo_upload_failed', { leadId, pid, messageId: id, error });
        }
      }
      for (const id of ids) await this.store.del(keys.message(id));

      await this.persistCookie(session);
      const link = listingUrl(this.cfg.dealersip.siteUrl, details.make, trim!.trim.name, pid);
      const socialCaption = carCaption({
        trimName: postName, year: details.year, price: details.price!, kilometers: details.kilometers!,
        color: details.exteriorColor, rc: details.registration, link,
      });
      const channels = answer.channels ?? { facebook: true, instagram: true };
      const socialNote = await this.postSocial(socialCaption, fbPhotos, link, stockNumber, channels, senderId(sender));
      await this.deps.reply(sender, replies.listed({
        trimName: trim!.trim.name, year: details.year, price: details.price!, kilometers: details.kilometers!,
        color: details.exteriorColor, rc: details.registration, pid, uploaded, photos: photoIds.length, link, client,
        notes: [...notes.filter((n) => !n.startsWith('*From RC')), ...(nameNote ? [nameNote] : []), ...(socialNote ? [socialNote] : [])],
      }));
      await this.sendStoryCard(sender, details, postName, fbPhotos, true);
      await this.recordStock(sender, stockRowFor(details, postName, stockNumber, link, day.iso));
      await this.store.del(keys.mode(sender.botPhoneId, sender.from)); // car posted: next message shows the menu
      log.info('listed', { leadId, pid, trimId: trim!.trim.id, photos: uploaded });
    } catch (error) {
      if (error instanceof DealersipSessionExpiredError) {
        await this.store.sadd(keys.waiting, senderId(sender));
        log.error('session_expired_batch_waiting', { leadId });
        if (this.sessionAlive) await this.keepAliveTick();
        return;
      }
      log.error('listing_failed', { leadId, error, detail: error instanceof DealersipError ? error.detail : undefined });
      // When the website says why it refused the car, the dealer is told, not just "system problem".
      const refused = error instanceof DealersipError ? /rejected the listing: (.+)/.exec(error.message)?.[1] : undefined;
      await this.deps.reply(sender, refused ? replies.websiteRefused(refused) : replies.systemError())
        .catch(() => {});
    } finally {
      if ((await this.store.get(lockKey)) === token) await this.store.del(lockKey);
    }
  }
}

function cookieValue(header: string, name: string): string | null {
  const m = header.split(';').map((p) => p.trim()).find((p) => p.startsWith(`${name}=`));
  return m ? m.slice(name.length + 1) : null;
}
