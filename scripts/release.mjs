import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const version = pkg.version;
const tag = `v${version}`;
const exePath = path.join(root, "release", `MEXC-Quant-Setup-${version}.exe`);

function run(cmd, args) {
  console.log(`\n> ${cmd} ${args.join(" ")}`);
  execFileSync(cmd, args, { stdio: "inherit", cwd: root });
}

// 1. Run tests
run(process.execPath, ["--test", "tests/engine.test.ts"]);

// 2. Build desktop bundle & Windows NSIS installer
run(process.execPath, ["desktop/buildDesktop.mjs"]);
const builderBin = path.join(
  root,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "electron-builder.cmd" : "electron-builder"
);
run(builderBin, ["--win", "nsis"]);

if (!fs.existsSync(exePath)) {
  throw new Error(`Instalador esperado não encontrado em: ${exePath}`);
}

// 3. Publish GitHub Release (apps detect it automatically!)
const notes = process.argv.slice(2).join(" ").trim() || `Atualização MEXC Quant ${tag}`;
run("gh", [
  "release",
  "create",
  tag,
  exePath,
  "--title",
  `MEXC Quant ${tag}`,
  "--notes",
  notes,
]);

console.log(`\nRelease ${tag} publicada com sucesso no GitHub!`);
