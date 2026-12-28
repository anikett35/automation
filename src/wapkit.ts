// Talks to Wapkit (the WhatsApp platform) through its public interfaces only:
//   - incoming: the `message.received` webhook, signed with X-Wapkit-Signature
//     (HMAC-SHA256 hex of the raw body, keyed by the webhook's secret)
//   - GET  /api/v1/media/:messageId   the photo of an inbound message (API key)
//   - POST /api/v1/messages/send      reply to the dealer (API key)

import crypto from 'node:crypto';

export interface WapkitMessage {
  id: string;
  leadId: string;
  direction: string;
  channel: string | null;
  /** Text, or the caption / "📎 Image received" for media. */
  content: string;
  type: string;
  createdAt: string | null;
}

export interface WapkitLead {
  id: string;
  phoneNumber: string | null;
  botPhoneId: string | null;
  name: string | null;
}

export interface MessageReceivedEvent {
  event: 'message.received';
  timestamp: string;
  data: { message: WapkitMessage; lead: WapkitLead };
}

/** Constant-time check of X-Wapkit-Signature. False when the secret or header is missing. */
export function verifySignature(secret: string, rawBody: string, header: string | null | undefined): boolean {
  if (!secret || !header) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const given = header.trim().toLowerCase();
  if (given.length !== expected.length || !/^[a-f0-9]+$/.test(given)) return false;
  return crypto.timingSafeEqual(Buffer.from(given, 'hex'), Buffer.from(expected, 'hex'));
}

/** Parses a webhook body; null unless it is a well-formed message.received event. */
export function parseMessageReceived(rawBody: string): MessageReceivedEvent | null {
  let body: unknown;
  try { body = JSON.parse(rawBody); } catch { return null; }
  const b = body as Partial<MessageReceivedEvent>;
  if (b?.event !== 'message.received') return null;
  const m = b.data?.message;
  const l = b.data?.lead;
  if (!m || typeof m.id !== 'string' || !l || typeof l.id !== 'string') return null;
  return b as MessageReceivedEvent;
}

export class WapkitError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'WapkitError';
  }
}

export class WapkitClient {
  constructor(private readonly baseUrl: string, private readonly apiKey: string, private readonly fetcher: typeof fetch = fetch) {}

  private headers(extra: Record<string, string> = {}) {
    return { Authorization: `Bearer ${this.apiKey}`, ...extra };
  }

  /** The file of an inbound media message. */
  async getMedia(messageId: string): Promise<{ bytes: Uint8Array; mimeType: string }> {
    const res = await this.fetcher(`${this.baseUrl}/api/v1/media/${encodeURIComponent(messageId)}`, { headers: this.headers() });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new WapkitError(`Wapkit media ${messageId}: HTTP ${res.status} ${detail.slice(0, 200)}`, res.status);
    }
    return { bytes: new Uint8Array(await res.arrayBuffer()), mimeType: res.headers.get('content-type') || 'image/jpeg' };
  }

  /** Sends a WhatsApp text in the dealer's conversation. Returns Wapkit's response. */
  /** Sends one photo with a caption (Wapkit `media` message). The URL must be public. */
  async sendImage(leadId: string, botPhoneId: string, url: string, caption: string): Promise<unknown> {
    const res = await this.fetcher(`${this.baseUrl}/api/v1/messages/send`, {
      method: 'POST',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ leadId, botPhoneId, type: 'media', media: { type: 'image', url, caption } }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new WapkitError(`Wapkit send: HTTP ${res.status} ${JSON.stringify(body).slice(0, 200)}`, res.status);
    return body;
  }

  async sendText(leadId: string, botPhoneId: string, text: string): Promise<unknown> {
    const res = await this.fetcher(`${this.baseUrl}/api/v1/messages/send`, {
      method: 'POST',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ leadId, botPhoneId, type: 'text', text }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new WapkitError(`Wapkit send: HTTP ${res.status} ${JSON.stringify(body).slice(0, 200)}`, res.status);
    return body;
  }

  /**
   * Text with tap options: WhatsApp reply buttons (up to 3 short options) or a list (up to 10).
   * Needs Wapkit's `type: "interactive"` send; callers fall back to numbered text on an error.
   */
  async sendOptions(leadId: string, botPhoneId: string, text: string, options: Array<{ id: string; title: string; description?: string }>, buttonText = 'Choose'): Promise<unknown> {
    const res = await this.fetcher(`${this.baseUrl}/api/v1/messages/send`, {
      method: 'POST',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ leadId, botPhoneId, type: 'interactive', text, options, buttonText }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new WapkitError(`Wapkit send options: HTTP ${res.status} ${JSON.stringify(body).slice(0, 200)}`, res.status);
    return body;
  }

  /**
   * Switches Wapkit's AI agent on or off for one contact. Wapkit never answers a contact that has
   * the "no-ai" tag. Removal is exact, so the spellings people type by hand are listed too.
   */
  async setAi(leadId: string, on: boolean): Promise<void> {
    const res = await this.fetcher(`${this.baseUrl}/api/v1/leads/${encodeURIComponent(leadId)}/tags`, {
      method: 'POST',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(on ? { remove: ['no-ai', 'No-AI', 'NO-AI'] } : { add: ['no-ai'] }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new WapkitError(`Wapkit tags: HTTP ${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`, res.status);
  }

  /** Sends a WhatsApp text to a phone number (used for alerts). */
  /**
   * Text to a number. `fallbackTemplate` is sent instead when the number has not messaged in the
   * last 24 hours (WhatsApp then allows only an approved template).
   */
  async sendTextTo(to: string, botPhoneId: string, text: string, fallbackTemplate?: { name: string; language: string; params: string[] }): Promise<unknown> {
    const res = await this.fetcher(`${this.baseUrl}/api/v1/messages/send`, {
      method: 'POST',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ to, botPhoneId, type: 'text', text, ...(fallbackTemplate ? { fallbackTemplate } : {}) }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new WapkitError(`Wapkit send: HTTP ${res.status} ${JSON.stringify(body).slice(0, 200)}`, res.status);
    return body;
  }
}
