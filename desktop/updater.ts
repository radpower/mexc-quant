import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { UpdateState, UpdateStatus } from "./ipcTypes.ts";

export type { UpdateState, UpdateStatus };

export const GITHUB_OWNER = "radpower";
export const GITHUB_REPO = "mexc-quant";
export const GITHUB_RELEASES_API = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
export const GITHUB_REPO_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}`;

export interface ParsedReleaseInfo {
  latestVersion: string | null;
  releaseTitle: string | null;
  releaseNotes: string | null;
  releaseUrl: string | null;
  assetName: string | null;
  downloadUrl: string | null;
  checksumUrl: string | null;
  assetSizeBytes: number;
  hasUpdate: boolean;
}

export function normalizeVersion(raw: string): string {
  return String(raw || "")
    .trim()
    .replace(/^v/i, "")
    .split("-")[0]!
    .trim();
}

/**
 * Pure semantic version comparator: returns 1 if a > b, -1 if a < b, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const pa = normalizeVersion(a)
    .split(".")
    .map((n) => Number.parseInt(n, 10) || 0);
  const pb = normalizeVersion(b)
    .split(".")
    .map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(3, pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const na = pa[i] ?? 0;
    const nb = pb[i] ?? 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

interface GitHubAsset {
  name?: string;
  browser_download_url?: string;
  size?: number;
}

interface GitHubReleasePayload {
  tag_name?: string;
  name?: string;
  body?: string;
  html_url?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: GitHubAsset[];
}

export function parseLatestRelease(
  payload: unknown,
  currentVersion: string
): ParsedReleaseInfo {
  const rel = (payload ?? {}) as GitHubReleasePayload;
  const latestVersion = rel.tag_name ? normalizeVersion(rel.tag_name) : null;
  const assets = Array.isArray(rel.assets) ? rel.assets : [];

  const exeAssets = assets.filter((a) => {
    const name = String(a.name || "").toLowerCase();
    return name.endsWith(".exe") && !name.includes("blockmap") && Boolean(a.browser_download_url);
  });

  const preferred =
    exeAssets.find((a) => String(a.name || "").toLowerCase().includes("mexc-quant-setup")) ??
    exeAssets[0] ??
    null;

  const checksumAsset =
    assets.find(
      (a) =>
        String(a.name || "").toLowerCase() === "sha256sums.txt" &&
        Boolean(a.browser_download_url)
    ) ?? null;

  const downloadUrl = preferred?.browser_download_url ?? null;
  const assetName = preferred?.name ?? null;
  const assetSizeBytes = Number(preferred?.size) || 0;
  const hasUpdate =
    Boolean(latestVersion) &&
    Boolean(downloadUrl) &&
    !rel.draft &&
    !rel.prerelease &&
    compareSemver(latestVersion!, currentVersion) > 0;

  return {
    latestVersion,
    releaseTitle: rel.name?.trim() || (latestVersion ? `MEXC Quant v${latestVersion}` : null),
    releaseNotes: rel.body?.trim() || null,
    releaseUrl: rel.html_url || `${GITHUB_REPO_URL}/releases`,
    assetName,
    downloadUrl,
    checksumUrl: checksumAsset?.browser_download_url ?? null,
    assetSizeBytes,
    hasUpdate,
  };
}

export function parseSha256Sums(text: string, targetFileName: string): string | null {
  const base = path.basename(targetFileName).toLowerCase();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
    if (!match) continue;
    const hash = match[1]!.toLowerCase();
    const file = path.basename(match[2]!.trim()).toLowerCase();
    if (file === base) return hash;
  }
  return null;
}

export function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", reject);
  });
}

export class DesktopUpdater {
  private state: UpdateState;
  private onChange?: (state: UpdateState) => void;
  private initialTimer: NodeJS.Timeout | null = null;
  private periodicTimer: NodeJS.Timeout | null = null;
  private isDownloading = false;

  constructor(currentVersion: string, onChange?: (state: UpdateState) => void) {
    this.onChange = onChange;
    this.state = {
      status: "idle",
      currentVersion: normalizeVersion(currentVersion) || "1.0.0",
      latestVersion: null,
      releaseTitle: null,
      releaseNotes: null,
      releaseUrl: null,
      assetName: null,
      downloadUrl: null,
      checksumUrl: null,
      assetSizeBytes: 0,
      progressPct: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      error: null,
      checkedAt: null,
    };
  }

  getState(): UpdateState {
    return { ...this.state };
  }

  private emit(): void {
    this.onChange?.(this.getState());
  }

  private patch(partial: Partial<UpdateState>): void {
    this.state = { ...this.state, ...partial };
    this.emit();
  }

  /**
   * Used exclusively by local smoke-test screenshot verification.
   */
  setPreviewAvailableState(fakeVersion = "1.9.0"): void {
    this.patch({
      status: "available",
      latestVersion: fakeVersion,
      releaseTitle: `MEXC Quant v${fakeVersion}`,
      releaseNotes: "Melhorias de performance, alertas em tempo real e proteção de risco atualizada.",
      releaseUrl: `${GITHUB_REPO_URL}/releases/tag/v${fakeVersion}`,
      assetName: `MEXC-Quant-Setup-${fakeVersion}.exe`,
      downloadUrl: `${GITHUB_REPO_URL}/releases/download/v${fakeVersion}/MEXC-Quant-Setup-${fakeVersion}.exe`,
      checksumUrl: null,
      assetSizeBytes: 118 * 1024 * 1024,
      checkedAt: Date.now(),
      error: null,
    });
  }

  startAutoCheck(delayMs = 4500, intervalMs = 2 * 60 * 60 * 1000): void {
    this.stopAutoCheck();
    this.initialTimer = setTimeout(() => {
      this.initialTimer = null;
      void this.checkForUpdates({ silent: true });
    }, delayMs);
    this.periodicTimer = setInterval(() => {
      void this.checkForUpdates({ silent: true });
    }, intervalMs);
  }

  stopAutoCheck(): void {
    if (this.initialTimer) {
      clearTimeout(this.initialTimer);
      this.initialTimer = null;
    }
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = null;
    }
  }

  async checkForUpdates(options?: { silent?: boolean }): Promise<UpdateState> {
    if (this.isDownloading || this.state.status === "installing") {
      return this.getState();
    }

    const silent = Boolean(options?.silent);
    if (!silent) {
      this.patch({ status: "checking", error: null });
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);
    try {
      const res = await fetch(GITHUB_RELEASES_API, {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": `MEXC-Quant/${this.state.currentVersion}`,
        },
        signal: controller.signal,
      });

      if (res.status === 404) {
        this.patch({
          status: silent ? "idle" : "up-to-date",
          assetName: null,
          downloadUrl: null,
          checksumUrl: null,
          checkedAt: Date.now(),
          error: null,
        });
        return this.getState();
      }

      if (!res.ok) {
        throw new Error(`GitHub respondeu HTTP ${res.status}`);
      }

      const json = await res.json();
      const parsed = parseLatestRelease(json, this.state.currentVersion);

      if (parsed.hasUpdate) {
        this.patch({
          status: "available",
          latestVersion: parsed.latestVersion,
          releaseTitle: parsed.releaseTitle,
          releaseNotes: parsed.releaseNotes,
          releaseUrl: parsed.releaseUrl,
          assetName: parsed.assetName,
          downloadUrl: parsed.downloadUrl,
          checksumUrl: parsed.checksumUrl,
          assetSizeBytes: parsed.assetSizeBytes,
          checkedAt: Date.now(),
          error: null,
        });
      } else {
        this.patch({
          status: silent ? "idle" : "up-to-date",
          latestVersion: parsed.latestVersion ?? this.state.currentVersion,
          releaseTitle: parsed.releaseTitle,
          releaseNotes: parsed.releaseNotes,
          releaseUrl: parsed.releaseUrl,
          assetName: null,
          downloadUrl: null,
          checksumUrl: null,
          assetSizeBytes: 0,
          checkedAt: Date.now(),
          error: null,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.patch({
        status: silent ? "idle" : "error",
        error: silent ? null : `Não foi possível verificar atualizações (${msg}).`,
        checkedAt: Date.now(),
      });
    } finally {
      clearTimeout(timeout);
    }

    return this.getState();
  }

  async downloadAndInstall(opts: {
    isPackaged: boolean;
    execPath: string;
    onQuitForInstall: () => void;
  }): Promise<{ ok: boolean; message: string }> {
    if (this.isDownloading) {
      return { ok: false, message: "Download já está em curso." };
    }
    if (!this.state.downloadUrl || !this.state.assetName || this.state.status !== "available") {
      await this.checkForUpdates({ silent: false });
      if (!this.state.downloadUrl || !this.state.assetName || this.state.status !== "available") {
        return { ok: false, message: "Nenhuma atualização disponível para instalar." };
      }
    }

    const downloadUrl = this.state.downloadUrl;
    const checksumUrl = this.state.checksumUrl ?? null;
    const safeName = path.basename(this.state.assetName).replace(/[^a-zA-Z0-9._-]/g, "_");
    const updateDir = path.join(os.tmpdir(), "mexc-quant-updates");
    const partPath = path.join(updateDir, `${safeName}.part`);
    const finalPath = path.join(updateDir, safeName);

    this.isDownloading = true;
    this.patch({
      status: "downloading",
      progressPct: 0,
      downloadedBytes: 0,
      totalBytes: this.state.assetSizeBytes,
      error: null,
    });

    let writer: fs.WriteStream | null = null;
    try {
      fs.mkdirSync(updateDir, { recursive: true });
      if (fs.existsSync(partPath)) fs.rmSync(partPath, { force: true });

      const res = await fetch(downloadUrl, {
        headers: { "User-Agent": `MEXC-Quant/${this.state.currentVersion}` },
        redirect: "follow",
        signal: AbortSignal.timeout(10 * 60_000),
      });
      if (!res.ok || !res.body) {
        throw new Error(`Falha ao descarregar instalador (HTTP ${res.status})`);
      }

      const headerLen = Number(res.headers.get("content-length")) || 0;
      const totalBytes = headerLen || this.state.assetSizeBytes || 0;

      const stream = fs.createWriteStream(partPath);
      writer = stream;
      let streamError: Error | null = null;
      stream.on("error", (err) => {
        streamError = err;
      });

      const reader = res.body.getReader();
      let downloadedBytes = 0;
      let lastEmitAt = 0;

      while (true) {
        if (streamError) throw streamError;
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;

        if (!stream.write(Buffer.from(value))) {
          await new Promise<void>((resolve, reject) => {
            const onErr = (e: Error) => {
              stream.off("drain", onDrain);
              reject(e);
            };
            const onDrain = () => {
              stream.off("error", onErr);
              resolve();
            };
            stream.once("error", onErr);
            stream.once("drain", onDrain);
          });
        }
        downloadedBytes += value.byteLength;

        const now = Date.now();
        if (now - lastEmitAt >= 120) {
          lastEmitAt = now;
          const progressPct =
            totalBytes > 0 ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)) : 0;
          this.patch({
            status: "downloading",
            downloadedBytes,
            totalBytes,
            progressPct,
          });
        }
      }

      await new Promise<void>((resolve, reject) => {
        if (streamError) return reject(streamError);
        stream.end(() => resolve());
        stream.once("error", reject);
      });
      writer = null;

      const stat = fs.statSync(partPath);
      if (stat.size < 5 * 1024 * 1024) {
        throw new Error("Ficheiro descarregado incompleto ou inválido.");
      }
      if (totalBytes > 0 && stat.size !== totalBytes) {
        throw new Error(`Tamanho inválido (${stat.size} vs ${totalBytes} bytes).`);
      }

      // Optional strict SHA-256 verification when SHA256SUMS.txt is attached to the release
      if (checksumUrl) {
        const sumRes = await fetch(checksumUrl, {
          headers: { "User-Agent": `MEXC-Quant/${this.state.currentVersion}` },
          signal: AbortSignal.timeout(15_000),
        });
        if (sumRes.ok) {
          const sumText = await sumRes.text();
          const expectedHash = parseSha256Sums(sumText, safeName);
          if (expectedHash) {
            const actualHash = await computeFileSha256(partPath);
            if (actualHash !== expectedHash) {
              throw new Error("Falha na verificação de integridade SHA-256 do instalador.");
            }
          }
        }
      }

      if (fs.existsSync(finalPath)) fs.rmSync(finalPath, { force: true });
      fs.renameSync(partPath, finalPath);

      this.patch({
        status: "installing",
        downloadedBytes: stat.size,
        totalBytes: stat.size,
        progressPct: 100,
        error: null,
      });

      this.launchInstallerAndRelaunch(finalPath, opts.isPackaged, opts.execPath);

      setTimeout(() => {
        opts.onQuitForInstall();
      }, 650);

      return {
        ok: true,
        message: `A instalar v${this.state.latestVersion} e a reiniciar...`,
      };
    } catch (err) {
      if (writer) {
        try {
          writer.destroy();
        } catch {
          // Ignore
        }
      }
      if (fs.existsSync(partPath)) {
        try {
          fs.rmSync(partPath, { force: true });
        } catch {
          // Ignore
        }
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.patch({
        status: "error",
        error: `Erro ao atualizar: ${msg}`,
      });
      return { ok: false, message: msg };
    } finally {
      this.isDownloading = false;
    }
  }

  private launchInstallerAndRelaunch(
    installerPath: string,
    isPackaged: boolean,
    execPath: string
  ): void {
    const canSilentRelaunch =
      process.platform === "win32" &&
      isPackaged &&
      !execPath.toLowerCase().includes("win-unpacked");

    if (canSilentRelaunch) {
      const escPs = (p: string) => p.replace(/'/g, "''");
      const psScript = [
        "for ($i=0; $i -lt 20; $i++) { if (-not (Get-Process -Name 'MEXC Quant' -ErrorAction SilentlyContinue)) { break }; Start-Sleep -Milliseconds 300 }",
        `$p = Start-Process -FilePath '${escPs(installerPath)}' -ArgumentList '/S' -PassThru -Wait`,
        "if ($p.ExitCode -eq 0) {",
        `  if (Test-Path '${escPs(execPath)}') { Start-Process -FilePath '${escPs(execPath)}' }`,
        "} else {",
        `  Start-Process -FilePath '${escPs(installerPath)}'`,
        "}",
      ].join("; ");

      const child = spawn(
        "powershell.exe",
        ["-NoProfile", "-WindowStyle", "Hidden", "-Command", psScript],
        {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        }
      );
      child.on("error", () => {});
      child.unref();
      return;
    }

    if (process.platform === "win32") {
      const child = spawn(installerPath, [], {
        detached: true,
        stdio: "ignore",
      });
      child.on("error", () => {});
      child.unref();
    }
  }
}
