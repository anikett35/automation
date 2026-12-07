// Car photos kept in memory for 48 hours (Make retries queued cars for many hours), served at /media/<id>, so Make can read them.
// The id is random and unguessable. Photos are also public on the website, so nothing secret is kept.

import crypto from 'node:crypto';

const TTL_MS = 48 * 60 * 60 * 1000;
const MAX_PHOTOS = 300;

export interface StoredPhoto {
  bytes: Uint8Array;
  mimeType: string;
  expires: number;
}

const photos = new Map<string, StoredPhoto>();

function purge(now: number) {
  for (const [id, photo] of photos) if (photo.expires < now) photos.delete(id);
}

/** Keeps one photo and returns its id (the part after /media/). */
export function storePhoto(bytes: Uint8Array, mimeType: string, now = Date.now()): string {
  purge(now);
  const id = crypto.randomBytes(18).toString('base64url');
  photos.set(id, { bytes, mimeType, expires: now + TTL_MS });
  while (photos.size > MAX_PHOTOS) photos.delete(photos.keys().next().value as string);
  return id;
}

export function getPhoto(id: string, now = Date.now()): StoredPhoto | null {
  purge(now);
  return photos.get(id) ?? null;
}
