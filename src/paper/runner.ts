import { classifyAsset } from "../config.ts";
import { calculateUnrealizedPnl } from "../engine/riskManager.ts";
import {
  fetchLiveTicker,
  fetchRecentKlines,
  getClosedCandles,
  type LiveTicker,
} from "../exchange/mexcPublic.ts";
import { isEntrySessionAllowed } from "../strategies/base.ts";
import { getStrategy } from "../strategies/index.ts";
import {
  escapeHtml,
  TelegramController,
  type InlineKeyboard,
  type TelegramView,
} from "../telegram/bot.ts";
import type { BotConfig, ClosedTrade, Position } from "../types.ts";
import { PaperBroker } from "./paperBroker.ts";

function fmtMoney(v: number, signed = false): string {
  const s = signed && v > 0 ? "+" : "";
  return `${s}${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDT`;
}

function fmtPrice(v: number): string {
  if (!Number.isFinite(v) || v === 0) return "—";
  if (v >= 1000) return v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (v >= 10) return v.toFixed(2);
  return v.toFixed(4);
}

function fmtPct(v: number, signed = true): string {
  const s = signed && v > 0 ? "+" : "";
  return `${s}${v.toFixed(2)}%`;
}

function shortSym(sym: string): string {
  return sym.replace("_USDT", "").replace("_USDC", "");
}

