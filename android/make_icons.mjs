// App icons from the Crammer logo. Run: node make_icons.mjs  (uses sharp from the web project one folder up)
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const sharp = createRequire(join(here, '..', 'package.json'))('sharp');
const svg = readFileSync(join(here, '..', 'public', 'icons', 'logo.svg'));
const out = join(here, 'res', 'mipmap-xxxhdpi');

// legacy icon (Android 7 and older launchers): the badge as-is
await sharp(svg, { density: 384 }).resize(192, 192).png().toFile(join(out, 'ic_launcher.png'));

// adaptive icon foreground: 108dp canvas at xxxhdpi = 432px; the logo sits inside the 66dp safe zone
const inner = Math.round(432 * 0.6);
const logo = await sharp(svg, { density: 384 }).resize(inner, inner).png().toBuffer();
await sharp({ create: { width: 432, height: 432, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
  .composite([{ input: logo, gravity: 'centre' }])
  .png()
  .toFile(join(out, 'ic_launcher_fg.png'));
console.log('icons written to', out);
