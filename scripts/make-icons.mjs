// Regenerates public/icons/*.png: a green disc with a check mark on the app background colour (no text).
// Run with: node scripts/make-icons.mjs   (needs `sharp`, which Next.js already pulls in)
import sharp from "sharp";

const BG = "#f6f7f4";
const ACTION = "#2f6f5e";

const svg = (size) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">
  <rect width="100" height="100" fill="${BG}"/>
  <circle cx="50" cy="50" r="32" fill="${ACTION}"/>
  <path d="M36 51 L46 61 L65 40" fill="none" stroke="${BG}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

for (const [name, size] of [["icon-192", 192], ["icon-512", 512], ["apple-touch-icon", 180]]) {
  await sharp(Buffer.from(svg(size))).png().toFile(`public/icons/${name}.png`);
}
