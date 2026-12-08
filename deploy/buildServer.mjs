import fs from "node:fs";
import path from "node:path";
import * as esbuild from "esbuild";

const root = process.cwd();
const outDir = path.join(root, "dist-server");

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(root, "src/cli/runPaper.ts")],
  outfile: path.join(outDir, "paper-bot.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["node:sqlite"],
  sourcemap: false,
});

// Copy .env.example and setup script alongside the single-file bot for easy upload to any VPS
fs.copyFileSync(path.join(root, ".env.example"), path.join(outDir, ".env.example"));
fs.copyFileSync(
  path.join(root, "deploy/setup-ubuntu.sh"),
  path.join(outDir, "setup-ubuntu.sh")
);

const stat = fs.statSync(path.join(outDir, "paper-bot.cjs"));
console.log(
  `Server bundle built cleanly: dist-server/paper-bot.cjs (${(stat.size / 1024).toFixed(1)} KB)`
);
