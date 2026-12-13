// Regenerates the app icons from one mark: a green disc (--action) with a white check, round caps.
//   public/icons/icon-192.png, icon-512.png   (transparent corners, purpose "any")
//   public/icons/icon-maskable-512.png        (full-bleed background, mark inside the 80% safe zone)
//   public/icons/apple-touch-icon.png         (iOS wants an opaque square)
//   src/app/favicon.ico                       (16/32/48, PNG-in-ICO)
// Run with: node scripts/make-icons.mjs   (needs `sharp`, which Next.js already pulls in)
import { writeFile } from "node:fs/promises";
import sharp from "sharp";

const BG = "#f6f7f4";
const ACTION = "#2f6f5e";

/** The mark on a 100x100 canvas: a disc of radius `r` with the check scaled to it. `bg` fills the whole square (or none). */
function mark({ r, bg }) {
  const k = r / 32;
  const pt = (x, y) => `${(50 + (x - 50) * k).toFixed(2)} ${(50 + (y - 50) * k).toFixed(2)}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  ${bg ? `<rect width="100" height="100" fill="${bg}"/>` : ""}
  <circle cx="50" cy="50" r="${r}" fill="${ACTION}"/>
  <path d="M${pt(36, 51)} L${pt(46, 61)} L${pt(65, 40)}" fill="none" stroke="#ffffff" stroke-width="${(7 * k).toFixed(2)}" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;
}

const png = (svg, size) => sharp(Buffer.from(svg), { density: 384 }).resize(size, size).png().toBuffer();

const any = mark({ r: 46 });
await writeFile("public/icons/icon-192.png", await png(any, 192));
await writeFile("public/icons/icon-512.png", await png(any, 512));
await writeFile("public/icons/icon-maskable-512.png", await png(mark({ r: 34, bg: BG }), 512));
await writeFile("public/icons/apple-touch-icon.png", await png(mark({ r: 40, bg: BG }), 180));

// favicon.ico: an ICONDIR followed by one PNG image per size.
const sizes = [16, 32, 48];
const images = await Promise.all(sizes.map((s) => png(mark({ r: 48 }), s)));
const header = Buffer.alloc(6 + 16 * sizes.length);
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
sizes.forEach((s, i) => {
  const e = 6 + 16 * i;
  header.writeUInt8(s, e); // width
  header.writeUInt8(s, e + 1); // height
  header.writeUInt16LE(1, e + 4); // planes
  header.writeUInt16LE(32, e + 6); // bits per pixel
  header.writeUInt32LE(images[i].length, e + 8);
  header.writeUInt32LE(offset, e + 12);
  offset += images[i].length;
});
await writeFile("src/app/favicon.ico", Buffer.concat([header, ...images]));
