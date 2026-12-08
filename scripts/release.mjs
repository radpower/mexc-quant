import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const version = pkg.version;
const tag = `v${version}`;
const exePath = path.join(root, "release", `MEXC-Quant-Setup-${version}.exe`);
const sumsPath = path.join(root, "release", "SHA256SUMS.txt");

function run(cmd, args, shell = false) {
  console.log(`\n> ${cmd} ${args.join(" ")}`);
  execFileSync(cmd, args, { stdio: "inherit", cwd: root, shell });
}

function capture(cmd, args) {
  return execFileSync(cmd, args, { encoding: "utf8", cwd: root }).trim();
}

// 0. Preflight checks
if (capture("git", ["status", "--porcelain"]).length > 0) {
  throw new Error("Working tree is dirty. Commit or stash changes before releasing.");
}
const branch = capture("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
if (branch !== "main") {
  throw new Error(`Expected branch "main", got "${branch}".`);
}
run("gh", ["auth", "status"]);

// 1. Strict Typecheck + full test suite
const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
run(npmCmd, ["run", "typecheck"], process.platform === "win32");
run(npmCmd, ["test"], process.platform === "win32");

// 2. Build desktop bundle & Windows NSIS installer
run(process.execPath, ["desktop/buildDesktop.mjs"]);
const builderBin = path.join(
  root,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "electron-builder.cmd" : "electron-builder"
);
run(builderBin, ["--win", "nsis"], process.platform === "win32");

if (!fs.existsSync(exePath)) {
  throw new Error(`Instalador esperado não encontrado em: ${exePath}`);
}

// 3. Generate SHA256SUMS.txt for strict updater integrity verification
const hash = crypto.createHash("sha256").update(fs.readFileSync(exePath)).digest("hex");
const sumsLine = `${hash}  ${path.basename(exePath)}\n`;
fs.writeFileSync(sumsPath, sumsLine, "utf8");
console.log(`SHA-256: ${sumsLine.trim()}`);

// 4. Push main and publish GitHub Release with .exe + SHA256SUMS.txt
run("git", ["push", "origin", "main"]);
const notes = process.argv.slice(2).join(" ").trim() || `Atualização MEXC Quant ${tag}`;
run("gh", [
  "release",
  "create",
  tag,
  exePath,
  sumsPath,
  "--title",
  `MEXC Quant ${tag}`,
  "--notes",
  notes,
]);

console.log(`\nRelease ${tag} publicada com sucesso no GitHub!`);
