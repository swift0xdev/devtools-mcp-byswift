import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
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

const assetsIconsDir = path.join(rootDir, "assets/icons");
for (const size of [16, 48, 128]) {
  const iconFile = `icon${size}.png`;
  fs.copyFileSync(path.join(assetsIconsDir, iconFile), path.join(iconsDir, iconFile));
}

console.log("[bySwift extension] Built dist/ successfully");
