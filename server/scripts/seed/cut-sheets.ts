/**
 * Turns generated photo sheets (a grid of products on a plain background) into one transparent
 * cut-out WebP per product, using the same cut-out model the server uses for vendor uploads.
 *
 *   node --import tsx scripts/seed/cut-sheets.ts <sheet.png> <cols>x<rows> key1,key2,...   (use - to skip a cell)
 *   node --import tsx scripts/seed/cut-sheets.ts <photo.png> 1x1 key
 */
import { writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import { cutOut } from '../../src/integrations/cutout.js';

const [file, grid, list] = process.argv.slice(2);
if (!file || !grid || !list) throw new Error('Usage: cut-sheets.ts <sheet.png> <cols>x<rows> key1,key2,...');
const [cols, rows] = grid.split('x').map(Number) as [number, number];
const keys = list.split(',');
const { width, height } = await sharp(file).metadata();
const cw = Math.floor(width! / cols), ch = Math.floor(height! / rows);
for (const [i, key] of keys.entries()) {
  if (key === '-') continue;
  const cell = await sharp(file).extract({ left: (i % cols) * cw, top: Math.floor(i / cols) * ch, width: cw, height: ch }).png().toBuffer();
  const out = await cutOut(cell);
  await writeFile(new URL(`./images/${key}.webp`, import.meta.url), out);
  const m = await sharp(out).metadata();
  console.info(`${key}: ${m.width}x${m.height}, ${Math.round(out.length / 1024)} KB`);
}
