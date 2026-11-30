// Generates the app icons from public/icons/logo.svg. Run: node scripts/make-icons.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');
const svg = readFileSync(join(dir, 'logo.svg'));
const BG = '#0b0d10';

const plain = (size) => sharp(svg, { density: 384 }).resize(size, size).png();

/** logo centred on a solid square: `scale` leaves room for Android's icon masks / iOS rounding */
async function padded(size, scale) {
  const inner = Math.round(size * scale);
  const logo = await sharp(svg, { density: 384 }).resize(inner, inner).png().toBuffer();
  return sharp({ create: { width: size, height: size, channels: 4, background: BG } })
    .composite([{ input: logo, gravity: 'centre' }])
    .png();
}

await plain(192).toFile(join(dir, 'icon-192.png'));
await plain(512).toFile(join(dir, 'icon-512.png'));
await (await padded(512, 0.72)).toFile(join(dir, 'maskable-512.png'));
await (await padded(180, 0.86)).toFile(join(dir, 'apple-touch-icon.png'));
console.log('icons written to', dir);
