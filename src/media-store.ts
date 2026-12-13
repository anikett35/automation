// Car photo links for Make.com / Instagram, served at /media/<id>.
//
// No photo is stored. A link id points (in the Store) to the Wapkit message id of the photo, so links
// survive restarts and redeploys. The bytes are fetched from Wapkit when Make or Instagram asks (see
// CarAutomation.servePhoto) and kept only in the small cache below, for a few minutes.
// The id is random and unguessable. Photos are also public on the website, so nothing secret is kept.

import crypto from 'node:crypto';

/** How long a link stays valid (Make retries queued cars for many hours). */
export const LINK_TTL_MS = 48 * 60 * 60 * 1000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX_BYTES = 30 * 1024 * 1024;

export type PhotoKind = 'original' | 'instagram';

export interface Photo {
  bytes: Uint8Array;
  mimeType: string;
}

const cache = new Map<string, Photo & { expires: number }>(); // insertion order = least recently used first
let cacheBytes = 0;

export function newPhotoId(): string {
  return crypto.randomBytes(18).toString('base64url');
}

function drop(id: string) {
  const hit = cache.get(id);
  if (!hit) return;
  cacheBytes -= hit.bytes.byteLength;
  cache.delete(id);
}

export function cacheGet(id: string, now = Date.now()): Photo | null {
  const hit = cache.get(id);
  if (!hit) return null;
  if (hit.expires < now) { drop(id); return null; }
  // Move to the end: recently used.
  cache.delete(id);
  cache.set(id, hit);
  return hit;
}

/** Keeps fetched bytes for a few minutes, dropping the least recently used when over the byte cap. */
export function cachePut(id: string, bytes: Uint8Array, mimeType: string, now = Date.now()): void {
  for (const [key, hit] of cache) if (hit.expires < now) drop(key);
  drop(id);
  if (bytes.byteLength > CACHE_MAX_BYTES) return;
  cache.set(id, { bytes, mimeType, expires: now + CACHE_TTL_MS });
  cacheBytes += bytes.byteLength;
  for (const oldest of cache.keys()) {
    if (cacheBytes <= CACHE_MAX_BYTES) break;
    drop(oldest);
  }
}
