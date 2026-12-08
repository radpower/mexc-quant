import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { resolve } from 'node:path';

const ROOT = process.cwd();
const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'));
const version = pkg.version;
const tag = `v${version}`;
const releaseDir = resolve(ROOT, 'release');
const setupName = `MEXC-Quant-Setup-${version}.exe`;
const setupOut = resolve(releaseDir, setupName);
const checksumPath = resolve(ROOT, 'dist-ui', 'SHA256SUMS.txt');

const cargoBin = resolve(process.env.USERPROFILE || '', '.cargo', 'bin');
const envWithCargo = {
  ...process.env,
  PATH: cargoBin ? `${cargoBin};${process.env.PATH || ''}` : process.env.PATH,
};

function run(cmd, cwd = ROOT) {
  console.log(`\n> ${cmd}`);
  execSync(cmd, { cwd, stdio: 'inherit', env: envWithCargo });
}

function findNsisInstaller() {
  const nsisDir = resolve(ROOT, 'src-tauri', 'target', 'release', 'bundle', 'nsis');
  if (!existsSync(nsisDir)) {
    throw new Error(`NSIS output folder not found: ${nsisDir}`);
  }
  const candidates = readdirSync(nsisDir).filter((f) => f.toLowerCase().endsWith('-setup.exe'));
  const exact = candidates.find((f) => f.includes(`_${version}_`)) ?? candidates.at(-1);
  if (!exact) {
    throw new Error(`No *-setup.exe found inside ${nsisDir}`);
  }
  return resolve(nsisDir, exact);
}

console.log(`=== MEXC Quant Tauri Release ${tag} ===`);

run('npm.cmd run typecheck');
run('npm.cmd test');
run('node desktop-ui/buildUi.mjs');
run('cargo test', resolve(ROOT, 'src-tauri'));
run('npx.cmd tauri build --bundles nsis');

// Wipe release/ completely so ONLY the single clean installer remains
rmSync(releaseDir, { recursive: true, force: true });
mkdirSync(releaseDir, { recursive: true });

const builtInstaller = findNsisInstaller();
copyFileSync(builtInstaller, setupOut);

// Write SHA256SUMS.txt inside dist-ui/ so release/ contains strictly ONE file
const sha = createHash('sha256').update(readFileSync(setupOut)).digest('hex');
writeFileSync(checksumPath, `${sha}  ${setupName}\n`, 'utf8');
console.log(`\nClean installer: ${setupOut}`);
console.log(`SHA256 (${checksumPath}): ${sha}  ${setupName}`);

if (process.argv.includes('--publish')) {
  run(`gh release create "${tag}" "${setupOut}" "${checksumPath}" --title "MEXC Quant ${tag}" --notes "Atualizacao ${tag}"`);
} else {
  console.log(`\nBuild complete. Run with --publish or upload ${setupName} + SHA256SUMS.txt to GitHub Release ${tag}.`);
}
