import fs from "node:fs";
import path from "node:path";
import * as esbuild from "esbuild";

const root = process.cwd();
const outDir = path.join(root, "dist-desktop");
const rendererOut = path.join(outDir, "renderer");

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(rendererOut, { recursive: true });

// 1. Bundle Electron Main Process (CJS for rock-solid Electron + node:sqlite compatibility)
await esbuild.build({
  entryPoints: [path.join(root, "desktop/main.ts")],
  outfile: path.join(outDir, "main.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["electron", "node:sqlite"],
  sourcemap: false,
});

// 2. Bundle Electron Preload Script
await esbuild.build({
  entryPoints: [path.join(root, "desktop/preload.ts")],
  outfile: path.join(outDir, "preload.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["electron"],
  sourcemap: false,
});

// 3. Bundle Renderer Dashboard App
await esbuild.build({
  entryPoints: [path.join(root, "desktop/renderer/app.ts")],
  outfile: path.join(rendererOut, "renderer.js"),
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "es2022",
  sourcemap: false,
});

// 4. Copy static renderer assets (HTML, CSS, brand logo, offline Geist & Space Grotesk fonts)
fs.copyFileSync(
  path.join(root, "desktop/renderer/index.html"),
  path.join(rendererOut, "index.html")
);
fs.copyFileSync(
  path.join(root, "desktop/renderer/styles.css"),
  path.join(rendererOut, "styles.css")
);
if (fs.existsSync(path.join(root, "desktop/renderer/logo.png"))) {
  fs.copyFileSync(
    path.join(root, "desktop/renderer/logo.png"),
    path.join(rendererOut, "logo.png")
  );
}
if (fs.existsSync(path.join(root, "desktop/renderer/fonts"))) {
  fs.cpSync(
    path.join(root, "desktop/renderer/fonts"),
    path.join(rendererOut, "fonts"),
    { recursive: true }
  );
}

console.log("Desktop bundle built cleanly into dist-desktop/");
