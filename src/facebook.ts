// Posts a listed car to the Capital Cars Facebook Page through the Graph API.
//
// Photos are uploaded first as UNPUBLISHED photos, then one Page post attaches them all (a carousel
// of photos). The Page access token is sent in the request body, never in the URL, so it does not
// end up in logs. Needs the Page token and Page id in FB_PAGE_TOKEN / FB_PAGE_ID.

import { rupees } from './replies';

export interface FacebookConfig {
  pageId: string;
  token: string;
  /** Graph API version, e.g. v27.0. */
  apiVersion: string;
}

export interface FacebookPhoto {
  bytes: Uint8Array;
  mimeType: string;
  name: string;
}

export class FacebookError extends Error {
  constructor(message: string, readonly code?: number) {
    super(message);
    this.name = 'FacebookError';
  }
}

type Fetcher = typeof fetch;

export function facebookEnabled(cfg: FacebookConfig): boolean {
  return !!cfg.pageId && !!cfg.token;
}

async function graphPost(cfg: FacebookConfig, path: string, body: FormData | URLSearchParams, fetcher: Fetcher): Promise<{ id?: string }> {
  const res = await fetcher(`https://graph.facebook.com/${cfg.apiVersion}/${path}`, {
    method: 'POST',
    body,
    signal: AbortSignal.timeout(60_000),
  });
  const data = (await res.json().catch(() => ({}))) as { id?: string; error?: { message?: string; code?: number } };
  if (!res.ok || data.error) {
    throw new FacebookError(data.error?.message ?? `HTTP ${res.status}`, data.error?.code);
  }
  return data;
}

/** Uploads one photo without publishing it. Returns the photo id to attach to the post. */
export async function uploadUnpublishedPhoto(cfg: FacebookConfig, photo: FacebookPhoto, fetcher: Fetcher = fetch): Promise<string> {
  const form = new FormData();
  form.append('source', new Blob([photo.bytes], { type: photo.mimeType }), photo.name);
  form.append('published', 'false');
  form.append('access_token', cfg.token);
  const data = await graphPost(cfg, `${cfg.pageId}/photos`, form, fetcher);
  if (!data.id) throw new FacebookError('Photo upload returned no id');
  return data.id;
}

/** One Page post with the photos attached. Returns the post id. */
export async function postCarToPage(cfg: FacebookConfig, caption: string, photos: FacebookPhoto[], fetcher: Fetcher = fetch): Promise<string> {
  const mediaIds: string[] = [];
  for (const photo of photos) mediaIds.push(await uploadUnpublishedPhoto(cfg, photo, fetcher));
  const params = new URLSearchParams();
  params.set('message', caption);
  mediaIds.forEach((id, i) => params.set(`attached_media[${i}]`, JSON.stringify({ media_fbid: id })));
  params.set('access_token', cfg.token);
  const data = await graphPost(cfg, `${cfg.pageId}/feed`, params, fetcher);
  if (!data.id) throw new FacebookError('Post returned no id');
  return data.id;
}

/** A text post that is NOT published: proves the token and permissions work, without going live. */
export async function postUnpublishedTest(cfg: FacebookConfig, fetcher: Fetcher = fetch): Promise<string> {
  const params = new URLSearchParams();
  params.set('message', 'Test from the car bot (unpublished, safe to delete).');
  params.set('published', 'false');
  params.set('access_token', cfg.token);
  const data = await graphPost(cfg, `${cfg.pageId}/feed`, params, fetcher);
  if (!data.id) throw new FacebookError('Test post returned no id');
  return data.id;
}

/** Plain-text caption for Facebook (no WhatsApp *bold* markers). */
export function carCaption(c: {
  trimName: string; year?: number; price: number; kilometers: number; color?: string; rc?: string; link?: string | null;
}): string {
  const title = [c.year, c.trimName].filter(Boolean).join(' ');
  const lines = [
    title,
    `Price: ${rupees(c.price)}`,
    `Kilometres: ${c.kilometers.toLocaleString('en-IN')} km`,
    c.color ? `Colour: ${c.color}` : null,
    c.rc ? `RC: ${c.rc}` : null,
  ].filter(Boolean) as string[];
  if (c.link) lines.push('', `View listing: ${c.link}`);
  return lines.join('\n');
}
