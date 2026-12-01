// Sends a listed car to a Make.com custom webhook. Make then posts it to the Facebook Page
// (official Facebook connection inside Make). The webhook is protected by an API key header.

export interface MakeConfig {
  /** Make webhook of the Facebook scenario (posts only to Facebook). Empty = off. */
  webhookUrl: string;
  /** Make webhook of the Instagram scenario (posts only to Instagram). Empty = Instagram off. */
  webhookUrlInstagram: string;
  /** Sent as the x-make-apikey header (the key set on the webhook in Make). */
  apiKey: string;
}

export interface MakePayload {
  caption: string;
  link: string | null;
  stockNumber: string;
  /** Public URLs of the car photos (see media-store.ts). */
  photos: string[];
  /** First photo URL alone, for Make steps that take one image (Instagram). */
  photoUrl: string | null;
  /** Instagram copies (4:5 JPEG) of every photo, for the Instagram carousel. */
  igPhotos?: string[];
  /** Which channels the dealer chose. Make should post only to these. */
  channels: { facebook: boolean; instagram: boolean };
  /** Opaque id of the dealer chat. Make sends it back with the post links (see /webhooks/make-result). */
  replyTo: string;
}

export class MakeError extends Error {}

export function makeEnabled(cfg: MakeConfig): boolean {
  return !!cfg.webhookUrl || !!cfg.webhookUrlInstagram;
}

/** One request per chosen channel: each Make scenario posts to exactly one platform. */
export async function sendToMake(cfg: MakeConfig, payload: MakePayload, fetcher: typeof fetch = fetch): Promise<void> {
  const targets: string[] = [];
  if (payload.channels.facebook && cfg.webhookUrl) targets.push(cfg.webhookUrl);
  if (payload.channels.instagram && cfg.webhookUrlInstagram) targets.push(cfg.webhookUrlInstagram);
  if (targets.length === 0) throw new MakeError('No Make webhook set for the chosen channel');
  for (const url of targets) {
    const res = await fetcher(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-make-apikey': cfg.apiKey },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new MakeError(`Make webhook HTTP ${res.status}`);
  }
}
