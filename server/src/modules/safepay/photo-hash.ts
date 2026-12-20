import sharp from 'sharp';

/** Photos whose fingerprints differ in this many bits or fewer (of 64) look like the same picture. */
export const NEAR_DUPLICATE_BITS = 6;

/**
 * A 64-bit difference hash: the photo turned upright, made grey and shrunk to 9x8, then one bit per
 * pixel for "brighter than its right-hand neighbour". Resizing, re-saving, small crops and brightness
 * changes barely move it (measured: a resize or re-save 0–4 bits, a 5% crop 3; a 10% crop or a mirror image isn’t caught). Returns a signed 64-bit integer as text (Postgres bigint), or null for
 * near-blank images (a plain wall or a dark frame), which would match each other by accident.
 * Throws when the bytes don't decode as an image.
 */
export async function photoHash(data: Buffer): Promise<string | null> {
  const px = await sharp(data, { failOn: 'error', limitInputPixels: 50_000_000 }).rotate().grayscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer();
  let hash = 0n, ones = 0;
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) {
      const bit = px[y * 9 + x]! > px[y * 9 + x + 1]! ? 1 : 0;
      hash = (hash << 1n) | BigInt(bit);
      ones += bit;
    }
  if (ones < 4 || ones > 60) return null;
  return BigInt.asIntN(64, hash).toString();
}
