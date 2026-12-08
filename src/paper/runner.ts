import {
  fetchLiveTicker,
  fetchRecentKlines,
  getClosedCandles,
  type LiveTicker,
} from "../exchange/mexcPublic.ts";
import { getStrategy } from "../strategies/index.ts";
import {
  TelegramController,
  type TelegramView,
} from "../telegram/bot.ts";
import type { BotConfig } from "../types.ts";
import { PaperBroker } from "./paperBroker.ts";
import {
  buildHistoryView,
  buildMainKeyboard,
  buildMarketsView,
  buildPnlView,
  buildPositionsView,
  buildStatusView,
  formatBreakevenAlert,
  formatCloseAlert,
  formatOpenAlert,
  type TelegramProfileViewContext,
} from "./telegramViews.ts";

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

  private viewContext(): TelegramProfileViewContext {
    return {
      stats: this.broker.getStats(),
      risk: this.config.risk,
      symbols: this.config.symbols,
      latestTickers: this.latestTickers,
      getLatestPrice: (sym) => this.broker.getLatestPrice(sym),
      recentTrades: this.broker.storage.getClosedTrades(8),
    };
  }

  private buildStatusView(): TelegramView {
    return buildStatusView(this.viewContext());
  }

  private buildMarketsView(): TelegramView {
    return buildMarketsView(this.viewContext());
  }

  private buildPositionsView(): TelegramView {
    return buildPositionsView(this.viewContext());
  }

  private buildPnlView(): TelegramView {
    return buildPnlView(this.viewContext());
  }

  private buildHistoryView(): TelegramView {
    return buildHistoryView(this.viewContext());
  }

  async runSingleCycle(): Promise<void> {
    // 1. Refresh live tickers (bounded concurrency)
    const tickerResults = await Promise.allSettled(
      this.config.symbols.map(async (sym) => ({ sym, ticker: await fetchLiveTicker(sym) }))
    );
    for (const res of tickerResults) {
      if (res.status === "fulfilled") {
        this.latestTickers.set(res.value.sym, res.value.ticker);
        this.broker.updateTicker(res.value.ticker);
      } else {
        console.error("[TICKER] Failed:", res.reason);
      }
    }

    // 2. Evaluate open positions (funding, SL/TP, Trailing, Kill-Switch)
    const riskResult = this.broker.evaluateOpenPositionsAndRisk();
    for (const closed of riskResult.closedTrades) {
      this.breakevenNotified.delete(closed.id);
      const alert = formatCloseAlert(closed, this.broker.getEquity());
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
        const beAlert = formatBreakevenAlert(pos);
        await this.telegram.sendMessage(beAlert.text, beAlert.keyboard);
      }
    }

    if (riskResult.killSwitchJustTriggered) {
      const text = [
        `🚨 <b>Kill-Switch Ativado (-${this.config.risk.maxDrawdownKillPct}%)</b>`,
        ``,
        `Todas as posições foram fechadas e o bot foi pausado por segurança.`,
      ].join("\n");
      console.error(text.replace(/<[^>]+>/g, ""));
      await this.telegram.sendMessage(text, buildMainKeyboard(this.viewContext()));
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
          const alert = formatOpenAlert(res.position);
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
        buildMainKeyboard(this.viewContext())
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
      try {
        await this.runSingleCycle();
      } catch (err) {
        console.error("[RUNNER] Unhandled error in runSingleCycle:", err);
      }
      await new Promise((r) => setTimeout(r, this.config.heartbeatSeconds * 1000));
    }
  }
}
