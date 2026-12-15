import { calculateUnrealizedPnl } from "../engine/riskManager.ts";
import type { LiveTicker } from "../exchange/mexcPublic.ts";
import type { ScoredNewsItem } from "../news/newsService.ts";
import { isEntrySessionAllowed } from "../strategies/base.ts";
import { listPrimaryStrategies } from "../strategies/index.ts";
import {
  escapeHtml,
  type InlineKeyboard,
  type TelegramView,
} from "../telegram/bot.ts";
import type {
  ClosedTrade,
  DeskReport,
  MacroStatus,
  NotificationPrefs,
  Position,
  PriceAlert,
  RiskConfig,
  SystemHealthInfo,
} from "../types.ts";
import type { PaperStats } from "./paperBroker.ts";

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
      if ((reason as string) === "TIME_STOP") return "Time-Stop (Sem tração)";
      return reason;
  }
}

type PositionWithExcursions = Position & {
  mfeR?: number;
  maeR?: number;
  liquidationPrice?: number;
};

function fallbackLiqPrice(side: Position["side"], entryPrice: number, leverage: number): number {
  const lev = Math.max(1, leverage);
  const mmr = 0.005;
  const raw =
    side === "LONG"
      ? entryPrice * (1 - 1 / lev + mmr)
      : entryPrice * (1 + 1 / lev - mmr);
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

export interface TelegramProfileViewContext {
  profileLabel?: string;
  strategyName?: string;
  includeDesktopKeyButton?: boolean;
  stats: PaperStats;
  risk: RiskConfig;
  symbols: string[];
  latestTickers: Map<string, LiveTicker>;
  getLatestPrice: (symbol: string) => number | undefined;
  recentTrades: ClosedTrade[];
}

export function buildMainKeyboard(
  ctx: Pick<TelegramProfileViewContext, "stats" | "includeDesktopKeyButton">
): InlineKeyboard {
  const toggleBtn =
    ctx.stats.paused || ctx.stats.killSwitch
      ? { text: "▶️ Retomar", callback_data: "resume" }
      : { text: "⏸️ Pausar", callback_data: "pause" };

  const rows: InlineKeyboard = [
    [
      { text: "📊 Estado", callback_data: "status" },
      { text: "📡 Mercados", callback_data: "markets" },
      { text: "📈 Gráficos", callback_data: "chart" },
    ],
    [
      { text: `📂 Posições (${ctx.stats.openPositions.length})`, callback_data: "positions" },
      { text: "💰 Lucro", callback_data: "pnl" },
      { text: "🧠 Quant Desk", callback_data: "desk" },
    ],
    [
      { text: "📊 Relatório PNG", callback_data: "report" },
      { text: "📰 Notícias", callback_data: "news" },
      { text: "🗓️ Macro", callback_data: "macro" },
    ],
    [
      { text: "🔔 Alertas", callback_data: "alerts" },
      { text: "⚙️ Estratégia", callback_data: "strategy" },
      { text: "🛡️ Risco", callback_data: "risk" },
    ],
    [
      { text: "⚡ Trade", callback_data: "trade_menu" },
      { text: "🔕 Notif.", callback_data: "notify" },
      { text: "🩺 Saúde", callback_data: "health" },
    ],
    [
      { text: "📜 Histórico", callback_data: "history" },
      { text: "📎 CSV", callback_data: "export" },
    ],
  ];

  if (ctx.includeDesktopKeyButton) {
    rows.push([
      { text: "🖥️ App PC", callback_data: "desktop_key" },
      toggleBtn,
      { text: "🚨 Emergência", callback_data: "kill_ask" },
    ]);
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

  const lines = [
    title,
    ``,
    `Saldo: <b>${fmtMoney(stats.equity)}</b> (${fmtPct(stats.netReturnPct)})`,
    `Drawdown: <b>${stats.drawdownPct.toFixed(2)}%</b> de ${risk.maxDrawdownKillPct}%`,
    `Posições: <b>${stats.openPositions.length}</b> de ${risk.maxConcurrentPositions} abertas`,
    `Validação: <b>Dia ${Math.floor(stats.daysRunning)}</b> de 90`,
  ];
  if (ctx.strategyName) {
    lines.push(`Estratégia: <code>${escapeHtml(ctx.strategyName)}</code>`);
  }

  return {
    text: lines.join("\n"),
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

  const blocks = positions.map((rawPos) => {
    const p = rawPos as PositionWithExcursions;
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
    const t1Tag = p.t1Hit
      ? " · ✅ T1 fechado (50%)"
      : p.t1Price && p.t1Price > 0
      ? ` · T1: ${fmtPrice(p.t1Price)}`
      : "";
    const liqPrice =
      typeof p.liquidationPrice === "number" && p.liquidationPrice > 0
        ? p.liquidationPrice
        : fallbackLiqPrice(p.side, p.entryPrice, p.leverage);
    const liqText = liqPrice > 0 ? ` · Liq: ${fmtPrice(liqPrice)}` : "";
    const mfeR = typeof p.mfeR === "number" && Number.isFinite(p.mfeR) ? p.mfeR : 0;
    const maeR = typeof p.maeR === "number" && Number.isFinite(p.maeR) ? p.maeR : 0;
    const excursionLine =
      mfeR !== 0 || maeR !== 0
        ? `MFE: <b>+${Math.max(0, mfeR).toFixed(2)}R</b> · MAE: <b>-${Math.abs(maeR).toFixed(2)}R</b>`
        : "";

    return [
      `${dot} <b>${escapeHtml(shortSym(p.symbol))}</b> · ${p.side} (${p.leverage}x)`,
      `${fmtPrice(p.entryPrice)} → ${fmtPrice(mark)} (${fmtPct(movePct)})`,
      `Investido: <b>${fmtMoney(p.marginUsed)}</b> · Exposição: ${fmtMoney(p.notional)}`,
      `PnL: <b>${fmtMoney(upnl, true)}</b>`,
      `Stop: ${fmtPrice(p.stopLoss)}${secured ? " · 🛡️ Protegido" : " · Trailing"}${t1Tag}${liqText}`,
      ...(excursionLine ? [excursionLine] : []),
    ].join("\n");
  });

  const closeRows: InlineKeyboard = positions.flatMap((p) => [
    [
      {
        text: `❌ Fechar ${shortSym(p.symbol)}`,
        callback_data: `close_pos:${p.symbol}`,
      },
      {
        text: `✂️ 50%`,
        callback_data: `partial_pos:${p.symbol}:50`,
      },
      {
        text: `🛡️ SL→BE`,
        callback_data: `be_pos:${p.symbol}`,
      },
      {
        text: `📈 Gráfico`,
        callback_data: `chart:${p.symbol}:Min60`,
      },
    ],
    [
      { text: `SL -0.5%`, callback_data: `nudge_sl:${p.symbol}:-0.5` },
      { text: `SL +0.5%`, callback_data: `nudge_sl:${p.symbol}:+0.5` },
      { text: `TP +1%`, callback_data: `nudge_tp:${p.symbol}:+1` },
    ],
  ]);

  return {
    text: [
      `<b>Posições Abertas${labelSuffix} (${positions.length} / ${ctx.risk.maxConcurrentPositions})</b>`,
      ``,
      blocks.join("\n\n"),
    ].join("\n"),
    keyboard: [...closeRows, ...buildMainKeyboard(ctx)],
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

export function buildChartMenuView(ctx: TelegramProfileViewContext): TelegramView {
  const labelSuffix = ctx.profileLabel ? ` · ${escapeHtml(ctx.profileLabel)}` : "";
  const keyboard: InlineKeyboard = [
    [
      { text: "📊 Equity (PNG)", callback_data: "chart:equity" },
      { text: "📉 Drawdown (PNG)", callback_data: "chart:dd" },
    ],
    [
      { text: "📊 PnL Ativos (PNG)", callback_data: "chart:assets" },
      { text: "📋 Relatório PNG", callback_data: "report" },
    ],
  ];

  const symButtons = ctx.symbols.map((sym) => ({
    text: `📈 ${shortSym(sym)}`,
    callback_data: `chart:${sym}:Min60`,
  }));
  for (let i = 0; i < symButtons.length; i += 3) {
    keyboard.push(symButtons.slice(i, i + 3));
  }
  keyboard.push([
    { text: "🧠 Quant Desk", callback_data: "desk" },
    { text: "⬅️ Menu", callback_data: "status" },
  ]);

  return {
    text: [
      `<b>📈 Gráficos${labelSuffix}</b>`,
      ``,
      `Escolhe um gráfico para gerar em alta definição (PNG):`,
      `• <b>Equity / Drawdown / PnL Ativos</b>: métricas da conta`,
      `• <b>Velas (15m / 1H / 4H)</b>: candlesticks + EMA20 + Entrada / SL / T1 / TP / Pendentes`,
    ].join("\n"),
    keyboard,
  };
}

export function buildStrategyMenuView(
  ctx: TelegramProfileViewContext & {
    strategies?: Array<{ name: string; description: string; timeframe?: string }>;
  }
): TelegramView {
  const labelSuffix = ctx.profileLabel ? ` · ${escapeHtml(ctx.profileLabel)}` : "";
  const available = ctx.strategies ?? listPrimaryStrategies();
  const active = ctx.strategyName || "";

  const lines = available.map((s) => {
    const isActive = s.name === active;
    const tf = s.timeframe ? ` [${s.timeframe}]` : "";
    return `${isActive ? "✅" : "•"} <code>${escapeHtml(s.name)}</code>${escapeHtml(tf)}`;
  });

  const keyboard: InlineKeyboard = [];
  for (let i = 0; i < available.length; i += 2) {
    const row = available.slice(i, i + 2).map((s) => ({
      text: `${s.name === active ? "✅ " : ""}${s.name}`,
      callback_data: `set_strategy:${s.name}`,
    }));
    keyboard.push(row);
  }
  keyboard.push([
    { text: "🛡️ Risco", callback_data: "risk" },
    { text: "⬅️ Menu", callback_data: "status" },
  ]);

  return {
    text: [
      `<b>⚙️ Estratégia${labelSuffix}</b>`,
      ``,
      `Ativa: <b><code>${escapeHtml(active || "—")}</code></b>`,
      ``,
      ...lines,
    ].join("\n"),
    keyboard,
  };
}

export function buildRiskMenuView(ctx: TelegramProfileViewContext): TelegramView {
  const { risk, profileLabel } = ctx;
  const labelSuffix = profileLabel ? ` · ${escapeHtml(profileLabel)}` : "";
  const feeMode = risk.feeMode ?? "mexc_auto";
  const sizingMode = risk.sizingMode ?? "fixed";
  const coolOffOn = risk.lossStreakCoolOff ?? true;

  return {
    text: [
      `<b>🛡️ Gestão de Risco${labelSuffix}</b>`,
      ``,
      `Risco por trade: <b>${risk.riskPerTradePct}%</b>`,
      `Alavancagem máx.: <b>${risk.maxLeverage}x</b>`,
      `Posições máx.: <b>${risk.maxConcurrentPositions}</b> (Cluster: ${risk.maxPositionsPerCluster ?? 1})`,
      `Modo Taxas: <b>${escapeHtml(feeMode)}</b> (${(risk.takerFeeRate * 100).toFixed(3)}%)`,
      `Sizing: <b>${escapeHtml(sizingMode)}</b>`,
      `Cool-off perdas: <b>${coolOffOn ? "Ativo" : "Desligado"}</b> (${risk.maxConsecutiveLosses ?? 3} perdas → ${risk.coolOffMinutes ?? 45}m)`,
      `Kill-Switch DD: <b>-${risk.maxDrawdownKillPct}%</b>`,
    ].join("\n"),
    keyboard: [
      [
        { text: "Risco 0.5%", callback_data: "set_risk:riskPct:0.5" },
        { text: "Risco 1.0%", callback_data: "set_risk:riskPct:1" },
        { text: "Risco 2.0%", callback_data: "set_risk:riskPct:2" },
      ],
      [
        { text: "Lev 3x", callback_data: "set_risk:lev:3" },
        { text: "Lev 5x", callback_data: "set_risk:lev:5" },
        { text: "Lev 10x", callback_data: "set_risk:lev:10" },
        { text: "Lev 20x", callback_data: "set_risk:lev:20" },
      ],
      [
        { text: "Taxas: MEXC Auto", callback_data: "set_risk:feeMode:mexc_auto" },
        { text: "Taxas: Conservador", callback_data: "set_risk:feeMode:conservative" },
      ],
      [
        { text: "Sizing: Fixed", callback_data: "set_risk:sizing:fixed" },
        { text: "Vol Scaled", callback_data: "set_risk:sizing:vol_scaled" },
        { text: "1/4 Kelly", callback_data: "set_risk:sizing:quarter_kelly" },
      ],
      [
        {
          text: coolOffOn ? "🧊 Cool-Off: ON" : "🔥 Cool-Off: OFF",
          callback_data: "set_risk:cooloff:toggle",
        },
        { text: "⬅️ Menu", callback_data: "status" },
      ],
    ],
  };
}

export function buildTradeMenuView(ctx: TelegramProfileViewContext): TelegramView {
  const labelSuffix = ctx.profileLabel ? ` · ${escapeHtml(ctx.profileLabel)}` : "";
  const openBySym = new Map(ctx.stats.openPositions.map((p) => [p.symbol, p]));

  const lines = ctx.symbols.map((sym) => {
    const t = ctx.latestTickers.get(sym);
    const px = t ? fmtPrice(t.lastPrice) : "—";
    const pos = openBySym.get(sym);
    const tag = pos ? ` · <b>${pos.side} aberto</b>` : "";
    return `• <b>${escapeHtml(shortSym(sym))}</b>: ${px}${tag}`;
  });

  const keyboard: InlineKeyboard = ctx.symbols.map((sym) => {
    const pos = openBySym.get(sym);
    if (pos) {
      return [
        { text: `❌ Fechar ${shortSym(sym)}`, callback_data: `close_pos:${sym}` },
        { text: `📈 ${shortSym(sym)}`, callback_data: `chart:${sym}` },
      ];
    }
    return [
      { text: `🟢 Long ${shortSym(sym)}`, callback_data: `trade_open:${sym}:LONG` },
      { text: `🔴 Short ${shortSym(sym)}`, callback_data: `trade_open:${sym}:SHORT` },
      { text: `📈`, callback_data: `chart:${sym}` },
    ];
  });

  keyboard.push([
    { text: `📂 Posições (${ctx.stats.openPositions.length})`, callback_data: "positions" },
    { text: "🧠 Quant Desk", callback_data: "desk" },
    { text: "⬅️ Menu", callback_data: "status" },
  ]);

  return {
    text: [
      `<b>⚡ Trade Rápido (Paper)${labelSuffix}</b>`,
      ``,
      `Executa ordem manual ao preço atual com SL/TP automáticos (ATR + Leis de Risco):`,
      ``,
      ...lines,
    ].join("\n"),
    keyboard,
  };
}

function verdictBadge(verdict: DeskReport["verdict"]): string {
  switch (verdict) {
    case "GO":
      return "🟢 GO";
    case "GO_SMALLER":
      return "🟡 GO SMALLER";
    case "NO_GO":
      return "🔴 NO GO";
  }
}

export function buildDeskView(
  input: DeskReport | DeskReport[],
  options?: { profileLabel?: string; selectedSymbol?: string }
): TelegramView {
  const reports = Array.isArray(input) ? input : [input];
  const labelSuffix = options?.profileLabel ? ` · ${escapeHtml(options.profileLabel)}` : "";

  if (reports.length === 0) {
    return {
      text: [
        `<b>🧠 Quant Desk${labelSuffix}</b>`,
        ``,
        `Sem dados de mercado suficientes para análise neste momento.`,
      ].join("\n"),
      keyboard: [
        [
          { text: "🔄 Atualizar", callback_data: "desk" },
          { text: "⬅️ Menu", callback_data: "status" },
        ],
      ],
    };
  }

  const featured =
    (options?.selectedSymbol
      ? reports.find((r) => r.symbol.toUpperCase() === options.selectedSymbol?.toUpperCase())
      : undefined) ?? reports[0]!;

  const summaryLines = reports.map((r) => {
    const marker = r.symbol === featured.symbol ? "▸ " : "";
    return `${marker}<b>${escapeHtml(shortSym(r.symbol))}</b> · ${verdictBadge(r.verdict)} (${r.confidence}%) · ${escapeHtml(r.regime)} · ADX ${r.adx.toFixed(0)}`;
  });

  const bullBlock =
    featured.bullPoints.length > 0
      ? featured.bullPoints.slice(0, 3).map((b) => `  + ${escapeHtml(b)}`).join("\n")
      : `  + Sem sinais bull relevantes`;
  const bearBlock =
    featured.bearPoints.length > 0
      ? featured.bearPoints.slice(0, 3).map((b) => `  - ${escapeHtml(b)}`).join("\n")
      : `  - Sem sinais bear relevantes`;

  const keyboard: InlineKeyboard = [];
  const symBtns = reports.map((r) => ({
    text: `${r.symbol === featured.symbol ? "▸ " : ""}${shortSym(r.symbol)}`,
    callback_data: `desk:${r.symbol}`,
  }));
  for (let i = 0; i < symBtns.length; i += 3) {
    keyboard.push(symBtns.slice(i, i + 3));
  }
  keyboard.push([
    { text: `📈 Gráfico ${shortSym(featured.symbol)}`, callback_data: `chart:${featured.symbol}` },
    { text: "🔄 Atualizar", callback_data: `desk:${featured.symbol}` },
    { text: "⬅️ Menu", callback_data: "status" },
  ]);

  return {
    text: [
      `<b>🧠 Quant Desk — Bull vs Bear${labelSuffix}</b>`,
      ``,
      ...summaryLines,
      ``,
      `<b>Foco: ${escapeHtml(shortSym(featured.symbol))}</b> · ${verdictBadge(featured.verdict)}`,
      `Preço: <b>${fmtPrice(featured.price)}</b> · Regime: <b>${escapeHtml(featured.regime)}</b> (${escapeHtml(featured.trendDir)}, ADX ${featured.adx.toFixed(1)})`,
      `Plano: Entrada ${fmtPrice(featured.entry)} | SL ${fmtPrice(featured.stopLoss)} | T1 ${fmtPrice(featured.target1)} | T2 ${fmtPrice(featured.target2)} (R:R ${featured.rrRatio.toFixed(2)})`,
      ``,
      `<b>🐂 Bull:</b>`,
      bullBlock,
      `<b>🐻 Bear:</b>`,
      bearBlock,
      ``,
      `<b>⚖️ Juiz:</b> ${escapeHtml(featured.judgeNote)}`,
    ].join("\n"),
    keyboard,
  };
}

export function buildNewsView(
  items: ScoredNewsItem[],
  options?: { profileLabel?: string; updatedAt?: number }
): TelegramView {
  const labelSuffix = options?.profileLabel ? ` · ${escapeHtml(options.profileLabel)}` : "";
  const top = items.slice(0, 8);
  const updatedStr = options?.updatedAt
    ? new Date(options.updatedAt).toISOString().slice(11, 16) + " UTC"
    : "agora";

  if (top.length === 0) {
    return {
      text: [
        `<b>📰 Notícias${labelSuffix}</b>`,
        ``,
        `Sem notícias disponíveis neste momento. Tenta atualizar dentro de momentos.`,
      ].join("\n"),
      keyboard: [
        [
          { text: "🔄 Atualizar", callback_data: "news" },
          { text: "⬅️ Menu", callback_data: "status" },
        ],
      ],
    };
  }

  const now = Date.now();
  const blocks = top.map((item) => {
    const icon = item.impact === "high" ? "🔴" : item.impact === "relevant" ? "🟡" : "⚪";
    const ageMin = Math.max(1, Math.round((now - item.publishedAt) / 60_000));
    const ageLabel = ageMin >= 60 ? `${Math.round(ageMin / 60)}h` : `${ageMin}m`;
    const safeTitle = escapeHtml(item.title);
    const headline = /^https?:\/\//i.test(item.url)
      ? `<a href="${escapeHtml(item.url)}">${safeTitle}</a>`
      : safeTitle;
    return `${icon} ${headline}\n<i>${escapeHtml(item.source)} · ${ageLabel} · ${escapeHtml(item.reasonTag)}</i>`;
  });

  return {
    text: [
      `<b>📰 Notícias Relevantes${labelSuffix}</b> <i>(${updatedStr})</i>`,
      ``,
      ...blocks,
    ].join("\n\n"),
    keyboard: [
      [
        { text: "🔄 Atualizar Notícias", callback_data: "news" },
        { text: "🧠 Quant Desk", callback_data: "desk" },
      ],
      [{ text: "⬅️ Menu", callback_data: "status" }],
    ],
  };
}

export function formatOpenAlert(p: Position, profileLabel?: string): TelegramView {
  const isLong = p.side === "LONG";
  const baseTitle = isLong
    ? `🟢 <b>Compra aberta · ${escapeHtml(shortSym(p.symbol))}</b>`
    : `🔴 <b>Venda aberta · ${escapeHtml(shortSym(p.symbol))}</b>`;
  const title = profileLabel ? `${baseTitle} <i>(${escapeHtml(profileLabel)})</i>` : baseTitle;
  const slPct = Math.abs((p.stopLoss - p.entryPrice) / p.entryPrice) * 100;
  const tpLine =
    p.takeProfit > 0 ? `Take Profit: <b>${fmtPrice(p.takeProfit)}</b>` : `Take Profit: Trailing`;

  return {
    text: [
      title,
      ``,
      `Direção: ${p.side} (${p.leverage}x)`,
      `Investido (Margem): <b>${fmtMoney(p.marginUsed)}</b>`,
      `Exposição (${p.leverage}x): ${fmtMoney(p.notional)} · Risco ~${p.initialRiskUsdt.toFixed(0)} USDT`,
      `Entrada: <b>${fmtPrice(p.entryPrice)}</b>`,
      `Stop Loss: ${fmtPrice(p.stopLoss)} (-${slPct.toFixed(2)}%)`,
      tpLine,
    ].join("\n"),
    keyboard: [
      [
        { text: "📂 Ver Posições", callback_data: "positions" },
        { text: "📈 Gráfico", callback_data: `chart:${p.symbol}` },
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

export function formatExtremeFundingAlert(
  symbol: string,
  fundingRatePct: number,
  profileLabel?: string
): TelegramView {
  const sym = shortSym(symbol);
  const sign = fundingRatePct >= 0 ? "+" : "";
  const crowdSide = fundingRatePct >= 0 ? "Longs pagam Shorts" : "Shorts pagam Longs";
  const header = `⚡ <b>Funding Extremo · ${escapeHtml(sym)}</b>${
    profileLabel ? ` <i>(${escapeHtml(profileLabel)})</i>` : ""
  }`;
  return {
    text: [
      header,
      ``,
      `Taxa 8h atual: <b>${sign}${fundingRatePct.toFixed(4)}%</b>`,
      `Pressão: ${crowdSide} — atenção a squeeze / custo de manutenção.`,
    ].join("\n"),
    keyboard: [
      [
        { text: "📂 Posições", callback_data: "positions" },
        { text: `📈 Gráfico ${sym}`, callback_data: `chart:${symbol}` },
      ],
    ],
  };
}

export function buildAlertsView(
  alerts: PriceAlert[],
  latestTickers: Map<string, LiveTicker>,
  symbols: string[],
  profileLabel?: string
): TelegramView {
  const labelSuffix = profileLabel ? ` · ${escapeHtml(profileLabel)}` : "";
  const active = alerts.filter((a) => !a.triggeredAt);
  const triggered = alerts.filter((a) => Boolean(a.triggeredAt)).slice(0, 4);

  const lines: string[] = [
    `<b>🔔 Alertas de Preço${labelSuffix} (${active.length} ativos)</b>`,
    ``,
    `Cria alertas por comando: <code>/alerts BTC &gt; 105000</code> ou <code>/alerts XAU &lt; 2600</code>`,
  ];

  if (active.length === 0 && triggered.length === 0) {
    lines.push(``, `Sem alertas configurados. Usa os atalhos ±2% abaixo ou escreve /alerts.`);
  } else {
    if (active.length > 0) {
      lines.push(``);
      for (const a of active.slice(0, 10)) {
        const cur = latestTickers.get(a.symbol)?.lastPrice;
        const op = a.direction === "above" ? "&gt;" : "&lt;";
        const dist =
          cur && cur > 0 ? ` (${(((a.targetPrice - cur) / cur) * 100).toFixed(2)}%)` : "";
        const note = a.note ? ` — <i>${escapeHtml(a.note)}</i>` : "";
        lines.push(`• <b>${escapeHtml(shortSym(a.symbol))}</b> ${op} <b>${fmtPrice(a.targetPrice)}</b>${dist}${note}`);
      }
    }
    if (triggered.length > 0) {
      lines.push(``, `<b>Disparados recentemente:</b>`);
      for (const a of triggered) {
        const op = a.direction === "above" ? "&gt;" : "&lt;";
        lines.push(
          `✅ ${escapeHtml(shortSym(a.symbol))} ${op} ${fmtPrice(a.targetPrice)} @ ${fmtPrice(a.triggeredPrice ?? a.targetPrice)}`
        );
      }
    }
  }

  const keyboard: InlineKeyboard = [];
  for (const a of active.slice(0, 6)) {
    const op = a.direction === "above" ? ">" : "<";
    keyboard.push([
      {
        text: `🗑️ Remover ${shortSym(a.symbol)} ${op} ${fmtPrice(a.targetPrice)}`,
        callback_data: `alert_del:${a.id}`,
      },
    ]);
  }
  const quickSyms = symbols.slice(0, 3);
  if (quickSyms.length > 0) {
    keyboard.push(
      quickSyms.map((s) => ({
        text: `🔔 ${shortSym(s)} +2%`,
        callback_data: `alert_quick:${s}:+2`,
      }))
    );
    keyboard.push(
      quickSyms.map((s) => ({
        text: `🔔 ${shortSym(s)} -2%`,
        callback_data: `alert_quick:${s}:-2`,
      }))
    );
  }
  keyboard.push([
    { text: "🔄 Atualizar", callback_data: "alerts" },
    { text: "⬅️ Menu", callback_data: "status" },
  ]);

  return { text: lines.join("\n"), keyboard };
}

export function buildMacroView(status: MacroStatus, profileLabel?: string): TelegramView {
  const labelSuffix = profileLabel ? ` · ${escapeHtml(profileLabel)}` : "";
  const guardState = status.inBlackout
    ? `🔴 <b>BLACKOUT ATIVO</b> — ${escapeHtml(status.blackoutReason)}`
    : `🟢 <b>Sem blackout</b> (janela ±${status.guardMinutes} min)`;

  const nextLine = status.nextEvent
    ? `Próximo evento: <b>${escapeHtml(status.nextEvent.title)}</b> (${new Date(status.nextEvent.timestamp).toISOString().slice(0, 16).replace("T", " ")} UTC · em ${status.minutesToNext ?? "?"} min)`
    : `Sem eventos US de alto impacto nas próximas horas.`;

  const listLines = status.upcoming.slice(0, 6).map((ev) => {
    const icon = ev.impact === "HIGH" ? "🔴" : "🟡";
    const ts = new Date(ev.timestamp).toISOString().slice(5, 16).replace("T", " ");
    return `${icon} <code>${ts} UTC</code> · ${escapeHtml(ev.title)}`;
  });

  return {
    text: [
      `<b>🗓️ Calendário Macro (US)${labelSuffix}</b>`,
      ``,
      guardState,
      nextLine,
      ``,
      ...(listLines.length ? listLines : [`Sem eventos agendados.`]),
    ].join("\n"),
    keyboard: [
      [
        { text: "🔄 Atualizar Macro", callback_data: "macro" },
        { text: "📰 Notícias", callback_data: "news" },
      ],
      [{ text: "⬅️ Menu", callback_data: "status" }],
    ],
  };
}

export function buildNotifyView(prefs: NotificationPrefs, profileLabel?: string): TelegramView {
  const labelSuffix = profileLabel ? ` · ${escapeHtml(profileLabel)}` : "";
  const icon = (v: boolean) => (v ? "🟢" : "⚪");
  const quietStr = prefs.quietHoursEnabled
    ? `Ativo (${String(prefs.quietStartUtc).padStart(2, "0")}:00–${String(prefs.quietEndUtc).padStart(2, "0")}:00 UTC)`
    : `Desligado`;

  return {
    text: [
      `<b>🔕 Preferências de Notificação${labelSuffix}</b>`,
      ``,
      `${icon(prefs.entries)} Entradas (Auto &amp; Limit)`,
      `${icon(prefs.exits)} Fechos de Posição`,
      `${icon(prefs.partials)} Saídas Parciais / SL→BE`,
      `${icon(prefs.priceAlerts)} Alertas de Preço`,
      `${icon(prefs.macroAlerts)} Alertas Macro (FOMC/CPI/NFP)`,
      `${icon(prefs.fundingAlerts)} Funding Extremo`,
      `${icon(prefs.regimeAlerts)} Mudança de Regime`,
      `${icon(prefs.watchdogAlerts)} Watchdog Servidor / WS`,
      `🌙 Silêncio: <b>${quietStr}</b> (Kill-Switch passa sempre)`,
    ].join("\n"),
    keyboard: [
      [
        { text: `${icon(prefs.entries)} Entradas`, callback_data: "notify_toggle:entries" },
        { text: `${icon(prefs.exits)} Fechos`, callback_data: "notify_toggle:exits" },
        { text: `${icon(prefs.partials)} Parciais`, callback_data: "notify_toggle:partials" },
      ],
      [
        { text: `${icon(prefs.priceAlerts)} Preços`, callback_data: "notify_toggle:priceAlerts" },
        { text: `${icon(prefs.macroAlerts)} Macro`, callback_data: "notify_toggle:macroAlerts" },
        { text: `${icon(prefs.fundingAlerts)} Funding`, callback_data: "notify_toggle:fundingAlerts" },
      ],
      [
        { text: `${icon(prefs.regimeAlerts)} Regimes`, callback_data: "notify_toggle:regimeAlerts" },
        { text: `${icon(prefs.watchdogAlerts)} Watchdog`, callback_data: "notify_toggle:watchdogAlerts" },
      ],
      [
        {
          text: prefs.quietHoursEnabled ? "🌙 Silêncio 23-07: ON" : "🌙 Silêncio 23-07: OFF",
          callback_data: "notify_toggle:quietHoursEnabled",
        },
        { text: "⬅️ Menu", callback_data: "status" },
      ],
    ],
  };
}

export function buildHealthView(health: SystemHealthInfo, profileLabel?: string): TelegramView {
  const labelSuffix = profileLabel ? ` · ${escapeHtml(profileLabel)}` : "";
  const upH = Math.floor(health.uptimeSec / 3600);
  const upM = Math.floor((health.uptimeSec % 3600) / 60);
  const wsBadge = health.wsConnected
    ? `🟢 Conectado (${health.wsLastTickAgoSec ?? 0}s atrás)`
    : `🔴 Desconectado`;

  return {
    text: [
      `<b>🩺 Saúde do Motor Cloud${labelSuffix}</b>`,
      ``,
      `Versão: <code>v${escapeHtml(health.version)}</code>`,
      `WebSocket MEXC: ${wsBadge}`,
      `Uptime: <b>${upH}h ${upM}m</b>`,
      `Memória RSS: <b>${health.memRssMb.toFixed(1)} MB</b>`,
      `Perfis ativos: <b>${health.activeProfiles}</b>`,
    ].join("\n"),
    keyboard: [
      [
        { text: "🔄 Atualizar", callback_data: "health" },
        { text: "⬅️ Menu", callback_data: "status" },
      ],
    ],
  };
}
