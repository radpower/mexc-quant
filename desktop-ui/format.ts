import { t } from "./i18n.ts";
import type { ClosedTrade, LogEntry } from "./types.ts";

export function esc(str: string): string {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function fmtMoney(v: number, signed = false): string {
  const s = signed && v > 0 ? "+" : "";
  return `${s}${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function fmtPrice(v: number): string {
  if (!Number.isFinite(v) || v === 0) return "—";
  if (v >= 1000) {
    return v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  if (v >= 10) return v.toFixed(2);
  return v.toFixed(4);
}

export function fmtPct(v: number, signed = true): string {
  const s = signed && v > 0 ? "+" : "";
  return `${s}${v.toFixed(2)}%`;
}

export function fmtDate(ms: number): string {
  return new Date(ms).toISOString().replace("T", " ").slice(0, 16);
}

export function fmtBytesMb(bytes: number): string {
  if (!bytes || bytes <= 0) return "0.0 MB";
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function shortSym(sym: string): string {
  return sym.replace("_USDT", "").replace("_USDC", "");
}

export function classifyCluster(sym: string): "CRYPTO" | "METALS" | "INDICES" | "OTHER" {
  const u = sym.toUpperCase();
  if (u.startsWith("XAU") || u.startsWith("XAG")) return "METALS";
  if (u.startsWith("NAS100") || u.startsWith("SPX500") || u.startsWith("US30")) return "INDICES";
  if (u.startsWith("BTC") || u.startsWith("ETH") || u.startsWith("SOL") || u.startsWith("DOGE")) return "CRYPTO";
  return "OTHER";
}

export function exitLabel(reason: ClosedTrade["exitReason"] | string): string {
  switch (reason) {
    case "STOP_LOSS":
      return t("exit.STOP_LOSS");
    case "TAKE_PROFIT":
      return t("exit.TAKE_PROFIT");
    case "KILL_SWITCH":
      return t("exit.KILL_SWITCH");
    case "MANUAL_CLOSE":
      return t("exit.MANUAL_CLOSE");
    default:
      return reason;
  }
}

function inferLogMeta(l: LogEntry): {
  kind: NonNullable<LogEntry["kind"]>;
  symbol: string;
  badge: string;
  badgeCls: string;
  nodeCls: string;
  icon: string;
  title: string;
  detail: string;
} {
  const raw = l.text || "";
  const symMatch = raw.match(/\b([A-Z0-9]{2,8}_USDT)\b/);
  const symbol = l.symbol || (symMatch ? symMatch[1]! : "");
  let kind = l.kind;
  if (!kind) {
    if (/Kill-Switch/i.test(raw)) kind = "risk";
    else if (/Fecho|FECHO/i.test(raw)) kind = "close";
    else if (/Lucro protegido/i.test(raw)) kind = "protect";
    else if (/SHORT/i.test(raw) && (/MANUAL|ENTRADA|Ordem/i.test(raw))) kind = "sell";
    else if (/LONG|MANUAL|ENTRADA/i.test(raw)) kind = "buy";
    else if (/Definições|Conta|reiniciada/i.test(raw)) kind = "config";
    else kind = "system";
  }

  let badge = t("feed.badge.system");
  let badgeCls = "tl-badge";
  let nodeCls = "tl-node";
  let icon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/></svg>`;

  if (kind === "buy") {
    badge = t("feed.badge.buy");
    badgeCls = "tl-badge ok";
    nodeCls = "tl-node ok";
    icon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17L17 7"/><path d="M8 7h9v9"/></svg>`;
  } else if (kind === "sell") {
    badge = t("feed.badge.sell");
    badgeCls = "tl-badge bad";
    nodeCls = "tl-node bad";
    icon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 7l10 10"/><path d="M17 8v9H8"/></svg>`;
  } else if (kind === "close") {
    const win = l.pnl !== undefined ? l.pnl >= 0 : l.level === "ok";
    badge = win ? t("feed.badge.closeWin") : t("feed.badge.closeLoss");
    badgeCls = win ? "tl-badge ok" : "tl-badge warn";
    nodeCls = win ? "tl-node ok" : "tl-node warn";
    icon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>`;
  } else if (kind === "protect") {
    badge = t("feed.badge.protect");
    badgeCls = "tl-badge ok";
    nodeCls = "tl-node ok";
    icon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`;
  } else if (kind === "risk") {
    badge = /pausad|paus/i.test(raw) ? t("feed.badge.pause") : t("feed.badge.risk");
    badgeCls = l.level === "error" ? "tl-badge bad" : "tl-badge warn";
    nodeCls = l.level === "error" ? "tl-node bad" : "tl-node warn";
    icon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`;
  } else if (kind === "config") {
    badge = t("feed.badge.config");
    badgeCls = "tl-badge";
    nodeCls = "tl-node";
    icon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1.5 14h5M9.5 8h5M17.5 16h5"/></svg>`;
  }

  return {
    kind,
    symbol,
    badge,
    badgeCls,
    nodeCls,
    icon,
    title: raw,
    detail: l.detail || "",
  };
}

export function fmtRelativeSeconds(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 10) return t("time.now");
  if (diffSec < 60) return t("time.sAgo", { n: diffSec });
  const m = Math.floor(diffSec / 60);
  if (m < 60) return t("time.mAgo", { n: m });
  const h = Math.floor(m / 60);
  if (h < 24) return t("time.hAgo", { n: h });
  return t("time.dAgo", { n: Math.floor(h / 24) });
}

