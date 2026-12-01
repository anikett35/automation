import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { toInstagramJpeg, INSTAGRAM_WIDTH, INSTAGRAM_HEIGHT } from '../src/instagram-image';

describe('instagram photo copy', () => {
  it('crops a portrait 3:4 phone photo to 4:5 JPEG', async () => {
    const portrait = await sharp({ create: { width: 900, height: 1200, channels: 3, background: '#336699' } }).jpeg().toBuffer();
    const out = await toInstagramJpeg(new Uint8Array(portrait));
    const meta = await sharp(Buffer.from(out)).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(INSTAGRAM_WIDTH);
    expect(meta.height).toBe(INSTAGRAM_HEIGHT);
  });

  it('rejects bytes that are not an image', async () => {
    await expect(toInstagramJpeg(new Uint8Array([1, 2, 3]))).rejects.toBeTruthy();
  });
});
