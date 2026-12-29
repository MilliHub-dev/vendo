import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import sharp from 'sharp';

/**
 * Cuts the background out of a product photo with IS-Net (isnet-general-use, Apache-2.0), run on this
 * server through ONNX Runtime. Returns a WebP with a transparent background, trimmed to the product
 * and at most 900px on its longest side. Nothing leaves the server.
 *
 * The model file (~170 MB) is downloaded into the Docker image; locally run `npm run models`.
 * Its location can be changed with CUTOUT_MODEL_PATH.
 */
const SIDE = 1024;
const MAX_OUTPUT = 900;

type Session = { run: (feeds: Record<string, unknown>) => Promise<Record<string, { data: Float32Array; dims: readonly number[] }>>; inputNames: readonly string[]; outputNames: readonly string[] };
let session: Promise<Session> | null = null;
let queue: Promise<unknown> = Promise.resolve();

/** The photo has no clear product in it (the mask came out almost empty). */
export class NoProductError extends Error {
  constructor() {
    super('No product found in the photo.');
    this.name = 'NoProductError';
  }
}

export const cutoutModelPath = () => process.env.CUTOUT_MODEL_PATH ?? resolve(process.cwd(), 'models/isnet-general-use.onnx');
export const cutoutAvailable = () => existsSync(cutoutModelPath());

async function load(): Promise<Session> {
  // loaded on first use, so servers that never cut out a photo don't pay for the model
  const ort = await import('onnxruntime-node');
  return (await ort.InferenceSession.create(cutoutModelPath(), { intraOpNumThreads: 2, graphOptimizationLevel: 'all' })) as unknown as Session;
}

async function mask(rgb: Buffer): Promise<Buffer> {
  const ort = await import('onnxruntime-node');
  session ??= load().catch((error: unknown) => {
    session = null;
    throw error;
  });
  const s = await session;
  // IS-Net wants a 1024x1024 RGB image scaled to 0–1, minus the ImageNet means (as rembg does)
  const input = new Float32Array(3 * SIDE * SIDE);
  let max = 1;
  for (let i = 0; i < rgb.length; i++) if (rgb[i]! > max) max = rgb[i]!;
  const mean = [0.485, 0.456, 0.406];
  for (let i = 0; i < SIDE * SIDE; i++) for (let c = 0; c < 3; c++) input[c * SIDE * SIDE + i] = rgb[i * 3 + c]! / max - mean[c]!;
  const out = await s.run({ [s.inputNames[0]!]: new ort.Tensor('float32', input, [1, 3, SIDE, SIDE]) });
  const raw = out[s.outputNames[0]!]!.data;
  let lo = Infinity, hi = -Infinity;
  for (const v of raw) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const alpha = Buffer.alloc(SIDE * SIDE);
  // stretch the middle of the range so faint shadows and plate rims drop out and edges stay crisp
  for (let i = 0; i < alpha.length; i++) alpha[i] = Math.max(0, Math.min(255, Math.round((((raw[i]! - lo) / (hi - lo || 1)) * 255 - 40) * (255 / 175))));
  return alpha;
}

/** Throws when the bytes aren't an image, or when no product could be found in it. */
export async function cutOut(photo: Buffer): Promise<Buffer> {
  // one photo at a time: each run uses ~1 GB of working memory at peak
  const run = queue.then(async () => {
    const upright = await sharp(photo, { failOn: 'error', limitInputPixels: 50_000_000 }).rotate().resize(2048, 2048, { fit: 'inside', withoutEnlargement: true }).removeAlpha().toBuffer({ resolveWithObject: true });
    const { width, height } = upright.info;
    const rgb = await sharp(upright.data).resize(SIDE, SIDE, { fit: 'fill' }).raw().toBuffer();
    const alpha = await sharp(await mask(rgb), { raw: { width: SIDE, height: SIDE, channels: 1 } }).resize(width, height, { fit: 'fill' }).extractChannel(0).raw().toBuffer();
    let solid = 0;
    for (const a of alpha) if (a > 128) solid++;
    if (solid < alpha.length * 0.01) throw new NoProductError();
    const withAlpha = await sharp(upright.data).joinChannel(alpha, { raw: { width, height, channels: 1 } }).png().toBuffer();
    return sharp(withAlpha).trim({ threshold: 10 }).resize(MAX_OUTPUT, MAX_OUTPUT, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 86, alphaQuality: 90, effort: 5 }).toBuffer();
  });
  queue = run.catch(() => undefined);
  return run;
}