export function buildCompactFeedHtml(
  logs: LogEntry[],
  filter: "all" | "trades" | "system" = "all"
): string {
  if (!logs || logs.length === 0) {
    return `<div class="feed-empty">${esc(t("feed.empty"))}</div>`;
  }
  const items = logs
    .map((l) => ({ raw: l, meta: inferLogMeta(l) }))
    .filter(({ meta }) => {
      if (filter === "trades") return ["buy", "sell", "close", "protect", "risk"].includes(meta.kind);
      if (filter === "system") return ["system", "config"].includes(meta.kind);
      return true;
    })
    .slice(0, 12);

  if (items.length === 0) {
    return `<div class="feed-empty">${esc(t("feed.catEmpty"))}</div>`;
  }

  return items
    .map(({ raw, meta }) => {
      const symHtml = meta.symbol ? `<span class="tl-sym mono">${esc(shortSym(meta.symbol))}</span>` : "";
      const detailText =
        meta.detail ||
        (raw.price && raw.price > 0 ? t("feed.price", { price: fmtPrice(raw.price) }) : t("feed.defaultDetail"));
      const pnlHtml =
        raw.pnl !== undefined && Number.isFinite(raw.pnl)
          ? `<span class="tl-pnl mono money-val ${raw.pnl >= 0 ? "text-ok" : "text-bad"}">${fmtMoney(raw.pnl, true)} USDT</span>`
          : "";
      const rel = fmtRelativeSeconds(raw.ts);
      const timeFull = raw.time || "--:--:--";
      return `
        <div class="tl-item">
          <div class="${meta.nodeCls}">${meta.icon}</div>
          <div class="tl-body">
            <div class="tl-head">
              <span class="${meta.badgeCls}">${esc(meta.badge)}</span>
              ${symHtml}
              <span class="tl-title">${esc(meta.title)}</span>
            </div>
            <div class="tl-detail mono">${esc(detailText)}</div>
          </div>
          <div class="tl-right">
            ${pnlHtml}
            <span class="tl-time mono">${esc(timeFull)}</span>
            ${rel ? `<span class="tl-rel">${esc(rel)}</span>` : ""}
          </div>
        </div>
      `;
    })
    .join("");
}

export const ICONS = {
  dashboard: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="9" rx="2"/><rect x="14" y="3" width="7" height="5" rx="2"/><rect x="14" y="12" width="7" height="9" rx="2"/><rect x="3" y="16" width="7" height="5" rx="2"/></svg>`,
  terminal: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5v14"/><rect x="7" y="9" width="4" height="6" rx="1"/><path d="M17 3v18"/><rect x="15" y="7" width="4" height="8" rx="1"/><path d="M3 19h18"/></svg>`,
  research: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polygon points="15.5 8.5 13.5 13.5 8.5 15.5 10.5 10.5 15.5 8.5"/></svg>`,
  expand: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>`,
  collapse: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M10 14l-7 7"/></svg>`,
  positions: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 17l6-6 4 4 8-8"/><path d="M17 7h4v4"/></svg>`,
  news: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 22h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-2 2Zm0 0a2 2 0 0 1-2-2v-9c0-1.1.9-2 2-2h2"/><path d="M18 14h-8M15 18h-5"/><rect x="10" y="6" width="8" height="4" rx="1"/></svg>`,
  book: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>`,
  eye: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>`,
  eyeOff: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-6.5 0-10-7-10-7a18.5 18.5 0 0 1 5.06-5.94M9.9 4.24A10.94 10.94 0 0 1 12 4c6.5 0 10 7 10 7a18.5 18.5 0 0 1-2.16 3.19"/><line x1="2" y1="2" x2="22" y2="22"/></svg>`,
  telegram: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 2L11 13"/><path d="M22 2L15 22l-4-9-9-4 20-7z"/></svg>`,
  settings: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  theme: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`,
  min: `<svg width="12" height="12" viewBox="0 0 12 12"><line x1="2" y1="6" x2="10" y2="6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`,
  max: `<svg width="12" height="12" viewBox="0 0 12 12"><rect x="2.2" y="2.2" width="7.6" height="7.6" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>`,
  restore: `<svg width="12" height="12" viewBox="0 0 12 12"><rect x="2" y="3.5" width="6.5" height="6.5" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4 3.5V2.2a.7.7 0 0 1 .7-.7h4.6a.7.7 0 0 1 .7.7v4.6a.7.7 0 0 1-.7.7H8.5" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>`,
  close: `<svg width="12" height="12" viewBox="0 0 12 12"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`,
};
