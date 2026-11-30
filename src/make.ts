// Sends a listed car to a Make.com custom webhook. Make then posts it to the Facebook Page
// (official Facebook connection inside Make). The webhook is protected by an API key header.

export interface MakeConfig {
  /** Make custom webhook URL. Empty = off. */
  webhookUrl: string;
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
  /** Which channels the dealer chose. Make should post only to these. */
  channels: { facebook: boolean; instagram: boolean };
}

export class MakeError extends Error {}

export function makeEnabled(cfg: MakeConfig): boolean {
  return !!cfg.webhookUrl;
}

export async function sendToMake(cfg: MakeConfig, payload: MakePayload, fetcher: typeof fetch = fetch): Promise<void> {
  const res = await fetcher(cfg.webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-make-apikey': cfg.apiKey },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new MakeError(`Make webhook HTTP ${res.status}`);
}