function exitLabel(reason: ClosedTrade["exitReason"]): string {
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

export class PaperRunner {
  private readonly config: BotConfig;
  private readonly broker: PaperBroker;
  private readonly telegram: TelegramController;
  private readonly strategy;
  private readonly latestTickers = new Map<string, LiveTicker>();
  private readonly breakevenNotified = new Set<string>();
  private running = false;
  private lastSnapshotTime = 0;

  constructor(config: BotConfig) {
    this.config = config;
    this.broker = new PaperBroker(config);
    this.telegram = new TelegramController(config.telegramBotToken, config.telegramChatId);
    this.strategy = getStrategy(config.strategyName);
  }

  private mainKeyboard(): InlineKeyboard {
    const s = this.broker.getStats();
    const toggleBtn =
      s.paused || s.killSwitch
        ? { text: "▶️ Retomar", callback_data: "resume" }
        : { text: "⏸️ Pausar", callback_data: "pause" };

    return [
      [
        { text: "📊 Estado", callback_data: "status" },
        { text: "📡 Mercados", callback_data: "markets" },
      ],
      [
        { text: `📂 Posições (${s.openPositions.length})`, callback_data: "positions" },
        { text: "💰 Lucro", callback_data: "pnl" },
      ],
      [
        { text: "📜 Histórico", callback_data: "history" },
        { text: "📎 CSV", callback_data: "export" },
      ],
      [toggleBtn, { text: "🚨 Emergência", callback_data: "kill_ask" }],
    ];
  }

  private buildStatusView(): TelegramView {
    const s = this.broker.getStats();
    const statusTag = s.killSwitch
      ? "🔴 Bloqueado (Kill-Switch)"
      : s.paused
      ? "🟡 Pausado"
      : s.throttled
      ? "🟡 Ativo (Risco -50%)"
      : "🟢 Ativo";

    const text = [
      `<b>MEXC Quant</b> · ${statusTag}`,
      ``,
      `Saldo: <b>${fmtMoney(s.equity)}</b> (${fmtPct(s.netReturnPct)})`,
      `Drawdown: <b>${s.drawdownPct.toFixed(2)}%</b> de ${this.config.risk.maxDrawdownKillPct}%`,
      `Posições: <b>${s.openPositions.length}</b> de ${this.config.risk.maxConcurrentPositions} abertas`,
      `Validação: <b>Dia ${Math.floor(s.daysRunning)}</b> de 90`,
    ].join("\n");

    return { text, keyboard: this.mainKeyboard() };
  }

  private buildMarketsView(): TelegramView {
    const now = Date.now();
    const openSyms = new Set(this.broker.storage.getOpenPositions().map((p) => p.symbol));

    const rows = this.config.symbols.map((sym) => {
      const t = this.latestTickers.get(sym);
      const sessionOk = isEntrySessionAllowed(sym, now, this.config.risk.tradfiWeekendFilter);
      const name = shortSym(sym).padEnd(7, " ");
      const price = t ? fmtPrice(t.lastPrice).padStart(10, " ") : "       ...";
      const mark = !sessionOk ? " (FDS)" : openSyms.has(sym) ? " ●" : "";
      return `${name} ${price}${mark}`;
    });

    const hhmm = new Date(now).toISOString().slice(11, 16);
    const text = [
      `<b>Mercados MEXC</b>`,
      ``,
      `<pre>${escapeHtml(rows.join("\n"))}</pre>`,
      `Atualizado às ${hhmm} UTC`,
    ].join("\n");

    return { text, keyboard: this.mainKeyboard() };
  }

  private buildPositionsView(): TelegramView {
    const positions = this.broker.storage.getOpenPositions();
    if (positions.length === 0) {
      return {
        text: [
          `<b>Posições Abertas (0 / ${this.config.risk.maxConcurrentPositions})</b>`,
          ``,
          `Sem posições abertas de momento.`,
          `Vais receber um alerta automático assim que o bot entrar num trade.`,
        ].join("\n"),
        keyboard: this.mainKeyboard(),
      };
    }

    const blocks = positions.map((p) => {
      const mark = this.broker.getLatestPrice(p.symbol) ?? p.entryPrice;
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
        `<b>Posições Abertas (${positions.length} / ${this.config.risk.maxConcurrentPositions})</b>`,
        ``,
        blocks.join("\n\n"),
      ].join("\n"),
      keyboard: this.mainKeyboard(),
    };
  }

  private buildPnlView(): TelegramView {
    const s = this.broker.getStats();
    const totalFriction = s.totalFeesUsdt + s.totalFundingUsdt;
    const text = [
      `<b>Resumo de Performance</b>`,
      ``,
      `Capital inicial: ${fmtMoney(this.config.risk.initialCapital)}`,
      `Saldo atual: <b>${fmtMoney(s.equity)}</b>`,
      `Lucro líquido: <b>${fmtMoney(s.netProfitUsdt, true)}</b> (${fmtPct(s.netReturnPct)})`,
      ``,
      `Trades fechados: ${s.closedCount} (Win Rate ${s.winRatePct.toFixed(0)}%)`,
      `Profit Factor: ${s.profitFactor.toFixed(2)}`,
      `Custos (Taxas + Funding): ${fmtMoney(-totalFriction)}`,
    ].join("\n");

    return { text, keyboard: this.mainKeyboard() };
  }

  private buildHistoryView(): TelegramView {
    const recent = this.broker.storage.getClosedTrades(8);
    if (recent.length === 0) {
      return {
        text: [`<b>Histórico de Trades</b>`, ``, `Ainda sem trades fechados.`].join("\n"),
        keyboard: this.mainKeyboard(),
      };
    }

    const lines = recent.map((t) => {
      const icon = t.netPnlUsdt >= 0 ? "✅" : "❌";
      const dateStr = new Date(t.exitTime).toISOString().slice(5, 10);
      return `${icon} <b>${escapeHtml(shortSym(t.symbol))}</b> ${t.side} · <b>${fmtMoney(t.netPnlUsdt, true)}</b> (${dateStr})`;
    });

    return {
      text: [`<b>Últimos Trades</b>`, ``, ...lines].join("\n"),
      keyboard: this.mainKeyboard(),
    };
  }

  private formatOpenAlert(p: Position): TelegramView {
    const isLong = p.side === "LONG";
    const title = isLong
      ? `🟢 <b>Compra aberta · ${escapeHtml(shortSym(p.symbol))}</b>`
      : `🔴 <b>Venda aberta · ${escapeHtml(shortSym(p.symbol))}</b>`;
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

  private formatCloseAlert(t: ClosedTrade, newEquity: number): TelegramView {
    const isWin = t.netPnlUsdt >= 0;
    const icon = isWin ? "✅" : "❌";
    return {
      text: [
        `${icon} <b>Trade fechado · ${escapeHtml(shortSym(t.symbol))}</b>`,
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

  async runSingleCycle(): Promise<void> {
    // 1. Refresh live tickers
    for (const sym of this.config.symbols) {
      try {
        const ticker = await fetchLiveTicker(sym);
        this.latestTickers.set(sym, ticker);
        this.broker.updateTicker(ticker);
      } catch (err) {
        console.error(`[TICKER] Failed for ${sym}:`, err);
      }
    }

    // 2. Evaluate open positions (funding, SL/TP, Trailing, Kill-Switch)
    const riskResult = this.broker.evaluateOpenPositionsAndRisk();
    for (const closed of riskResult.closedTrades) {
      this.breakevenNotified.delete(closed.id);
      const alert = this.formatCloseAlert(closed, this.broker.getEquity());
      console.log(alert.text.replace(/<[^>]+>/g, ""));
      await this.telegram.sendMessage(alert.text, alert.keyboard);
    }

    // One-time notification when Trailing Stop moves into guaranteed profit
    for (const pos of this.broker.storage.getOpenPositions()) {
      if (this.breakevenNotified.has(pos.id)) continue;
      const locked =
        (pos.side === "LONG" && pos.stopLoss > pos.entryPrice * 1.001) ||
        (pos.side === "SHORT" && pos.stopLoss < pos.entryPrice * 0.999);
      if (locked) {
        this.breakevenNotified.add(pos.id);
        await this.telegram.sendMessage(
          [
            `🛡️ <b>Lucro protegido · ${escapeHtml(shortSym(pos.symbol))}</b>`,
            ``,
            `Stop Loss movido para <b>${fmtPrice(pos.stopLoss)}</b>`,
            `(acima da entrada em ${fmtPrice(pos.entryPrice)})`,
          ].join("\n"),
          [[{ text: "📂 Ver Posições", callback_data: "positions" }]]
        );
      }
    }

    if (riskResult.killSwitchJustTriggered) {
      const text = [
        `🚨 <b>Kill-Switch Ativado (-${this.config.risk.maxDrawdownKillPct}%)</b>`,
        ``,
        `Todas as posições foram fechadas e o bot foi pausado por segurança.`,
      ].join("\n");
      console.error(text.replace(/<[^>]+>/g, ""));
      await this.telegram.sendMessage(text, this.mainKeyboard());
    }

    // 3. Evaluate newly closed 1h/4h bars
    const state = this.broker.storage.getState();
    const lastMap = { ...state.lastCandleTsJson };
    let stateDirty = false;

    for (const sym of this.config.symbols) {
      try {
        const rawCandles = await fetchRecentKlines(sym, "Min60", 480);
        const closedCandles = getClosedCandles(rawCandles);
        if (closedCandles.length < this.strategy.minBarsRequired) continue;

        const newestClosed = closedCandles[closedCandles.length - 1]!;
        const prevProcessed = lastMap[sym] ?? 0;

        if (newestClosed.timestamp <= prevProcessed) continue;

        if (prevProcessed === 0) {
          lastMap[sym] = newestClosed.timestamp;
          stateDirty = true;
          console.log(
            `[INIT] ${sym} synced to latest closed 1h bar ${new Date(
              newestClosed.timestamp
            ).toISOString()}`
          );
          continue;
        }

        lastMap[sym] = newestClosed.timestamp;
        stateDirty = true;

        const signals = this.strategy.generateSignals(sym, closedCandles, this.config.risk);
        const latestSignal = signals[signals.length - 1];
        if (!latestSignal) continue;

        const ticker = await fetchLiveTicker(sym);
        this.latestTickers.set(sym, ticker);
        this.broker.updateTicker(ticker);
        const res = this.broker.openFromSignal(latestSignal, ticker);

        if (res.opened && res.position) {
          const alert = this.formatOpenAlert(res.position);
          console.log(alert.text.replace(/<[^>]+>/g, ""));
          await this.telegram.sendMessage(alert.text, alert.keyboard);
        } else {
          console.log(`[SIGNAL-SKIPPED] ${sym} ${latestSignal.side}: ${res.reason}`);
        }
      } catch (err) {
        console.error(`[CYCLE] Error evaluating ${sym}:`, err);
      }
    }

    if (stateDirty) {
      const fresh = this.broker.storage.getState();
      fresh.lastCandleTsJson = lastMap;
      this.broker.storage.saveState(fresh);
    }

    // 4. Snapshot equity every 15 minutes
    if (Date.now() - this.lastSnapshotTime >= 15 * 60_000) {
      const s = this.broker.getStats();
      this.broker.storage.recordEquitySnapshot(
        s.equity,
        s.cash,
        s.drawdownPct,
        s.openPositions.length
      );
      this.lastSnapshotTime = Date.now();
    }

    // 5. Daily digest at 00:05+ UTC
    const todayUtc = new Date().toISOString().slice(0, 10);
    const freshState = this.broker.storage.getState();
    if (freshState.lastDailyReportDate !== todayUtc && new Date().getUTCHours() === 0) {
      freshState.lastDailyReportDate = todayUtc;
      this.broker.storage.saveState(freshState);
      const pnlView = this.buildPnlView();
      await this.telegram.sendMessage(
        `📅 <b>Resumo Diário · ${todayUtc}</b>\n\n${pnlView.text}`,
        this.mainKeyboard()
      );
    }
  }

  async start(once = false): Promise<void> {
    if (this.config.mode !== "paper") {
      throw new Error(
        "Safety guard: Live execution is locked until the 3-month Paper Trading validation is completed. Set BOT_MODE=paper."
      );
    }

    console.log(`\n=== MEXC Quant Paper Bot Starting ===`);
    console.log(this.buildStatusView().text.replace(/<[^>]+>/g, ""));
    console.log(
      `Telegram controller: ${
        this.telegram.isEnabled()
          ? "ENABLED (long-polling + inline buttons active)"
          : "OFFLINE (add TELEGRAM_BOT_TOKEN & TELEGRAM_CHAT_ID in .env to enable)"
      }\n`
    );

    if (once) {
      await this.runSingleCycle();
      console.log("\nSingle cycle complete (--once).");
      this.broker.storage.close();
      return;
    }

    this.running = true;
    this.telegram.startPolling({
      onStatus: () => this.buildStatusView(),
      onMarkets: () => this.buildMarketsView(),
      onPnl: () => this.buildPnlView(),
      onPositions: () => this.buildPositionsView(),
      onHistory: () => this.buildHistoryView(),
      onExport: () => {
        const filePath = this.broker.storage.exportTradesCsv(
          `reports/${this.config.instanceName}_trades.csv`
        );
        return { caption: `Histórico CSV (${this.config.instanceName})`, filePath };
      },
      onPause: () => {
        this.broker.setPaused(true);
        return this.buildStatusView();
      },
      onResume: () => {
        this.broker.setPaused(false, true);
        return this.buildStatusView();
      },
      onKillConfirm: () => ({
        text: [
          `🚨 <b>Confirmar Emergência?</b>`,
          ``,
          `Isto vai fechar todas as posições abertas ao preço atual e bloquear o bot.`,
        ].join("\n"),
        keyboard: [
          [
            { text: "✅ Sim, Fechar Tudo", callback_data: "kill_confirm" },
            { text: "↩️ Cancelar", callback_data: "status" },
          ],
        ],
      }),
      onKillExecute: () => {
        this.broker.emergencyKillAll();
        return this.buildStatusView();
      },
    });

    const welcome = this.buildStatusView();
    await this.telegram.sendMessage(welcome.text, welcome.keyboard);

    const shutdown = () => {
      console.log("\nShutting down gracefully...");
      this.running = false;
      this.telegram.stop();
      this.broker.storage.close();
      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);

    while (this.running) {
      await this.runSingleCycle();
      await new Promise((r) => setTimeout(r, this.config.heartbeatSeconds * 1000));
    }
  }
}
