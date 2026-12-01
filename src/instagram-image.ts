// Instagram only accepts photos between 4:5 and 1.91:1. Phone photos are often 3:4 (too tall),
// so the Instagram copy is cropped to 4:5 (1080 x 1350 JPEG). Facebook gets the originals.

import sharp from 'sharp';

export const INSTAGRAM_WIDTH = 1080;
export const INSTAGRAM_HEIGHT = 1350;

/** Center-crops the photo to 4:5 and returns a JPEG. Throws if the bytes are not an image. */
export async function toInstagramJpeg(bytes: Uint8Array): Promise<Uint8Array> {
  const out = await sharp(Buffer.from(bytes))
    .rotate() // respect the EXIF orientation of phone photos
    .resize({ width: INSTAGRAM_WIDTH, height: INSTAGRAM_HEIGHT, fit: 'cover', position: 'centre' })
    .jpeg({ quality: 88 })
    .toBuffer();
  return new Uint8Array(out);
}
