import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const GITHUB_OWNER = "radpower";
export const GITHUB_REPO = "mexc-quant";
export const GITHUB_RELEASES_API = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
export const GITHUB_REPO_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}`;

export type UpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "up-to-date"
  | "downloading"
  | "installing"
  | "error";

export interface UpdateState {
  status: UpdateStatus;
  currentVersion: string;
  latestVersion: string | null;
  releaseTitle: string | null;
  releaseNotes: string | null;
  releaseUrl: string | null;
  assetName: string | null;
  downloadUrl: string | null;
  assetSizeBytes: number;
  progressPct: number;
  downloadedBytes: number;
  totalBytes: number;
  error: string | null;
  checkedAt: number | null;
}

export interface ParsedReleaseInfo {
  latestVersion: string | null;
  releaseTitle: string | null;
  releaseNotes: string | null;
  releaseUrl: string | null;
  assetName: string | null;
  downloadUrl: string | null;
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

  const downloadUrl = preferred?.browser_download_url ?? null;
  const assetName = preferred?.name ?? null;
  const assetSizeBytes = Number(preferred?.size) || 0;
  const hasUpdate =
    Boolean(latestVersion) &&
    Boolean(downloadUrl) &&
    !rel.draft &&
    compareSemver(latestVersion!, currentVersion) > 0;

  return {
    latestVersion,
    releaseTitle: rel.name?.trim() || (latestVersion ? `MEXC Quant v${latestVersion}` : null),
    releaseNotes: rel.body?.trim() || null,
    releaseUrl: rel.html_url || `${GITHUB_REPO_URL}/releases`,
    assetName,
    downloadUrl,
    assetSizeBytes,
    hasUpdate,
  };
}

export class DesktopUpdater {
  private state: UpdateState;
  private onChange?: (state: UpdateState) => void;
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
  setPreviewAvailableState(fakeVersion = "1.3.0"): void {
    this.patch({
      status: "available",
      latestVersion: fakeVersion,
      releaseTitle: `MEXC Quant v${fakeVersion}`,
      releaseNotes: "Melhorias de performance, alertas em tempo real e proteção de risco atualizada.",
      releaseUrl: `${GITHUB_REPO_URL}/releases/tag/v${fakeVersion}`,
      assetName: `MEXC-Quant-Setup-${fakeVersion}.exe`,
      downloadUrl: `${GITHUB_REPO_URL}/releases/download/v${fakeVersion}/MEXC-Quant-Setup-${fakeVersion}.exe`,
      assetSizeBytes: 118 * 1024 * 1024,
      checkedAt: Date.now(),
      error: null,
    });
  }

  startAutoCheck(delayMs = 4500, intervalMs = 2 * 60 * 60 * 1000): void {
    this.stopAutoCheck();
    setTimeout(() => {
      void this.checkForUpdates({ silent: true });
    }, delayMs);
    this.periodicTimer = setInterval(() => {
      void this.checkForUpdates({ silent: true });
    }, intervalMs);
  }

  stopAutoCheck(): void {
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

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12_000);
      const res = await fetch(GITHUB_RELEASES_API, {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": `MEXC-Quant/${this.state.currentVersion}`,
        },
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (res.status === 404) {
        this.patch({
          status: silent ? "idle" : "up-to-date",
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
          assetName: parsed.assetName,
          downloadUrl: parsed.downloadUrl,
          assetSizeBytes: parsed.assetSizeBytes,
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
    if (!this.state.downloadUrl || !this.state.assetName) {
      await this.checkForUpdates({ silent: false });
      if (!this.state.downloadUrl || !this.state.assetName) {
        return { ok: false, message: "Nenhuma atualização disponível para instalar." };
      }
    }

    const downloadUrl = this.state.downloadUrl;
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

    try {
      fs.mkdirSync(updateDir, { recursive: true });
      if (fs.existsSync(partPath)) fs.rmSync(partPath, { force: true });

      const res = await fetch(downloadUrl, {
        headers: { "User-Agent": `MEXC-Quant/${this.state.currentVersion}` },
        redirect: "follow",
      });
      if (!res.ok || !res.body) {
        throw new Error(`Falha ao descarregar instalador (HTTP ${res.status})`);
      }

      const headerLen = Number(res.headers.get("content-length")) || 0;
      const totalBytes = headerLen || this.state.assetSizeBytes || 0;
      const writer = fs.createWriteStream(partPath);
      const reader = res.body.getReader();

      let downloadedBytes = 0;
      let lastEmitAt = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;

        if (!writer.write(Buffer.from(value))) {
          await new Promise<void>((resolve) => writer.once("drain", resolve));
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
        writer.end(() => resolve());
        writer.on("error", reject);
      });

      const stat = fs.statSync(partPath);
      if (stat.size < 5 * 1024 * 1024) {
        throw new Error("Ficheiro descarregado incompleto ou inválido.");
      }
      if (totalBytes > 0 && stat.size < totalBytes * 0.98) {
        throw new Error("Download interrompido antes de concluir.");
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
      this.isDownloading = false;
      const msg = err instanceof Error ? err.message : String(err);
      this.patch({
        status: "error",
        error: `Erro ao atualizar: ${msg}`,
      });
      return { ok: false, message: msg };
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
        "Start-Sleep -Milliseconds 1100",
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
      child.unref();
      return;
    }

    const child = spawn(installerPath, [], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
  }
}
