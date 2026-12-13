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
  /** Wapkit message id of the photo: Make / Instagram links are made from it, bytes are not stored. */
  messageId?: string;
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

/**
 * Posting needs the PAGE access token. FB_PAGE_TOKEN may be a system-user token, which is not
 * accepted for unpublished Page posts (error #200). The Page token is read from it once per run and
 * cached. The system-user token goes in the Authorization header, never in the URL.
 */
const pageTokens = new Map<string, string>();

export async function pageAccessToken(cfg: FacebookConfig, fetcher: Fetcher = fetch): Promise<string> {
  const key = `${cfg.pageId}:${cfg.token}`;
  const cached = pageTokens.get(key);
  if (cached) return cached;
  // me/accounts lists the Pages this token can manage, each with its own Page token. Needs only pages_show_list.
  const res = await fetcher(`https://graph.facebook.com/${cfg.apiVersion}/me/accounts?fields=id,access_token&limit=100`, {
    headers: { Authorization: `Bearer ${cfg.token}` },
    signal: AbortSignal.timeout(60_000),
  });
  const data = (await res.json().catch(() => ({}))) as { data?: Array<{ id?: string; access_token?: string }>; error?: { message?: string; code?: number } };
  if (!res.ok || data.error) {
    throw new FacebookError(data.error?.message ?? `Page token lookup failed (HTTP ${res.status})`, data.error?.code);
  }
  const page = (data.data ?? []).find((p) => p.id === cfg.pageId);
  if (!page?.access_token) throw new FacebookError(`Page ${cfg.pageId} not found in me/accounts for this token`);
  pageTokens.set(key, page.access_token);
  return page.access_token;
}

/** The config with the Page token in place of the system-user token. Call once, then pass it to the post functions. */
export async function pageConfig(cfg: FacebookConfig, fetcher: Fetcher = fetch): Promise<FacebookConfig> {
  return { ...cfg, token: await pageAccessToken(cfg, fetcher) };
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
/** `cfg.token` must be the Page token (see pageConfig). */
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
/** `cfg.token` must be the Page token (see pageConfig). */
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
  ].filter(Boolean) as string[];
  if (c.link) lines.push('', `View listing: ${c.link}`);
  lines.push('', SOCIAL_HASHTAGS.map((t) => `#${t}`).join(' '));
  return lines.join('\n');
}

/**
 * Hashtags for Facebook and Instagram captions (not WhatsApp). Instagram allows at most 30 per post.
 */
export const SOCIAL_HASHTAGS: string[] = [
  'hatchback', 'sedan', 'suv', 'luxurycars', 'preownedcars', 'usedcars', 'firstownercars', 'carforsale',
  'buyusedcar', 'secondhandcarsnagpur', 'sellyourcar', 'bestcardeals', 'affordablecar', 'budgetcars',
  'dreamcar', 'carbuyer', 'carseller', 'bestprice', 'usedcarsnagpur', 'usedcarsforsale', 'usedcarloan',
  'preownedcarsnagpur', 'certifiedusedcars', 'usedcardealernagpur', 'localusedcardealer',
  'preownedcarsshowroom', 'carwale', 'cardealer', 'capitalcarsnagpur', 'nagpurcars',
];
