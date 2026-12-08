import { calculateUnrealizedPnl } from "../engine/riskManager.ts";
import type { LiveTicker } from "../exchange/mexcPublic.ts";
import type { PaperStats } from "./paperBroker.ts";
import { isEntrySessionAllowed } from "../strategies/base.ts";
import {
  escapeHtml,
  type InlineKeyboard,
  type TelegramView,
} from "../telegram/bot.ts";
import type { ClosedTrade, Position, RiskConfig } from "../types.ts";

export function fmtMoney(v: number, signed = false): string {
  const s = signed && v > 0 ? "+" : "";
  return `${s}${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDT`;
}

export function fmtPrice(v: number): string {
  if (!Number.isFinite(v) || v === 0) return "—";
  if (v >= 1000) return v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (v >= 10) return v.toFixed(2);
  return v.toFixed(4);
}

export function fmtPct(v: number, signed = true): string {
  const s = signed && v > 0 ? "+" : "";
  return `${s}${v.toFixed(2)}%`;
}

export function shortSym(sym: string): string {
  return sym.replace("_USDT", "").replace("_USDC", "");
}

export function exitLabel(reason: ClosedTrade["exitReason"]): string {
  switch (reason) {
    case "STOP_LOSS":
      return "Stop / Trailing";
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

export interface TelegramProfileViewContext {
  profileLabel?: string;
  includeDesktopKeyButton?: boolean;
  stats: PaperStats;
  risk: RiskConfig;
  symbols: string[];
  latestTickers: Map<string, LiveTicker>;
  getLatestPrice: (symbol: string) => number | undefined;
  recentTrades: ClosedTrade[];
}

export function buildMainKeyboard(ctx: Pick<TelegramProfileViewContext, "stats" | "includeDesktopKeyButton">): InlineKeyboard {
  const toggleBtn =
    ctx.stats.paused || ctx.stats.killSwitch
      ? { text: "▶️ Retomar", callback_data: "resume" }
      : { text: "⏸️ Pausar", callback_data: "pause" };

  const rows: InlineKeyboard = [
    [
      { text: "📊 Estado", callback_data: "status" },
      { text: "📡 Mercados", callback_data: "markets" },
    ],
    [
      { text: `📂 Posições (${ctx.stats.openPositions.length})`, callback_data: "positions" },
      { text: "💰 Lucro", callback_data: "pnl" },
    ],
    [
      { text: "📜 Histórico", callback_data: "history" },
      { text: "📎 CSV", callback_data: "export" },
    ],
  ];

  if (ctx.includeDesktopKeyButton) {
    rows.push([{ text: "🖥️ App PC", callback_data: "desktop_key" }, toggleBtn]);
    rows.push([{ text: "🚨 Emergência", callback_data: "kill_ask" }]);
  } else {
    rows.push([toggleBtn, { text: "🚨 Emergência", callback_data: "kill_ask" }]);
  }

  return rows;
}

export function buildStatusView(ctx: TelegramProfileViewContext): TelegramView {
  const { stats, risk, profileLabel } = ctx;
  const statusTag = stats.killSwitch
    ? "🔴 Bloqueado (Kill-Switch)"
    : stats.paused
    ? "🟡 Pausado"
    : stats.throttled
    ? "🟡 Ativo (Risco -50%)"
    : "🟢 Ativo";

  const title = profileLabel
    ? `<b>MEXC Quant · ${escapeHtml(profileLabel)}</b> · ${statusTag}`
    : `<b>MEXC Quant</b> · ${statusTag}`;

  return {
    text: [
      title,
      ``,
      `Saldo: <b>${fmtMoney(stats.equity)}</b> (${fmtPct(stats.netReturnPct)})`,
      `Drawdown: <b>${stats.drawdownPct.toFixed(2)}%</b> de ${risk.maxDrawdownKillPct}%`,
      `Posições: <b>${stats.openPositions.length}</b> de ${risk.maxConcurrentPositions} abertas`,
      `Validação: <b>Dia ${Math.floor(stats.daysRunning)}</b> de 90`,
    ].join("\n"),
    keyboard: buildMainKeyboard(ctx),
  };
}

export function buildMarketsView(ctx: TelegramProfileViewContext): TelegramView {
  const now = Date.now();
  const openSyms = new Set(ctx.stats.openPositions.map((p) => p.symbol));

  const rows = ctx.symbols.map((sym) => {
    const t = ctx.latestTickers.get(sym);
    const sessionOk = isEntrySessionAllowed(sym, now, ctx.risk.tradfiWeekendFilter);
    const name = shortSym(sym).padEnd(7, " ");
    const price = t ? fmtPrice(t.lastPrice).padStart(10, " ") : "       ...";
    const mark = !sessionOk ? " (FDS)" : openSyms.has(sym) ? " ●" : "";
    return `${name} ${price}${mark}`;
  });

  const hhmm = new Date(now).toISOString().slice(11, 16);
  const title = ctx.profileLabel
    ? `<b>Mercados · ${escapeHtml(ctx.profileLabel)}</b>`
    : `<b>Mercados MEXC</b>`;

  return {
    text: [
      title,
      ``,
      `<pre>${escapeHtml(rows.join("\n"))}</pre>`,
      `Atualizado às ${hhmm} UTC`,
    ].join("\n"),
    keyboard: buildMainKeyboard(ctx),
  };
}

export function buildPositionsView(ctx: TelegramProfileViewContext): TelegramView {
  const positions = ctx.stats.openPositions;
  const labelSuffix = ctx.profileLabel ? ` · ${escapeHtml(ctx.profileLabel)}` : "";

  if (positions.length === 0) {
    return {
      text: [
        `<b>Posições Abertas${labelSuffix} (0 / ${ctx.risk.maxConcurrentPositions})</b>`,
        ``,
        `Sem posições abertas de momento.`,
        `Vais receber um alerta automático assim que o bot entrar num trade.`,
      ].join("\n"),
      keyboard: buildMainKeyboard(ctx),
    };
  }

  const blocks = positions.map((p) => {
    const mark = ctx.getLatestPrice(p.symbol) ?? p.entryPrice;
    const upnl = calculateUnrealizedPnl(p.side, p.entryPrice, mark, p.quantity);
    const movePct =
      p.side === "LONG"
        ? ((mark - p.entryPrice) / p.entryPrice) * 100
        : ((p.entryPrice - mark) / p.entryPrice) * 100;
    const dot = p.side === "LONG" ? "🟢" : "🔴";
    const secured =
      (p.side === "LONG" && p.stopLoss >= p.entryPrice) ||
      (p.side === "SHORT" && p.stopLoss <= p.entryPrice);

    return [
      `${dot} <b>${escapeHtml(shortSym(p.symbol))}</b> · ${p.side} (${p.leverage}x)`,
      `${fmtPrice(p.entryPrice)} → ${fmtPrice(mark)} (${fmtPct(movePct)})`,
      `PnL: <b>${fmtMoney(upnl, true)}</b>`,
      `Stop: ${fmtPrice(p.stopLoss)}${secured ? " · 🛡️ Protegido" : " · Trailing"}`,
    ].join("\n");
  });

  return {
    text: [
      `<b>Posições Abertas${labelSuffix} (${positions.length} / ${ctx.risk.maxConcurrentPositions})</b>`,
      ``,
      blocks.join("\n\n"),
    ].join("\n"),
    keyboard: buildMainKeyboard(ctx),
  };
}

export function buildPnlView(ctx: TelegramProfileViewContext): TelegramView {
  const { stats, risk, profileLabel } = ctx;
  const totalFriction = stats.totalFeesUsdt + stats.totalFundingUsdt;
  const title = profileLabel
    ? `<b>Performance · ${escapeHtml(profileLabel)}</b>`
    : `<b>Resumo de Performance</b>`;

  return {
    text: [
      title,
      ``,
      `Capital inicial: ${fmtMoney(risk.initialCapital)}`,
      `Saldo atual: <b>${fmtMoney(stats.equity)}</b>`,
      `Lucro líquido: <b>${fmtMoney(stats.netProfitUsdt, true)}</b> (${fmtPct(stats.netReturnPct)})`,
      ``,
      `Trades fechados: ${stats.closedCount} (Win Rate ${stats.winRatePct.toFixed(0)}%)`,
      `Profit Factor: ${stats.profitFactor.toFixed(2)}`,
      `Custos (Taxas + Funding): ${fmtMoney(-totalFriction)}`,
    ].join("\n"),
    keyboard: buildMainKeyboard(ctx),
  };
}

export function buildHistoryView(ctx: TelegramProfileViewContext): TelegramView {
  const title = ctx.profileLabel
    ? `<b>Últimos Trades · ${escapeHtml(ctx.profileLabel)}</b>`
    : `<b>Últimos Trades</b>`;

  if (ctx.recentTrades.length === 0) {
    return {
      text: [title, ``, `Ainda sem trades fechados.`].join("\n"),
      keyboard: buildMainKeyboard(ctx),
    };
  }

  const lines = ctx.recentTrades.map((t) => {
    const icon = t.netPnlUsdt >= 0 ? "✅" : "❌";
    const dateStr = new Date(t.exitTime).toISOString().slice(5, 10);
    return `${icon} <b>${escapeHtml(shortSym(t.symbol))}</b> ${t.side} · <b>${fmtMoney(t.netPnlUsdt, true)}</b> (${dateStr})`;
  });

  return {
    text: [title, ``, ...lines].join("\n"),
    keyboard: buildMainKeyboard(ctx),
  };
}

export function formatOpenAlert(p: Position, profileLabel?: string): TelegramView {
  const isLong = p.side === "LONG";
  const baseTitle = isLong
    ? `🟢 <b>Compra aberta · ${escapeHtml(shortSym(p.symbol))}</b>`
    : `🔴 <b>Venda aberta · ${escapeHtml(shortSym(p.symbol))}</b>`;
  const title = profileLabel ? `${baseTitle} <i>(${escapeHtml(profileLabel)})</i>` : baseTitle;
  const slPct = Math.abs((p.stopLoss - p.entryPrice) / p.entryPrice) * 100;

  return {
    text: [
      title,
      ``,
      `Direção: ${p.side} (${p.leverage}x)`,
      `Entrada: <b>${fmtPrice(p.entryPrice)}</b>`,
      `Stop Loss: ${fmtPrice(p.stopLoss)} (-${slPct.toFixed(2)}%)`,
      `Tamanho: ${fmtMoney(p.notional)} · Risco ~${p.initialRiskUsdt.toFixed(0)} USDT`,
    ].join("\n"),
    keyboard: [
      [
        { text: "📂 Ver Posições", callback_data: "positions" },
        { text: "📊 Estado", callback_data: "status" },
      ],
    ],
  };
}

export function formatCloseAlert(
  t: ClosedTrade,
  newEquity: number,
  profileLabel?: string
): TelegramView {
  const icon = t.netPnlUsdt >= 0 ? "✅" : "❌";
  const header = `${icon} <b>Trade fechado · ${escapeHtml(shortSym(t.symbol))}</b>${
    profileLabel ? ` <i>(${escapeHtml(profileLabel)})</i>` : ""
  }`;
  return {
    text: [
      header,
      ``,
      `${t.side} (${t.leverage}x) · ${fmtPrice(t.entryPrice)} → ${fmtPrice(t.exitPrice)}`,
      `Resultado: <b>${fmtMoney(t.netPnlUsdt, true)}</b> (${t.rMultiple >= 0 ? "+" : ""}${t.rMultiple.toFixed(2)}R)`,
      `Motivo: ${escapeHtml(exitLabel(t.exitReason))}`,
      `Novo saldo: <b>${fmtMoney(newEquity)}</b>`,
    ].join("\n"),
    keyboard: [
      [
        { text: "📊 Estado", callback_data: "status" },
        { text: "📜 Histórico", callback_data: "history" },
      ],
    ],
  };
}

export function formatBreakevenAlert(p: Position): TelegramView {
  const dirLabel = p.side === "LONG" ? "acima da entrada" : "abaixo da entrada";
  return {
    text: [
      `🛡️ <b>Lucro protegido · ${escapeHtml(shortSym(p.symbol))}</b>`,
      ``,
      `Stop Loss movido para <b>${fmtPrice(p.stopLoss)}</b>`,
      `(${dirLabel} em ${fmtPrice(p.entryPrice)})`,
    ].join("\n"),
    keyboard: [[{ text: "📂 Ver Posições", callback_data: "positions" }]],
  };
}
