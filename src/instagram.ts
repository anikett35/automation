// Posts one car photo to the Capital cars Instagram account through the Instagram Graph API.
//
// Steps (Meta's content publishing flow): find the Instagram Business account linked to the Page,
// create a media container from a public image URL, wait until Meta has fetched the image, then
// publish. Tokens go in the Authorization header or the request body, never in the URL.

import { FacebookError, type FacebookConfig } from './facebook';

type Fetcher = typeof fetch;

const GRAPH = 'https://graph.facebook.com';

async function graph(
  cfg: FacebookConfig,
  method: 'GET' | 'POST',
  path: string,
  token: string,
  body: URLSearchParams | null,
  fetcher: Fetcher,
): Promise<Record<string, unknown>> {
  const url = `${GRAPH}/${cfg.apiVersion}/${path}`;
  const res = await fetcher(url, {
    method,
    headers: method === 'GET' ? { Authorization: `Bearer ${token}` } : undefined,
    body: body ? (() => { body.set('access_token', token); return body; })() : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: { message?: string; code?: number } };
  if (!res.ok || data.error) {
    throw new FacebookError(data.error?.message ?? `HTTP ${res.status}`, data.error?.code);
  }
  return data;
}

const igIds = new Map<string, string>();

/** Instagram Business account id linked to the Page. Cached per Page. Uses the system-user token (cfg.token). */
export async function instagramUserId(cfg: FacebookConfig, _pageToken: string, fetcher: Fetcher = fetch): Promise<string> {
  const cached = igIds.get(cfg.pageId);
  if (cached) return cached;
  // me/accounts needs only pages_show_list (the Page node's instagram_business_account field needs pages_read_engagement).
  const data = await graph(cfg, 'GET', 'me/accounts?fields=id,instagram_business_account&limit=100', cfg.token, null, fetcher);
  const page = ((data.data ?? []) as Array<{ id?: string; instagram_business_account?: { id?: string } }>).find((p) => p.id === cfg.pageId);
  const ig = page?.instagram_business_account;
  if (!ig?.id) throw new FacebookError(`No Instagram Business account linked to Page ${cfg.pageId}`);
  igIds.set(cfg.pageId, ig.id);
  return ig.id;
}

/** Waits until Meta has fetched the image (status_code FINISHED), or throws. */
async function waitUntilReady(cfg: FacebookConfig, containerId: string, token: string, fetcher: Fetcher, tries = 20, delayMs = 3000): Promise<void> {
  for (let i = 0; i < tries; i++) {
    const data = await graph(cfg, 'GET', `${containerId}?fields=status_code`, token, null, fetcher);
    const status = String(data.status_code ?? '');
    if (status === 'FINISHED') return;
    if (status === 'ERROR' || status === 'EXPIRED') throw new FacebookError(`Instagram container ${status}`);
    await new Promise((r) => setTimeout(r, delayMs));
  }
  throw new FacebookError('Instagram did not fetch the image in time');
}

/** Publishes one photo with a caption. `pageToken` is the Page access token. Returns the media id. */
export async function publishInstagramPhoto(
  cfg: FacebookConfig,
  pageToken: string,
  imageUrl: string,
  caption: string,
  fetcher: Fetcher = fetch,
  waitMs = 3000,
): Promise<string> {
  const igId = await instagramUserId(cfg, pageToken, fetcher);
  const create = new URLSearchParams();
  create.set('image_url', imageUrl);
  create.set('caption', caption);
  const container = await graph(cfg, 'POST', `${igId}/media`, pageToken, create, fetcher);
  const containerId = String(container.id ?? '');
  if (!containerId) throw new FacebookError('Instagram container returned no id');
  await waitUntilReady(cfg, containerId, pageToken, fetcher, 20, waitMs);
  const publish = new URLSearchParams();
  publish.set('creation_id', containerId);
  const published = await graph(cfg, 'POST', `${igId}/media_publish`, pageToken, publish, fetcher);
  if (!published.id) throw new FacebookError('Instagram publish returned no id');
  return String(published.id);
}
