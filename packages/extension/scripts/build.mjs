import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");
const iconsDir = path.join(distDir, "icons");

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(iconsDir, { recursive: true });

await esbuild.build({
  entryPoints: {
    background: path.join(rootDir, "src/background/index.ts"),
    offscreen: path.join(rootDir, "src/offscreen/index.ts"),
    sidepanel: path.join(rootDir, "src/sidepanel/main.ts"),
  },
  outdir: distDir,
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["chrome120"],
  sourcemap: false,
  minify: false,
});

const staticFiles = [
  ["manifest.json", "manifest.json"],
  ["src/offscreen/offscreen.html", "offscreen.html"],
  ["src/sidepanel/sidepanel.html", "sidepanel.html"],
  ["src/sidepanel/sidepanel.css", "sidepanel.css"],
];

for (const [srcRel, destRel] of staticFiles) {
  fs.copyFileSync(path.join(rootDir, srcRel), path.join(distDir, destRel));
}

// Pure-Node PNG encoder for crisp bySwift obsidian + cyan badge icons
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([len, combined, crcBuf]);
}

function renderIconPng(size) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const cornerR = size * 0.22;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0;
    for (let x = 0; x < size; x++) {
      const idx = rowStart + 1 + x * 4;
      const nx = x / size;
      const ny = y / size;

      // Rounded rect mask
      const dx = Math.max(cornerR - x, 0, x - (size - 1 - cornerR));
      const dy = Math.max(cornerR - y, 0, y - (size - 1 - cornerR));
      const dist = Math.hypot(dx, dy);

      if (dist > cornerR + 0.5) {
        raw[idx] = 0;
        raw[idx + 1] = 0;
        raw[idx + 2] = 0;
        raw[idx + 3] = 0;
        continue;
      }

      // Obsidian background (#0B101B) with subtle cyan border
      let r = 11;
      let g = 16;
      let b = 27;
      let a = 255;

      if (dist > cornerR - Math.max(1, size * 0.06)) {
        r = 34;
        g = 211;
        b = 238;
      }

      // Stylized DevTools `>_` chevron + underscore glyph in cyan (#22D3EE)
      const inUpperChevron =
        nx >= 0.24 && nx <= 0.52 && Math.abs(ny - (0.3 + (nx - 0.24) * 0.72)) < 0.075;
      const inLowerChevron =
        nx >= 0.24 && nx <= 0.52 && Math.abs(ny - (0.7 - (nx - 0.24) * 0.72)) < 0.075;
      const inPromptBar = nx >= 0.54 && nx <= 0.78 && ny >= 0.62 && ny <= 0.73;

      if (inUpperChevron || inLowerChevron || inPromptBar) {
        r = 34;
        g = 211;
        b = 238;
      }

      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
      raw[idx + 3] = a;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

for (const size of [16, 48, 128]) {
  fs.writeFileSync(path.join(iconsDir, `icon${size}.png`), renderIconPng(size));
}

console.log("[bySwift extension] Built dist/ successfully");
