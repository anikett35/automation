// Settings of the car-listing automation, all from environment variables (see .env.example).
//
// This service is separate from Wapkit. Wapkit sends it every inbound WhatsApp message through
// its `message.received` webhook; the service answers through Wapkit's public API.

export interface Seller {
  partyId: number;
  name: string;
  address: string;
  city: string;
  state: string;
  postalCode: string;
  phone: string;
}

export interface Config {
  port: number;
  /** Protects the /admin endpoints. */
  adminToken: string;
  wapkit: {
    baseUrl: string;
    apiKey: string;
    /** Secret of the Wapkit webhook (Settings → Webhooks); verifies X-Wapkit-Signature. */
    webhookSecret: string;
    /** Send options as WhatsApp buttons/lists (needs Wapkit's interactive send). Off = numbered text. */
    interactive: boolean;
    /** Wapkit/Meta phone number ids that receive cars (e.g. +91 98230 15151 = 1275683485624949). */
    botPhoneIds: string[];
  };
  /** Numbers (digits) allowed to send cars. Empty = nobody. */
  allowedSenders: string[];
  /** Show a summary with "Post now / Change / Cancel" before posting (CONFIRM_BEFORE_POST, default on). */
  confirmBeforePost: boolean;
  /** Ask for the client's number on each car (ASK_CLIENT_NUMBER, default on). Stored internally only. */
  askClient: boolean;
  /** A batch is processed after this long without a new message from the sender. */
  batchIdleMs: number;
  /** Wait before re-checking a failed keep-alive (tests set 0). */
  keepAliveRetryMs?: number;
  dealersip: {
    baseUrl: string;
    seller: Seller;
    /** Used only when the dealer does not send an interior colour. Empty = ask. */
    defaultInteriorColor: string;
    listingStatus: 'P' | 'D';
    sellingMarginPercent: number;
    siteUrl: string;
  };
  /** Empty = the vision provider's default model. */
  visionModel: string;
  facebook: { pageId: string; token: string; apiVersion: string };
  /** Make.com webhook for posting to Facebook (MAKE_WEBHOOK_URL, MAKE_API_KEY). Empty = off. */
  make: { webhookUrl: string; webhookUrlInstagram: string; apiKey: string };
  /** Public base URL of this service, used for photo links sent to Make (MEDIA_BASE_URL). */
  mediaBaseUrl: string;
  maxPhotos: number;
  /** Optional number that gets a WhatsApp alert (with a login link) when the Dealersip login is lost. */
  alertTo: string;
  /** Approved WhatsApp template for the login alert when the 24-hour window is closed; its one
   *  variable {{1}} is the login link. Empty = only a plain text alert (fails outside the window). */
  alertTemplate: { name: string; language: string };
  /** Capital Cars stock sheet (STOCK_SHEET_URL, STOCK_SHEET_SECRET, WAPKIT_INVENTORY_SYNC_URL). Empty url = off. */
  sheet: { url: string; secret: string; wapkitSyncUrl: string };
  /** The dealer's public pages, shown after a car is sent there. */
  pages: { facebook: string; instagram: string };
  /** This service's address as reachable from a phone, for the login link. Empty = no link. */
  publicUrl: string;
  /** Run the login-link Chrome without a window (Dealersip's captcha may refuse it). */
  loginBrowserHeadless: boolean;
  redisUrl: string;
  /** File used for state when REDIS_URL is not set. */
  stateFile: string;
}

const DEFAULT_SELLER: Seller = {
  // "Capital Cars" party in the CAPITAL CARS Dealersip account (/Inventory/SellerPartyLookup).
  partyId: 1,
  name: 'Capital Cars',
  address: '542F+RV6, Parekh Rd, Near Lakadganj Garden, Lakadganj',
  city: 'Nagpur',
  state: 'Maharashtra',
  postalCode: '440008',
  phone: '',
};

