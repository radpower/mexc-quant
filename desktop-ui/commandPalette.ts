import { esc, shortSym } from "./format.ts";
import { t } from "./i18n.ts";
import { state } from "./state.ts";
import type { CloudSnapshot } from "./types.ts";

export interface PaletteCommand {
  id: string;
  group: string;
  title: string;
  hint?: string;
  keywords: string;
}

export function buildPaletteCommands(snap: CloudSnapshot | null): PaletteCommand[] {
  const cmds: PaletteCommand[] = [
    {
      id: "nav:dashboard",
      group: t("cmd.group.nav"),
      title: `${t("tab.dashboard")} — ${t("sub.overview")}`,
      hint: "1",
      keywords: "overview dashboard home saldo equity",
    },
    {
      id: "nav:positions",
      group: t("cmd.group.nav"),
      title: `${t("tab.dashboard")} — ${t("sub.positions")}`,
      hint: "1",
      keywords: "positions history trades autopsy edge",
    },
    {
      id: "nav:terminal",
      group: t("cmd.group.nav"),
      title: `${t("tab.terminal")} — ${t("sub.liveChart")}`,
      hint: "2",
      keywords: "terminal chart tradingview calculator pending",
    },
    {
      id: "nav:desk",
      group: t("cmd.group.nav"),
      title: `${t("tab.terminal")} — ${t("sub.quantDesk")}`,
      hint: "2",
      keywords: "quant desk bull bear regime",
    },
    {
      id: "nav:news",
      group: t("cmd.group.nav"),
      title: `${t("tab.research")} — ${t("sub.news")}`,
      hint: "3",
      keywords: "news macro calendar fomc cpi",
    },
    {
      id: "nav:simulator",
      group: t("cmd.group.nav"),
      title: `${t("tab.research")} — ${t("sub.simulator")}`,
      hint: "3",
      keywords: "simulator backtest monte carlo correlation shadow arena",
    },
    {
      id: "nav:glossary",
      group: t("cmd.group.nav"),
      title: `${t("tab.research")} — ${t("sub.glossary")}`,
      hint: "3",
      keywords: "glossary strategies dictionary",
    },
    {
      id: "nav:telegram",
      group: t("cmd.group.nav"),
      title: t("tab.telegram"),
      hint: "4",
      keywords: "telegram bot mirror alerts",
    },
    {
      id: "nav:settings",
      group: t("cmd.group.nav"),
      title: t("tab.settings"),
      hint: "5",
      keywords: "settings risk strategy backup notifications tray",
    },
  ];

  const syms = snap?.config.symbols.length
    ? snap.config.symbols
    : ["BTC_USDT", "ETH_USDT", "SOL_USDT", "XAU_USDT", "NAS100_USDT", "SPX500_USDT"];

  for (const sym of syms) {
    const lbl = shortSym(sym);
    cmds.push({
      id: `sym:${sym}`,
      group: t("cmd.group.markets"),
      title: `${lbl} — ${t("term.openChart")}`,
      hint: sym,
      keywords: `market chart terminal ${sym} ${lbl}`,
    });
  }

  if (snap) {
    for (const pos of snap.openPositionsWithMark) {
      const lbl = shortSym(pos.symbol);
      cmds.push({
        id: `pos_close:${pos.symbol}`,
        group: t("cmd.group.positions"),
        title: `${t("pos.closeBtn")} ${lbl} (${pos.side})`,
        hint: `${pos.unrealizedPnl >= 0 ? "+" : ""}${pos.unrealizedPnl.toFixed(2)} USDT`,
        keywords: `close exit position ${pos.symbol} ${lbl}`,
      });
      cmds.push({
        id: `pos_be:${pos.symbol}`,
        group: t("cmd.group.positions"),
        title: `${t("term.slToBe")} — ${lbl}`,
        hint: "Breakeven",
        keywords: `breakeven protect sl ${pos.symbol} ${lbl}`,
      });
    }

    cmds.push({
      id: snap.stats.paused ? "bot:resume" : "bot:pause",
      group: t("cmd.group.bot"),
      title: snap.stats.paused ? t("dash.resumeBot") : t("dash.pauseEntries"),
      keywords: "pause resume bot toggle",
    });
    cmds.push({
      id: "bot:cycle",
      group: t("cmd.group.bot"),
      title: t("pos.refreshPrices"),
      keywords: "scan cycle refresh prices",
    });
    cmds.push({
      id: "bot:chartmode",
      group: t("cmd.group.bot"),
      title: `${t("term.modeTv")} ↔ ${t("term.modeBot")}`,
      keywords: "chart mode tradingview lightweight bot",
    });
  }

  cmds.push(
    {
      id: "pref:theme",
      group: t("cmd.group.prefs"),
      title: t("pop.theme", { theme: state.theme.toUpperCase() }),
      keywords: "theme obsidian graphite frost dark light",
    },
    {
      id: "pref:lang",
      group: t("cmd.group.prefs"),
      title: t("pop.lang"),
      keywords: "language english portuguese pt",
    },
    {
      id: "pref:privacy",
      group: t("cmd.group.prefs"),
      title: state.privacyMode ? t("topbar.privacyShow") : t("topbar.privacyHide"),
      hint: "H",
      keywords: "privacy hide balances mask",
    },
    {
      id: "export:csv",
      group: t("cmd.group.prefs"),
      title: t("pos.exportCsv"),
      keywords: "export csv trades download",
    },
    {
      id: "export:backup",
      group: t("cmd.group.prefs"),
      title: t("set.exportBackup"),
      keywords: "export backup json",
    },
    {
      id: "export:report",
      group: t("cmd.group.prefs"),
      title: t("set.exportHtmlReport"),
      keywords: "export report html pdf print",
    }
  );

  return cmds;
}

