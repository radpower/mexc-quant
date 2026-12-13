import { escapeHtml } from "./bot.ts";

export interface GitHubRelease {
  tagName: string;
  name: string;
  body: string;
  htmlUrl: string;
  publishedAt?: string;
}

export interface ReleaseWatcherOptions {
  /** GitHub owner/repo slug (default: "radpower/mexc-quant") */
  repo?: string;
  /** Polling interval in milliseconds (default: 30 minutes) */
  intervalMs?: number;
  /** Load previously notified/seeded tag (return "" if none saved yet) */
  loadLastTag: () => string | Promise<string>;
  /** Persist the latest tag after seeding or notifying */
  saveLastTag: (tag: string) => void | Promise<void>;
  /** Called with formatted HTML Telegram message when a newer release appears */
  onNewRelease: (htmlMessage: string, release: GitHubRelease) => Promise<void> | void;
  /** Optional custom fetch implementation (useful for unit tests) */
  fetchImpl?: typeof fetch;
}

const DEFAULT_REPO = "radpower/mexc-quant";
const DEFAULT_INTERVAL_MS = 30 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;

function parseSemverParts(tag: string): number[] | null {
  const cleaned = tag.trim().replace(/^v/i, "").split("-")[0] ?? "";
  if (!/^\d+(\.\d+)*$/.test(cleaned)) return null;
  return cleaned.split(".").map((n) => Number(n));
}

/**
 * Returns > 0 if `candidate` is strictly newer than `current`.
 * Falls back to inequality check when tags are not numeric semver.
 */
export function isNewerReleaseTag(candidate: string, current: string): boolean {
  const a = parseSemverParts(candidate);
  const b = parseSemverParts(current);
  if (a && b) {
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i++) {
      const av = a[i] ?? 0;
      const bv = b[i] ?? 0;
      if (av > bv) return true;
      if (av < bv) return false;
    }
    return false;
  }
  return candidate.trim() !== current.trim();
}

function formatHighlights(rawBody: string, maxEscapedLen = 800): string {
  const normalized = rawBody
    .replace(/\r\n/g, "\n")
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/^\s*[-*]\s+/gm, "• ")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .trim();

  if (!normalized) return "";

  let rawSlice = normalized.slice(0, maxEscapedLen);
  let escaped = escapeHtml(rawSlice);
  while (escaped.length > maxEscapedLen && rawSlice.length > 0) {
    rawSlice = rawSlice.slice(0, Math.max(0, rawSlice.length - 16));
    escaped = escapeHtml(rawSlice.trimEnd() + "...");
  }
  if (rawSlice.length < normalized.length && !escaped.endsWith("...")) {
    const trimmed = rawSlice.slice(0, Math.max(0, rawSlice.length - 3)).trimEnd();
    const withDots = escapeHtml(trimmed + "...");
    if (withDots.length <= maxEscapedLen) {
      escaped = withDots;
    }
  }
  return escaped;
}

export function formatReleaseAnnouncementHtml(release: GitHubRelease): string {
  const tag = escapeHtml(release.tagName);
  const title =
    release.name && release.name.trim() && release.name.trim() !== release.tagName.trim()
      ? ` — ${escapeHtml(release.name.trim())}`
      : "";
  const highlights = formatHighlights(release.body, 800);

  const lines: string[] = [
    `🚀 <b>Nova versão disponível · <code>${tag}</code></b>${title}`,
  ];
  if (highlights) {
    lines.push("", highlights);
  }
  if (release.htmlUrl && /^https:\/\//i.test(release.htmlUrl)) {
    lines.push("", `🔗 <a href="${escapeHtml(release.htmlUrl)}">Ver release no GitHub</a>`);
  }
  return lines.join("\n");
}

/**
 * Polls GitHub Releases API periodically and triggers an announcement when a
 * newer tag_name appears. Seeds silently on first boot without spamming.
 */
export class ReleaseWatcher {
  private readonly repo: string;
  private readonly intervalMs: number;
  private readonly loadLastTag: () => string | Promise<string>;
  private readonly saveLastTag: (tag: string) => void | Promise<void>;
  private readonly onNewRelease: (htmlMessage: string, release: GitHubRelease) => Promise<void> | void;
  private readonly fetchImpl: typeof fetch;
  private timer: ReturnType<typeof setInterval> | null = null;
  private checking = false;

  constructor(options: ReleaseWatcherOptions) {
    this.repo = (options.repo || DEFAULT_REPO).trim();
    this.intervalMs = Math.max(60_000, options.intervalMs ?? DEFAULT_INTERVAL_MS);
    this.loadLastTag = options.loadLastTag;
    this.saveLastTag = options.saveLastTag;
    this.onNewRelease = options.onNewRelease;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  start(): void {
    if (this.timer) return;
    void this.checkNow();
    this.timer = setInterval(() => {
      void this.checkNow();
    }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async checkNow(): Promise<{
    notified: boolean;
    seeded?: boolean;
    tagName?: string;
  }> {
    if (this.checking) return { notified: false };
    this.checking = true;
    try {
      const url = `https://api.github.com/repos/${this.repo}/releases/latest`;
      const res = await this.fetchImpl(url, {
        headers: {
          "User-Agent": "mexc-quant-bot",
          Accept: "application/vnd.github+json",
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (!res.ok) {
        // Resilient to 403 rate-limit, 404 (no releases yet), 5xx, etc.
        return { notified: false };
      }

      const payload = (await res.json()) as {
        tag_name?: unknown;
        name?: unknown;
        body?: unknown;
        html_url?: unknown;
        published_at?: unknown;
        draft?: unknown;
      };

      if (payload.draft === true || typeof payload.tag_name !== "string") {
        return { notified: false };
      }

      const tagName = payload.tag_name.trim();
      if (!tagName) return { notified: false };

      const saved = (await this.loadLastTag()).trim();
      if (!saved) {
        // First boot: seed silently without spamming
        await this.saveLastTag(tagName);
        return { notified: false, seeded: true, tagName };
      }

      if (!isNewerReleaseTag(tagName, saved)) {
        return { notified: false, tagName };
      }

      const release: GitHubRelease = {
        tagName,
        name: typeof payload.name === "string" ? payload.name.trim() : tagName,
        body: typeof payload.body === "string" ? payload.body : "",
        htmlUrl: typeof payload.html_url === "string" ? payload.html_url.trim() : "",
        publishedAt:
          typeof payload.published_at === "string" ? payload.published_at : undefined,
      };

      const html = formatReleaseAnnouncementHtml(release);
      await this.onNewRelease(html, release);
      await this.saveLastTag(tagName);
      return { notified: true, tagName };
    } catch {
      // Resilient to network errors / timeouts
      return { notified: false };
    } finally {
      this.checking = false;
    }
  }
}
