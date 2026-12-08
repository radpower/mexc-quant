import fs from "node:fs";
import path from "node:path";
import * as esbuild from "esbuild";

const root = process.cwd();
const outDir = path.join(root, "dist-ui");

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(root, "desktop-ui/app.ts")],
  outfile: path.join(outDir, "renderer.js"),
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "es2022",
  sourcemap: false,
});

fs.copyFileSync(path.join(root, "desktop-ui/index.html"), path.join(outDir, "index.html"));
fs.copyFileSync(path.join(root, "desktop-ui/styles.css"), path.join(outDir, "styles.css"));

if (fs.existsSync(path.join(root, "desktop/renderer/logo.png"))) {
  fs.copyFileSync(path.join(root, "desktop/renderer/logo.png"), path.join(outDir, "logo.png"));
}
if (fs.existsSync(path.join(root, "desktop/renderer/fonts"))) {
  fs.cpSync(path.join(root, "desktop/renderer/fonts"), path.join(outDir, "fonts"), {
    recursive: true,
  });
}

console.log("Desktop UI bundle built cleanly into dist-ui/");