export function filterPaletteCommands(
  cmds: PaletteCommand[],
  query: string
): PaletteCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return cmds.slice(0, 14);
  const terms = q.split(/\s+/).filter(Boolean);
  return cmds
    .filter((c) => {
      const hay = `${c.title} ${c.group} ${c.hint ?? ""} ${c.keywords}`.toLowerCase();
      return terms.every((term) => hay.includes(term));
    })
    .slice(0, 14);
}

export function renderCommandPaletteHtml(snap: CloudSnapshot | null): string {
  if (!state.cmdPaletteOpen) return "";
  const all = buildPaletteCommands(snap);
  const items = filterPaletteCommands(all, state.cmdPaletteQuery);
  const clampedIdx =
    items.length > 0 ? Math.max(0, Math.min(items.length - 1, state.cmdPaletteIndex)) : 0;
  state.cmdPaletteIndex = clampedIdx;

  const listHtml =
    items.length === 0
      ? `<div class="cmd-empty">${esc(t("cmd.empty"))}</div>`
      : items
          .map((c, idx) => {
            const active = idx === clampedIdx ? " active" : "";
            return `
              <button type="button" class="cmd-item${active}" data-cmd-id="${esc(c.id)}" data-cmd-idx="${idx}">
                <span class="cmd-group">${esc(c.group)}</span>
                <span class="cmd-title">${esc(c.title)}</span>
                ${c.hint ? `<span class="cmd-hint mono">${esc(c.hint)}</span>` : ""}
              </button>`;
          })
          .join("");

  return `
    <div id="cmdPaletteBackdrop" class="cmd-backdrop">
      <div class="cmd-dialog" role="dialog" aria-modal="true">
        <div class="cmd-input-wrap">
          <span class="cmd-kbd-badge mono">Ctrl+K</span>
          <input id="cmdPaletteInput" class="cmd-input" type="text" value="${esc(state.cmdPaletteQuery)}" placeholder="${esc(t("cmd.placeholder"))}" autocomplete="off" />
        </div>
        <div id="cmdPaletteList" class="cmd-list">${listHtml}</div>
      </div>
    </div>
  `;
}