function list(value: string | undefined): string[] {
  return (value ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}

function int(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** Digits only, without leading 0s. "+91 98230 15151" -> "919823015151". */
export function normalizePhone(value: string | null | undefined): string {
  return String(value ?? '').replace(/\D/g, '').replace(/^0+/, '');
}

/** Same number when the last 10 digits match (with or without country code). */
export function samePhone(a: string, b: string): boolean {
  const x = normalizePhone(a);
  const y = normalizePhone(b);
  return !!x && !!y && x.slice(-10) === y.slice(-10);
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  return {
    port: int(env.PORT, 4100),
    adminToken: env.ADMIN_TOKEN ?? '',
    wapkit: {
      baseUrl: (env.WAPKIT_BASE_URL || 'https://wapkit.spedrix.com').replace(/\/+$/, ''),
      apiKey: env.WAPKIT_API_KEY ?? '',
      webhookSecret: env.WAPKIT_WEBHOOK_SECRET ?? '',
      botPhoneIds: list(env.WAPKIT_BOT_PHONE_IDS),
      interactive: env.WAPKIT_INTERACTIVE === '1' || env.WAPKIT_INTERACTIVE === 'true',
    },
    allowedSenders: list(env.ALLOWED_SENDERS).map(normalizePhone).filter(Boolean),
    batchIdleMs: int(env.BATCH_IDLE_SECONDS, 180) * 1000,
    confirmBeforePost: !(env.CONFIRM_BEFORE_POST === '0' || env.CONFIRM_BEFORE_POST === 'false'),
    askClient: !(env.ASK_CLIENT_NUMBER === '0' || env.ASK_CLIENT_NUMBER === 'false'),
    dealersip: {
      baseUrl: (env.DEALERSIP_BASE_URL || 'https://app.dealersip.com').replace(/\/+$/, ''),
      seller: {
        partyId: int(env.DEALERSIP_SELLER_PARTY_ID, DEFAULT_SELLER.partyId),
        name: env.DEALERSIP_SELLER_NAME || DEFAULT_SELLER.name,
        address: env.DEALERSIP_SELLER_ADDRESS || DEFAULT_SELLER.address,
        city: env.DEALERSIP_SELLER_CITY || DEFAULT_SELLER.city,
        state: env.DEALERSIP_SELLER_STATE || DEFAULT_SELLER.state,
        postalCode: env.DEALERSIP_SELLER_POSTAL_CODE || DEFAULT_SELLER.postalCode,
        phone: env.DEALERSIP_SELLER_PHONE || DEFAULT_SELLER.phone,
      },
      defaultInteriorColor: env.DEALERSIP_DEFAULT_INTERIOR_COLOR ?? '',
      listingStatus: env.DEALERSIP_LISTING_STATUS === 'D' ? 'D' : 'P',
      sellingMarginPercent: int(env.DEALERSIP_SELLING_MARGIN_PERCENT, 0),
      siteUrl: env.DEALERSIP_SITE_URL ?? '',
    },
    visionModel: env.VISION_MODEL ?? '',
    facebook: { pageId: (env.FB_PAGE_ID ?? '').trim(), token: (env.FB_PAGE_TOKEN ?? '').trim(), apiVersion: (env.FB_API_VERSION || 'v27.0').trim() },
    make: { webhookUrl: (env.MAKE_WEBHOOK_URL ?? '').trim(), webhookUrlInstagram: (env.MAKE_WEBHOOK_URL_INSTAGRAM ?? '').trim(), apiKey: (env.MAKE_API_KEY ?? '').trim() },
    mediaBaseUrl: (env.MEDIA_BASE_URL ?? '').trim().replace(/\/+$/, ''),
    maxPhotos: Math.min(int(env.MAX_PHOTOS, 10), 20),
    alertTo: normalizePhone(env.ALERT_TO),
    alertTemplate: { name: env.ALERT_TEMPLATE ?? '', language: env.ALERT_TEMPLATE_LANGUAGE || 'en' },
    sheet: { url: (env.STOCK_SHEET_URL ?? '').trim(), secret: (env.STOCK_SHEET_SECRET ?? '').trim(), wapkitSyncUrl: (env.WAPKIT_INVENTORY_SYNC_URL ?? '').trim() },
    pages: { facebook: env.FACEBOOK_PAGE_URL || 'https://www.facebook.com/capitalcarsngp', instagram: env.INSTAGRAM_PAGE_URL || 'https://www.instagram.com/capitalcars_nagpur' },
    publicUrl: (env.PUBLIC_URL ?? '').replace(/\/+$/, ''),
    loginBrowserHeadless: env.LOGIN_BROWSER_HEADLESS === '1' || env.LOGIN_BROWSER_HEADLESS === 'true',
    redisUrl: env.REDIS_URL ?? '',
    stateFile: env.STATE_FILE || 'state/automation-state.json',
  };
}

/** Problems that stop the service from working; logged at startup. */
export function configProblems(cfg: Config): string[] {
  const p: string[] = [];
  if (!cfg.wapkit.apiKey) p.push('WAPKIT_API_KEY is not set (needed to read photos and reply).');
  if (!cfg.wapkit.webhookSecret) p.push('WAPKIT_WEBHOOK_SECRET is not set (webhooks cannot be verified, so all are rejected).');
  if (cfg.wapkit.botPhoneIds.length === 0) p.push('WAPKIT_BOT_PHONE_IDS is not set (no number is watched).');
  if (cfg.allowedSenders.length === 0) p.push('ALLOWED_SENDERS is not set (nobody can send cars).');
  if (!cfg.adminToken) p.push('ADMIN_TOKEN is not set (/admin endpoints are disabled).');
  return p;
}

/** True when a message from `from` to `botPhoneId` is a car for this service. */
export function isCarSender(cfg: Config, botPhoneId: string | null | undefined, from: string | null | undefined): boolean {
  if (!botPhoneId || !from) return false;
  if (!cfg.wapkit.botPhoneIds.includes(String(botPhoneId))) return false;
  return cfg.allowedSenders.some((allowed) => samePhone(allowed, from));
}
