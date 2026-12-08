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

export function exitLabel(reason: ClosedTrade["exitReason"]): string {
  switch (reason) {
    case "STOP_LOSS":
      return "Stop / Trail";
    case "TAKE_PROFIT":
      return "Take Profit";
    case "KILL_SWITCH":
      return "Kill-Switch";
    case "MANUAL_CLOSE":
      return "Fecho Manual";
    default:
      return reason;
  }
}

export function buildCompactFeedHtml(logs: LogEntry[]): string {
  if (!logs || logs.length === 0) {
    return `<div class="feed-empty">A sincronizar eventos em tempo real...</div>`;
  }
  return logs
    .slice(0, 8)
    .map((l) => {
      const dotCls =
        l.level === "ok" ? "ok" : l.level === "warn" ? "warn" : l.level === "error" ? "bad" : "";
      return `
        <div class="feed-item">
          <span class="status-dot ${dotCls}" style="flex-shrink:0;margin-top:5px;"></span>
          <span class="mono text-faint" style="font-size:10.5px;flex-shrink:0;">${esc(l.time.slice(0, 5))}</span>
          <span class="feed-text">${esc(l.text)}</span>
        </div>
      `;
    })
    .join("");
}

export const ICONS = {
  dashboard: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="9" rx="2"/><rect x="14" y="3" width="7" height="5" rx="2"/><rect x="14" y="12" width="7" height="9" rx="2"/><rect x="3" y="16" width="7" height="5" rx="2"/></svg>`,
  positions: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 17l6-6 4 4 8-8"/><path d="M17 7h4v4"/></svg>`,
  telegram: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 2L11 13"/><path d="M22 2L15 22l-4-9-9-4 20-7z"/></svg>`,
  settings: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  theme: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`,
  min: `<svg width="12" height="12" viewBox="0 0 12 12"><line x1="2" y1="6" x2="10" y2="6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`,
  max: `<svg width="12" height="12" viewBox="0 0 12 12"><rect x="2.2" y="2.2" width="7.6" height="7.6" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>`,
  restore: `<svg width="12" height="12" viewBox="0 0 12 12"><rect x="2" y="3.5" width="6.5" height="6.5" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4 3.5V2.2a.7.7 0 0 1 .7-.7h4.6a.7.7 0 0 1 .7.7v4.6a.7.7 0 0 1-.7.7H8.5" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>`,
  close: `<svg width="12" height="12" viewBox="0 0 12 12"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`,
};
