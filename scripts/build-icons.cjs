/**
 * Regenerates every app icon and Microsoft Store tile from assets/logo.svg: `npm run icons`.
 * Needs macOS (iconutil) and an installed frontend, whose Next.js brings sharp.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const sharp = require(path.join(root, 'frontend/node_modules/sharp'));
const assets = path.join(root, 'assets');
const webApp = path.join(root, 'frontend/src/app');

const logo = fs.readFileSync(path.join(assets, 'logo.svg'), 'utf8');
const tile = logo.match(/<rect id="tile"[^>]*\/>/)[0];
const mark = logo.match(/<g id="mark">[\s\S]*<\/g>(?=\s*<\/svg>)/)[0];

const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">${body}</svg>`;
const scaled = (scale, body) => `<g transform="translate(256 256) scale(${scale}) translate(-256 -256)">${body}</g>`;
const render = (source, size) => sharp(Buffer.from(source), { density: 288 }).resize(size, size);

// The mark is drawn larger at small sizes so the scissors stay readable.
const icon = (size, tileScale = 1) => render(svg(scaled(tileScale, tile + scaled(size <= 32 ? 1.14 : 1, mark))), size);
// macOS icons keep a transparent margin around the tile (824 of 1024; whole pixels at small sizes).
const macIcon = (size) => icon(size, size <= 32 ? 0.875 : 824 / 1024);

/** A Start menu tile: the mark on the tile colour, which appx.backgroundColor in package.json repeats. */
function startTile(width, height) {
  const colour = tile.match(/fill="(#[0-9A-Fa-f]+)"/)[1];
  const boxWidth = (512 * width) / height;
  const left = (512 - boxWidth) / 2;
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="${boxWidth}" height="512" viewBox="${left} 0 ${boxWidth} 512">`
    + `<rect x="${left}" width="${boxWidth}" height="512" fill="${colour}"/>${scaled(0.8, mark)}</svg>`;
  return sharp(Buffer.from(source), { density: 288 }).resize(width, height);
}

/** Microsoft Store images, at the display scales Windows asks for. */
async function appxAssets(folder) {
  fs.mkdirSync(folder, { recursive: true });
  const images = [
    ['StoreLogo', 50, 50, icon],
    ['Square44x44Logo', 44, 44, icon],
    ['SmallTile', 71, 71, startTile],
    ['Square150x150Logo', 150, 150, startTile],
    ['Wide310x150Logo', 310, 150, startTile],
    ['LargeTile', 310, 310, startTile],
  ];
  for (const [name, width, height, draw] of images) {
    for (const scale of [100, 125, 150, 200, 400]) {
      const w = Math.round((width * scale) / 100);
      const h = Math.round((height * scale) / 100);
      const image = draw === icon ? icon(w) : startTile(w, h);
      await image.png().toFile(path.join(folder, `${name}${scale === 100 ? '' : `.scale-${scale}`}.png`));
    }
  }
  // The taskbar and Start list show these without a plate behind them.
  for (const size of [16, 24, 32, 48, 256]) {
    await icon(size).png().toFile(path.join(folder, `Square44x44Logo.targetsize-${size}_altform-unplated.png`));
  }
}

/** One 32-bit BMP icon entry; older Windows tools only accept PNG entries at 256px. */
async function bmpEntry(size) {
  const rgba = await icon(size).ensureAlpha().raw().toBuffer();
  const maskStride = Math.ceil(size / 32) * 4;
  const out = Buffer.alloc(40 + size * size * 4 + maskStride * size);
  out.writeUInt32LE(40, 0);
  out.writeInt32LE(size, 4);
  out.writeInt32LE(size * 2, 8);
  out.writeUInt16LE(1, 12);
  out.writeUInt16LE(32, 14);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const from = (y * size + x) * 4;
      const to = 40 + ((size - 1 - y) * size + x) * 4;
      out[to] = rgba[from + 2];
      out[to + 1] = rgba[from + 1];
      out[to + 2] = rgba[from];
      out[to + 3] = rgba[from + 3];
      if (rgba[from + 3] === 0) {
        out[40 + size * size * 4 + (size - 1 - y) * maskStride + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }
  return out;
}

async function ico(sizes) {
  const images = await Promise.all(sizes.map((s) => (s === 256 ? icon(s).png().toBuffer() : bmpEntry(s))));
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  sizes.forEach((size, i) => {
    const at = 6 + 16 * i;
    header[at] = header[at + 1] = size % 256;
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(images[i].length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += images[i].length;
  });
  return Buffer.concat([header, ...images]);
}

async function main() {
  await icon(1024).png().toFile(path.join(assets, 'icon.png'));

  // Linux: electron-builder installs each NxN.png into the hicolor theme.
  fs.mkdirSync(path.join(assets, 'icons'), { recursive: true });
  for (const size of [16, 24, 32, 48, 64, 128, 256, 512]) {
    await icon(size).png().toFile(path.join(assets, `icons/${size}x${size}.png`));
  }

  fs.writeFileSync(path.join(assets, 'icon.ico'), await ico([16, 24, 32, 48, 64, 128, 256]));
  fs.writeFileSync(path.join(webApp, 'favicon.ico'), await ico([16, 32, 48]));
  // iOS rounds the corners itself, so the home-screen icon is a full square.
  await render(svg(tile.replace(/ rx="\d+"/, '') + mark), 180).png().toFile(path.join(webApp, 'apple-icon.png'));

  // macOS menu bar template: only alpha counts, so the rear blade is translucent.
  const black = mark
    .replace('fill="#A6D3BB" stroke="#A6D3BB"', 'fill="#000" stroke="#000" opacity="0.6"')
    .replace('fill="#FFFFFF" stroke="#FFFFFF"', 'fill="#000" stroke="#000"');
  const template = svg(scaled(1.3, black));
  await render(template, 18).png().toFile(path.join(assets, 'trayTemplate.png'));
  await render(template, 36).png().toFile(path.join(assets, 'trayTemplate@2x.png'));

  await appxAssets(path.join(root, 'build/appx'));

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'flosalon-icons-'));
  try {
    const iconset = path.join(temp, 'icon.iconset');
    fs.mkdirSync(iconset);
    for (const size of [16, 32, 128, 256, 512]) {
      await macIcon(size).png().toFile(path.join(iconset, `icon_${size}x${size}.png`));
      await macIcon(size * 2).png().toFile(path.join(iconset, `icon_${size}x${size}@2x.png`));
    }
    execFileSync('iconutil', ['-c', 'icns', iconset, '-o', path.join(assets, 'icon.icns')]);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
