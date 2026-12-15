import crypto from "node:crypto";
import {
  applySlippage,
  calculateUnrealizedPnl,
  computeLiquidationPrice,
  computePositionSize,
  evaluateDrawdown,
} from "../engine/riskManager.ts";
import type { LiveTicker } from "../exchange/mexcPublic.ts";
import { isEntrySessionAllowed } from "../strategies/base.ts";
import type { BotConfig, ClosedTrade, PendingOrder, Position, Side, Signal } from "../types.ts";
import { PaperStorage } from "./storage.ts";

const EIGHT_HOURS_MS = 8 * 3_600_000;

function countMissedFundingBoundaries(lastFundingTime: number, now: number): {
  count: number;
  latestBoundary: number;
} {
  if (now <= lastFundingTime) return { count: 0, latestBoundary: lastFundingTime };
  const nextBoundary = Math.floor(lastFundingTime / EIGHT_HOURS_MS) * EIGHT_HOURS_MS + EIGHT_HOURS_MS;
  if (now < nextBoundary) return { count: 0, latestBoundary: lastFundingTime };
  const rawCount = Math.floor((now - nextBoundary) / EIGHT_HOURS_MS) + 1;
  const count = Math.min(12, Math.max(0, rawCount));
  const latestBoundary = Math.floor(now / EIGHT_HOURS_MS) * EIGHT_HOURS_MS;
  return { count, latestBoundary };
}

export interface PaperStats {
  equity: number;
  cash: number;
  peakEquity: number;
  drawdownPct: number;
  throttled: boolean;
  paused: boolean;
  killSwitch: boolean;
  openPositions: Position[];
  closedCount: number;
  winRatePct: number;
  profitFactor: number;
  netProfitUsdt: number;
  netReturnPct: number;
  totalFeesUsdt: number;
  totalFundingUsdt: number;
  daysRunning: number;
}

export interface PartialExitEvent {
  symbol: string;
  side: "LONG" | "SHORT";
  price: number;
  closedQuantity: number;
  realizedPnlUsdt: number;
  newStopLoss: number;
}

export class PaperBroker {
  readonly storage: PaperStorage;
  readonly config: BotConfig;
  private readonly latestTickers = new Map<string, LiveTicker>();
  private symbolTakerFees = new Map<string, number>();

  updateContractFees(map: Map<string, number>): void {
    this.symbolTakerFees = new Map(map);
  }

  getEffectiveTakerFee(symbol: string): number {
    const r = this.config.risk;
    if (r.feeMode === "conservative") return 0.0006;
    if (r.feeMode === "mexc_auto") return this.symbolTakerFees.get(symbol) ?? r.takerFeeRate;
    return r.takerFeeRate;
  }

  /**
   * Returns feeRate & slippageRate for an execution fill.
   * When `orderExecutionMode === "maker_post_only"` and `!isStopOrEmergency`
   * (normal limit entry, T1 partial, T2 take-profit), fee and slippage are 0.
   * Stop-loss, kill-switch, and manual market close always pay real taker fee + slippage.
   */
  getEffectiveFeeForFill(
    symbol: string,
    isStopOrEmergency: boolean,
    storedTakerFee?: number
  ): { feeRate: number; slippageRate: number } {
    if (this.config.risk.orderExecutionMode === "maker_post_only" && !isStopOrEmergency) {
      return { feeRate: 0, slippageRate: 0 };
    }
    const feeRate =
      storedTakerFee && storedTakerFee > 0 ? storedTakerFee : this.getEffectiveTakerFee(symbol);
    return {
      feeRate,
      slippageRate: this.config.risk.slippageRate,
    };
  }

  constructor(config: BotConfig) {
    this.config = config;
    this.storage = new PaperStorage(config.dbPath, config.risk.initialCapital);
  }

  updateTicker(ticker: LiveTicker): void {
    this.latestTickers.set(ticker.symbol, ticker);
  }

  getLatestPrice(symbol: string): number | undefined {
    return this.latestTickers.get(symbol)?.lastPrice;
  }

  getEquity(): number {
    const state = this.storage.getState();
    const positions = this.storage.getOpenPositions();
    let eq = state.cash;
    for (const pos of positions) {
      const ticker = this.latestTickers.get(pos.symbol);
      const mark = ticker?.fairPrice || ticker?.lastPrice || pos.entryPrice;
      const upnl = calculateUnrealizedPnl(pos.side, pos.entryPrice, mark, pos.quantity);
      eq += pos.marginUsed + upnl;
    }
    return eq;
  }

  openFromSignal(
    signal: Signal,
    ticker: LiveTicker,
    sizeMultiplier = 1
  ): { opened: boolean; position?: Position; reason: string } {
    if (!isEntrySessionAllowed(signal.symbol, Date.now(), this.config.risk.tradfiWeekendFilter)) {
      return { opened: false, reason: `Sessão TradFi fechada para ${signal.symbol}.` };
    }

    return this.storage.runTransaction(() => {
      const state = this.storage.getState();
      if (state.killSwitch) {
        return { opened: false, reason: "Kill-switch ativo (-20% Max DD)." };
      }
      if (state.paused) {
        return { opened: false, reason: "Bot em pausa manual (/pause)." };
      }

      const openPositions = this.storage.getOpenPositions();
      const dailyLimitPct = this.config.risk.dailyMaxLossPct ?? 0;
      if (dailyLimitPct > 0) {
        const now = new Date();
        const utcDayStart = Date.UTC(
          now.getUTCFullYear(),
          now.getUTCMonth(),
          now.getUTCDate()
        );
        const closedTodayPnl = this.storage
          .getClosedTrades()
          .filter((t) => t.exitTime >= utcDayStart)
          .reduce((acc, t) => acc + t.netPnlUsdt, 0);
        let openTodayUpnl = 0;
        for (const p of openPositions) {
          const tkr = this.latestTickers.get(p.symbol);
          const mark = tkr?.fairPrice || tkr?.lastPrice || p.entryPrice;
          openTodayUpnl += calculateUnrealizedPnl(p.side, p.entryPrice, mark, p.quantity);
        }
        const dailyPnl = closedTodayPnl + openTodayUpnl;
        const limitUsdt = this.config.risk.initialCapital * (dailyLimitPct / 100);
        if (dailyPnl <= -limitUsdt) {
          return {
            opened: false,
            reason: `Daily Max Loss Guard reached (${dailyPnl.toFixed(2)} <= -${limitUsdt.toFixed(2)} USDT). New entries paused until 00:00 UTC.`,
          };
        }
      }
      if (openPositions.some((p) => p.symbol === signal.symbol)) {
        return { opened: false, reason: `Já existe posição aberta em ${signal.symbol}.` };
      }

      if (ticker.spreadPct > this.config.risk.maxAllowedSpreadPct) {
        return {
          opened: false,
          reason: `Spread excessivo (${ticker.spreadPct.toFixed(3)}% > ${this.config.risk.maxAllowedSpreadPct}%). Entrada bloqueada.`,
        };
      }

      // Realistic order entry: maker_post_only -> 0% fee & 0 slippage; taker_market -> ask1/bid1 + slippage
      const entryFill = this.getEffectiveFeeForFill(signal.symbol, false);
      const baseFill =
        signal.side === "LONG" ? ticker.ask1 || ticker.lastPrice : ticker.bid1 || ticker.lastPrice;
      const entryPrice = applySlippage(baseFill, signal.side, true, entryFill.slippageRate);

      const stopLoss =
        signal.side === "LONG" ? entryPrice - signal.slDistance : entryPrice + signal.slDistance;
      const takeProfit =
        signal.tpDistance > 0
          ? signal.side === "LONG"
            ? entryPrice + signal.tpDistance
            : entryPrice - signal.tpDistance
          : 0;
      const trailingDist =
        signal.trailingAtrMult && signal.trailingAtrMult > 0
          ? Math.max(signal.trailingAtrMult * signal.atr, signal.slDistance)
          : 0;

      const equity = this.getEquity();
      const sizing = computePositionSize({
        equity,
        freeMargin: state.cash,
        peakEquity: state.peakEquity,
        entryPrice,
        stopLoss,
        side: signal.side,
        openPositionsCount: openPositions.length,
        symbol: signal.symbol,
        openSymbols: openPositions.map((p) => p.symbol),
        risk:
          sizeMultiplier < 1
            ? {
                ...this.config.risk,
                riskPerTradePct: this.config.risk.riskPerTradePct * Math.max(0.05, sizeMultiplier),
              }
            : this.config.risk,
      });

      if (!sizing.allowed) {
        return { opened: false, reason: sizing.rejectReason ?? "Rejeitado pelo Risk Manager." };
      }

      const takerRate = this.getEffectiveTakerFee(signal.symbol);
      const entryFee = sizing.notional * entryFill.feeRate;
      if (state.cash < sizing.marginUsed + entryFee) {
        return { opened: false, reason: "Margem livre insuficiente após taxa de entrada." };
      }

      const pos: Position = {
        id: `PP-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
        symbol: signal.symbol,
        side: signal.side,
        strategy: signal.strategy,
        entryTime: Date.now(),
        entryPrice,
        quantity: sizing.quantity,
        notional: sizing.notional,
        marginUsed: sizing.marginUsed,
        leverage: sizing.leverage,
        stopLoss,
        takeProfit,
        trailingDist,
        bestPrice: entryPrice,
        initialRiskUsdt: sizing.riskUsdt,
        entryFeeUsdt: entryFee,
        fundingPaidUsdt: 0,
        lastFundingTime: Date.now(),
        reason: signal.reason,
        t1Price: takeProfit > 0 ? entryPrice + 0.5 * (takeProfit - entryPrice) : 0,
        t1Hit: false,
        originalQuantity: sizing.quantity,
        partialRealizedPnlUsdt: 0,
        effectiveTakerFeeRate: takerRate,
        mfePrice: entryPrice,
        maePrice: entryPrice,
        mfeR: 0,
        maeR: 0,
        liquidationPrice: computeLiquidationPrice(signal.side, entryPrice, sizing.leverage),
      };

      state.cash -= pos.marginUsed + entryFee;
      this.storage.saveState(state);
      this.storage.upsertOpenPosition(pos);

      return { opened: true, position: pos, reason: "Posição aberta em Paper Trading." };
    });
  }

  /**
   * Opens a manual or pending-triggered position with explicit SL/TP and optional
   * clamped risk% / leverage overrides.
   */
  openCustomOrder(
    params: {
      symbol: string;
      side: Side;
      entryPrice?: number;
      stopLoss: number;
      takeProfit: number;
      strategy?: string;
      reason?: string;
      riskPct?: number;
      leverage?: number;
      isMakerLimit?: boolean;
    },
    ticker: LiveTicker
  ): { opened: boolean; position?: Position; reason: string } {
    const symbol = params.symbol.trim().toUpperCase();
    if (!isEntrySessionAllowed(symbol, Date.now(), this.config.risk.tradfiWeekendFilter)) {
      return { opened: false, reason: `Sessão TradFi fechada para ${symbol}.` };
    }

    return this.storage.runTransaction(() => {
      const state = this.storage.getState();
      if (state.killSwitch) {
        return { opened: false, reason: "Kill-switch ativo." };
      }
      if (state.paused) {
        return { opened: false, reason: "Bot em pausa manual (/pause)." };
      }

      const openPositions = this.storage.getOpenPositions();
      const dailyLimitPct = this.config.risk.dailyMaxLossPct ?? 0;
      if (dailyLimitPct > 0) {
        const now = new Date();
        const utcDayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
        const closedTodayPnl = this.storage
          .getClosedTrades()
          .filter((t) => t.exitTime >= utcDayStart)
          .reduce((acc, t) => acc + t.netPnlUsdt, 0);
        let openTodayUpnl = 0;
        for (const p of openPositions) {
          const tkr = this.latestTickers.get(p.symbol);
          const mark = tkr?.fairPrice || tkr?.lastPrice || p.entryPrice;
          openTodayUpnl += calculateUnrealizedPnl(p.side, p.entryPrice, mark, p.quantity);
        }
        const dailyPnl = closedTodayPnl + openTodayUpnl;
        const limitUsdt = this.config.risk.initialCapital * (dailyLimitPct / 100);
        if (dailyPnl <= -limitUsdt) {
          return {
            opened: false,
            reason: `Daily Max Loss Guard reached (${dailyPnl.toFixed(2)} <= -${limitUsdt.toFixed(2)} USDT).`,
          };
        }
      }

      if (openPositions.some((p) => p.symbol === symbol)) {
        return { opened: false, reason: `Já existe posição aberta em ${symbol}.` };
      }

      const isMaker = Boolean(params.isMakerLimit);
      if (!isMaker && ticker.spreadPct > this.config.risk.maxAllowedSpreadPct) {
        return {
          opened: false,
          reason: `Spread excessivo (${ticker.spreadPct.toFixed(3)}% > ${this.config.risk.maxAllowedSpreadPct}%).`,
        };
      }

      const entryFill = isMaker
        ? {
            feeRate:
              this.config.risk.orderExecutionMode === "maker_post_only" ? 0 : 0,
            slippageRate: 0,
          }
        : this.getEffectiveFeeForFill(symbol, false);

      const baseFill =
        params.entryPrice && params.entryPrice > 0
          ? params.entryPrice
          : params.side === "LONG"
          ? ticker.ask1 || ticker.lastPrice
          : ticker.bid1 || ticker.lastPrice;
      const entryPrice = applySlippage(baseFill, params.side, true, entryFill.slippageRate);

      const stopLoss = Number(params.stopLoss);
      const takeProfit = Number(params.takeProfit);
      if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
        return { opened: false, reason: "Preço de entrada inválido." };
      }
      if (!Number.isFinite(stopLoss) || stopLoss <= 0) {
        return { opened: false, reason: "Stop Loss inválido." };
      }
      if (params.side === "LONG" && stopLoss >= entryPrice) {
        return { opened: false, reason: "Stop Loss para LONG tem de ser inferior à entrada." };
      }
      if (params.side === "SHORT" && stopLoss <= entryPrice) {
        return { opened: false, reason: "Stop Loss para SHORT tem de ser superior à entrada." };
      }
      if (!Number.isFinite(takeProfit) || takeProfit < 0) {
        return { opened: false, reason: "Take Profit inválido." };
      }
      if (takeProfit > 0) {
        if (params.side === "LONG" && takeProfit <= entryPrice) {
          return { opened: false, reason: "Take Profit para LONG tem de ser superior à entrada." };
        }
        if (params.side === "SHORT" && takeProfit >= entryPrice) {
          return { opened: false, reason: "Take Profit para SHORT tem de ser inferior à entrada." };
        }
      }

      const customRisk =
        params.riskPct !== undefined && Number.isFinite(params.riskPct)
          ? Math.min(5, Math.max(0.1, params.riskPct))
          : this.config.risk.riskPerTradePct;
      const customLev =
        params.leverage !== undefined && Number.isFinite(params.leverage)
          ? Math.min(this.config.risk.maxLeverage, Math.max(1, params.leverage))
          : this.config.risk.maxLeverage;

      const equity = this.getEquity();
      const sizing = computePositionSize({
        equity,
        freeMargin: state.cash,
        peakEquity: state.peakEquity,
        entryPrice,
        stopLoss,
        side: params.side,
        openPositionsCount: openPositions.length,
        symbol,
        openSymbols: openPositions.map((p) => p.symbol),
        risk: {
          ...this.config.risk,
          riskPerTradePct: customRisk,
          maxLeverage: customLev,
        },
      });

      if (!sizing.allowed) {
        return { opened: false, reason: sizing.rejectReason ?? "Rejeitado pelo Risk Manager." };
      }

      const takerRate = this.getEffectiveTakerFee(symbol);
      const entryFee = sizing.notional * entryFill.feeRate;
      if (state.cash < sizing.marginUsed + entryFee) {
        return { opened: false, reason: "Margem livre insuficiente após taxa de entrada." };
      }

      const pos: Position = {
        id: `PP-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
        symbol,
        side: params.side,
        strategy: params.strategy || "manual_order",
        entryTime: Date.now(),
        entryPrice,
        quantity: sizing.quantity,
        notional: sizing.notional,
        marginUsed: sizing.marginUsed,
        leverage: sizing.leverage,
        stopLoss,
        takeProfit,
        trailingDist: 0,
        bestPrice: entryPrice,
        initialRiskUsdt: sizing.riskUsdt,
        entryFeeUsdt: entryFee,
        fundingPaidUsdt: 0,
        lastFundingTime: Date.now(),
        reason: params.reason || "Custom Order",
        t1Price: takeProfit > 0 ? entryPrice + 0.5 * (takeProfit - entryPrice) : 0,
        t1Hit: false,
        originalQuantity: sizing.quantity,
        partialRealizedPnlUsdt: 0,
        effectiveTakerFeeRate: takerRate,
        mfePrice: entryPrice,
        maePrice: entryPrice,
        mfeR: 0,
        maeR: 0,
        liquidationPrice: computeLiquidationPrice(params.side, entryPrice, sizing.leverage),
      };

      state.cash -= pos.marginUsed + entryFee;
      this.storage.saveState(state);
      this.storage.upsertOpenPosition(pos);

      return { opened: true, position: pos, reason: "Posição aberta em Paper Trading." };
    });
  }

  closePosition(
    pos: Position,
    rawExitPrice: number,
    exitReason: ClosedTrade["exitReason"]
  ): ClosedTrade {
    return this.storage.runTransaction(() => {
      const state = this.storage.getState();
      const isStopOrEmergency =
        exitReason === "STOP_LOSS" || exitReason === "KILL_SWITCH" || exitReason === "MANUAL_CLOSE";
      const exitFill = this.getEffectiveFeeForFill(
        pos.symbol,
        isStopOrEmergency,
        pos.effectiveTakerFeeRate
      );
      const exitPrice = applySlippage(rawExitPrice, pos.side, false, exitFill.slippageRate);
      const exitNotional = exitPrice * pos.quantity;
      const exitFee = exitNotional * exitFill.feeRate;
      const grossPnl = calculateUnrealizedPnl(pos.side, pos.entryPrice, exitPrice, pos.quantity);
      const totalFees = pos.entryFeeUsdt + exitFee;
      const netPnl = grossPnl - totalFees - pos.fundingPaidUsdt + (pos.partialRealizedPnlUsdt ?? 0);
      const rMultiple = pos.initialRiskUsdt > 0 ? netPnl / pos.initialRiskUsdt : 0;

      state.cash += pos.marginUsed + grossPnl - exitFee;
      this.storage.deleteOpenPosition(pos.symbol);
      // Persist updated cash BEFORE calling getEquity() so peakEquity includes realized PnL & returned margin!
      this.storage.saveState(state);

      const trade: ClosedTrade = {
        id: pos.id,
        symbol: pos.symbol,
        side: pos.side,
        strategy: pos.strategy,
        entryTime: pos.entryTime,
        exitTime: Date.now(),
        entryPrice: pos.entryPrice,
        exitPrice,
        quantity: pos.quantity,
        notional: pos.notional,
        marginUsed: pos.marginUsed,
        leverage: pos.leverage,
        stopLoss: pos.stopLoss,
        takeProfit: pos.takeProfit,
        exitReason,
        grossPnlUsdt: grossPnl,
        feesUsdt: totalFees,
        fundingUsdt: pos.fundingPaidUsdt,
        netPnlUsdt: netPnl,
        rMultiple,
        returnOnEquityPct: (netPnl / Math.max(1, this.config.risk.initialCapital)) * 100,
        mfeR: pos.mfeR ?? 0,
        maeR: pos.maeR ?? 0,
      };

      this.storage.recordClosedTrade(trade);

      const equityNow = this.getEquity();
      if (equityNow > state.peakEquity) {
        state.peakEquity = equityNow;
        this.storage.saveState(state);
      }

      return trade;
    });
  }

  closePositionPartial(pos: Position, rawExitPrice: number): PartialExitEvent | null {
    if (pos.t1Hit || pos.quantity <= 0) return null;
    return this.storage.runTransaction(() => {
      const state = this.storage.getState();
      const partialFill = this.getEffectiveFeeForFill(pos.symbol, false, pos.effectiveTakerFeeRate);
      const rate = partialFill.feeRate;
      const exitPrice = applySlippage(rawExitPrice, pos.side, false, partialFill.slippageRate);
      const closeQty = pos.quantity / 2;
      const gross = calculateUnrealizedPnl(pos.side, pos.entryPrice, exitPrice, closeQty);
      const exitFee = exitPrice * closeQty * rate;
      const entryShare = pos.entryFeeUsdt / 2;
      const realized = gross - exitFee - entryShare;
      const marginReleased = pos.marginUsed / 2;
      state.cash += marginReleased + gross - exitFee;
      this.storage.saveState(state);
      pos.quantity -= closeQty;
      pos.notional /= 2;
      pos.marginUsed -= marginReleased;
      pos.entryFeeUsdt -= entryShare;
      pos.partialRealizedPnlUsdt = (pos.partialRealizedPnlUsdt ?? 0) + realized;
      pos.t1Hit = true;
      const bufferRate = pos.effectiveTakerFeeRate || this.getEffectiveTakerFee(pos.symbol);
      const buffer = pos.entryPrice * bufferRate * 2;
      if (pos.side === "LONG") {
        pos.stopLoss = Math.max(pos.stopLoss, pos.entryPrice + buffer);
      } else {
        pos.stopLoss = Math.min(pos.stopLoss, pos.entryPrice - buffer);
      }
      this.storage.upsertOpenPosition(pos);
      return {
        symbol: pos.symbol,
        side: pos.side,
        price: exitPrice,
        closedQuantity: closeQty,
        realizedPnlUsdt: realized,
        newStopLoss: pos.stopLoss,
      };
    });
  }

  /**
   * Manual partial close of any fraction in [0.1, 0.9] (e.g. 0.25 or 0.50).
   * Optionally shifts Stop Loss to fee-buffered Breakeven.
   */
  closePositionPartialFraction(
    symbolRaw: string,
    rawExitPrice: number,
    fraction: number,
    moveSlToBe = false
  ): PartialExitEvent {
    const symbol = symbolRaw.trim().toUpperCase();
    const frac = Math.min(0.9, Math.max(0.1, Number(fraction) || 0.5));
    return this.storage.runTransaction(() => {
      const pos = this.storage.getOpenPositions().find((p) => p.symbol === symbol);
      if (!pos || pos.quantity <= 0) {
        throw new Error(`Sem posição aberta em ${symbol}.`);
      }
      const state = this.storage.getState();
      const partialFill = this.getEffectiveFeeForFill(pos.symbol, true, pos.effectiveTakerFeeRate);
      const exitPrice = applySlippage(rawExitPrice, pos.side, false, partialFill.slippageRate);
      const closeQty = pos.quantity * frac;
      const gross = calculateUnrealizedPnl(pos.side, pos.entryPrice, exitPrice, closeQty);
      const exitFee = exitPrice * closeQty * partialFill.feeRate;
      const entryShare = pos.entryFeeUsdt * frac;
      const realized = gross - exitFee - entryShare;
      const marginReleased = pos.marginUsed * frac;

      state.cash += marginReleased + gross - exitFee;
      this.storage.saveState(state);

      pos.quantity -= closeQty;
      pos.notional *= 1 - frac;
      pos.marginUsed -= marginReleased;
      pos.entryFeeUsdt -= entryShare;
      pos.partialRealizedPnlUsdt = (pos.partialRealizedPnlUsdt ?? 0) + realized;
      if (frac >= 0.45) pos.t1Hit = true;

      if (moveSlToBe) {
        const bufferRate = pos.effectiveTakerFeeRate || this.getEffectiveTakerFee(pos.symbol);
        const buffer = pos.entryPrice * bufferRate * 2;
        if (pos.side === "LONG" && rawExitPrice > pos.entryPrice + buffer) {
          pos.stopLoss = Math.max(pos.stopLoss, pos.entryPrice + buffer);
        } else if (pos.side === "SHORT" && rawExitPrice < pos.entryPrice - buffer) {
          pos.stopLoss = Math.min(pos.stopLoss, pos.entryPrice - buffer);
        }
      }

      this.storage.upsertOpenPosition(pos);
      const eqNow = this.getEquity();
      if (eqNow > state.peakEquity) {
        state.peakEquity = eqNow;
        this.storage.saveState(state);
      }

      return {
        symbol: pos.symbol,
        side: pos.side,
        price: exitPrice,
        closedQuantity: closeQty,
        realizedPnlUsdt: realized,
        newStopLoss: pos.stopLoss,
      };
    });
  }

  /** Updates Stop Loss, Take Profit, and/or Trailing distance on an open position. */
  updatePositionSlTp(
    symbolRaw: string,
    patch: { stopLoss?: number; takeProfit?: number; trailingDist?: number }
  ): Position {
    const symbol = symbolRaw.trim().toUpperCase();
    return this.storage.runTransaction(() => {
      const pos = this.storage.getOpenPositions().find((p) => p.symbol === symbol);
      if (!pos) {
        throw new Error(`Sem posição aberta em ${symbol}.`);
      }
      const mark = this.getLatestPrice(symbol) ?? pos.entryPrice;
      const nextSl =
        patch.stopLoss !== undefined ? Number(patch.stopLoss) : pos.stopLoss;
      const nextTp =
        patch.takeProfit !== undefined ? Number(patch.takeProfit) : pos.takeProfit;

      if (!Number.isFinite(nextSl) || nextSl <= 0) {
        throw new Error("Stop Loss inválido.");
      }
      if (!Number.isFinite(nextTp) || nextTp < 0) {
        throw new Error("Take Profit inválido.");
      }

      if (pos.side === "LONG") {
        if (nextSl >= mark) {
          throw new Error(`Stop Loss para LONG tem de ser inferior ao preço atual (${mark.toFixed(4)}).`);
        }
        if (nextTp !== 0 && nextTp <= mark) {
          throw new Error(`Take Profit para LONG tem de ser superior ao preço atual (${mark.toFixed(4)}).`);
        }
      } else {
        if (nextSl <= mark) {
          throw new Error(`Stop Loss para SHORT tem de ser superior ao preço atual (${mark.toFixed(4)}).`);
        }
        if (nextTp !== 0 && nextTp >= mark) {
          throw new Error(`Take Profit para SHORT tem de ser inferior ao preço atual (${mark.toFixed(4)}).`);
        }
      }

      if (patch.trailingDist !== undefined) {
        const td = Number(patch.trailingDist);
        if (!Number.isFinite(td) || td < 0) {
          throw new Error("Trailing distance inválida.");
        }
        pos.trailingDist = td;
        if (td > 0) {
          pos.bestPrice =
            pos.side === "LONG"
              ? Math.max(pos.bestPrice ?? pos.entryPrice, mark)
              : Math.min(pos.bestPrice ?? pos.entryPrice, mark);
        }
      }

      pos.stopLoss = nextSl;
      pos.takeProfit = nextTp;
      if (!pos.t1Hit) {
        pos.t1Price = nextTp > 0 ? pos.entryPrice + 0.5 * (nextTp - pos.entryPrice) : 0;
      }
      this.storage.upsertOpenPosition(pos);
      return pos;
    });
  }

  /**
   * Evaluates OPEN pending LIMIT and STOP_ENTRY orders against latest live tickers.
   */
  evaluatePendingOrders(now = Date.now()): Array<{
    order: PendingOrder;
    outcome: "FILLED" | "EXPIRED" | "CANCELLED";
    position?: Position;
    reason?: string;
  }> {
    const openOrders = this.storage.getPendingOrders(false);
    if (openOrders.length === 0) return [];
    const results: Array<{
      order: PendingOrder;
      outcome: "FILLED" | "EXPIRED" | "CANCELLED";
      position?: Position;
      reason?: string;
    }> = [];

    for (const order of openOrders) {
      if (order.expiresAt && order.expiresAt > 0 && now >= order.expiresAt) {
        order.status = "EXPIRED";
        order.cancelReason = "Expired before fill";
        this.storage.upsertPendingOrder(order);
        results.push({ order, outcome: "EXPIRED", reason: order.cancelReason });
        continue;
      }

      const ticker = this.latestTickers.get(order.symbol);
      if (!ticker) continue;

      const fillCheckPrice =
        order.side === "LONG"
          ? ticker.ask1 || ticker.lastPrice
          : ticker.bid1 || ticker.lastPrice;
      if (!Number.isFinite(fillCheckPrice) || fillCheckPrice <= 0) continue;

      let triggered = false;
      if (order.orderType === "LIMIT") {
        triggered =
          order.side === "LONG"
            ? fillCheckPrice <= order.triggerPrice
            : fillCheckPrice >= order.triggerPrice;
      } else {
        triggered =
          order.side === "LONG"
            ? fillCheckPrice >= order.triggerPrice
            : fillCheckPrice <= order.triggerPrice;
      }
      if (!triggered) continue;

      const res = this.openCustomOrder(
        {
          symbol: order.symbol,
          side: order.side,
          entryPrice: order.orderType === "LIMIT" ? order.triggerPrice : fillCheckPrice,
          stopLoss: order.stopLoss,
          takeProfit: order.takeProfit,
          strategy: order.orderType === "LIMIT" ? "pending_limit" : "pending_stop",
          reason: order.note || `${order.orderType} @ ${order.triggerPrice}`,
          riskPct: order.riskPct,
          leverage: order.leverage,
          isMakerLimit: order.orderType === "LIMIT",
        },
        ticker
      );

      if (res.opened && res.position) {
        order.status = "FILLED";
        order.filledAt = now;
        order.filledPrice = res.position.entryPrice;
        this.storage.upsertPendingOrder(order);
        results.push({ order, outcome: "FILLED", position: res.position, reason: res.reason });
      } else {
        order.status = "CANCELLED";
        order.cancelReason = res.reason;
        this.storage.upsertPendingOrder(order);
        results.push({ order, outcome: "CANCELLED", reason: res.reason });
      }
    }

    return results;
  }

  /**
   * Heartbeat risk check:
   * 1. Applies 8h funding payments using live MEXC funding rates
   * 2. Evaluates SL/TP hits against live bid/ask prices
   * 3. Enforces hard -20% Max Drawdown Kill-Switch
   */
  evaluateOpenPositionsAndRisk(): {
    closedTrades: ClosedTrade[];
    partialEvents: PartialExitEvent[];
    killSwitchJustTriggered: boolean;
  } {
    const closedTrades: ClosedTrade[] = [];
    const partialEvents: PartialExitEvent[] = [];
    const now = Date.now();

    // 1. Apply UTC 8-hour funding settlements (00:00, 08:00, 16:00 UTC) atomically
    this.storage.runTransaction(() => {
      const state = this.storage.getState();
      let stateChanged = false;
      for (const pos of this.storage.getOpenPositions()) {
        const ticker = this.latestTickers.get(pos.symbol);
        if (!ticker) continue;

        const { count, latestBoundary } = countMissedFundingBoundaries(pos.lastFundingTime, now);
        if (count > 0) {
          const rate = Number.isFinite(ticker.fundingRate)
            ? ticker.fundingRate
            : this.config.risk.defaultFundingRate8h;
          const mark = ticker.fairPrice || ticker.lastPrice;
          const unitPayment =
            pos.side === "LONG" ? pos.quantity * mark * rate : -pos.quantity * mark * rate;
          const payment = unitPayment * count;
          pos.fundingPaidUsdt += payment;
          pos.lastFundingTime = latestBoundary;
          state.cash -= payment;
          stateChanged = true;
          this.storage.upsertOpenPosition(pos);
        }
      }
      if (stateChanged) this.storage.saveState(state);
    });

    // 2. Check SL/TP hits, MFE/MAE tracking, and Time-Stop
    const timeStopHours = this.config.risk.timeStopHours ?? 0;
    for (const pos of this.storage.getOpenPositions()) {
      const ticker = this.latestTickers.get(pos.symbol);
      if (!ticker) continue;

      const origQty = Math.max(1e-12, pos.originalQuantity || pos.quantity);
      const unitRisk = pos.initialRiskUsdt > 0 ? pos.initialRiskUsdt / origQty : 0;

      if (pos.side === "LONG") {
        const exitMark = ticker.bid1 || ticker.lastPrice;
        const nextMfePrice = Math.max(pos.mfePrice || pos.entryPrice, exitMark);
        const nextMaePrice = Math.min(pos.maePrice || pos.entryPrice, exitMark);
        const nextMfeR = unitRisk > 0 ? Math.max(pos.mfeR ?? 0, (nextMfePrice - pos.entryPrice) / unitRisk) : 0;
        const nextMaeR = unitRisk > 0 ? Math.max(pos.maeR ?? 0, (pos.entryPrice - nextMaePrice) / unitRisk) : 0;
        const exChanged = nextMfePrice !== pos.mfePrice || nextMaePrice !== pos.maePrice;
        pos.mfePrice = nextMfePrice;
        pos.maePrice = nextMaePrice;
        pos.mfeR = nextMfeR;
        pos.maeR = nextMaeR;

        const ageHours = (now - pos.entryTime) / 3_600_000;
        const currentR = unitRisk > 0 ? (exitMark - pos.entryPrice) / unitRisk : 0;

        if (exitMark <= pos.stopLoss) {
          closedTrades.push(this.closePosition(pos, exitMark, "STOP_LOSS"));
        } else if (pos.takeProfit > 0 && exitMark >= pos.takeProfit) {
          closedTrades.push(this.closePosition(pos, exitMark, "TAKE_PROFIT"));
        } else if (
          timeStopHours > 0 &&
          ageHours >= timeStopHours &&
          !pos.t1Hit &&
          Math.abs(currentR) < 0.35
        ) {
          closedTrades.push(this.closePosition(pos, exitMark, "TIME_STOP"));
        } else if (!pos.t1Hit && (pos.t1Price ?? 0) > 0 && exitMark >= (pos.t1Price ?? 0)) {
          const ev = this.closePositionPartial(pos, exitMark);
          if (ev) partialEvents.push(ev);
        } else if (pos.trailingDist && pos.trailingDist > 0) {
          const best = Math.max(pos.bestPrice ?? pos.entryPrice, exitMark);
          const favorable = best - pos.entryPrice;
          const gateOpen =
            pos.t1Hit === true || favorable >= 0.8 * Math.abs(pos.entryPrice - pos.stopLoss);
          const candidateSl = best - pos.trailingDist;
          if (best > (pos.bestPrice ?? pos.entryPrice) || (gateOpen && candidateSl > pos.stopLoss) || exChanged) {
            pos.bestPrice = best;
            if (gateOpen && candidateSl > pos.stopLoss) pos.stopLoss = candidateSl;
            this.storage.upsertOpenPosition(pos);
          }
        } else if (exChanged) {
          this.storage.upsertOpenPosition(pos);
        }
      } else {
        const exitMark = ticker.ask1 || ticker.lastPrice;
        const nextMfePrice = Math.min(pos.mfePrice || pos.entryPrice, exitMark);
        const nextMaePrice = Math.max(pos.maePrice || pos.entryPrice, exitMark);
        const nextMfeR = unitRisk > 0 ? Math.max(pos.mfeR ?? 0, (pos.entryPrice - nextMfePrice) / unitRisk) : 0;
        const nextMaeR = unitRisk > 0 ? Math.max(pos.maeR ?? 0, (nextMaePrice - pos.entryPrice) / unitRisk) : 0;
        const exChanged = nextMfePrice !== pos.mfePrice || nextMaePrice !== pos.maePrice;
        pos.mfePrice = nextMfePrice;
        pos.maePrice = nextMaePrice;
        pos.mfeR = nextMfeR;
        pos.maeR = nextMaeR;

        const ageHours = (now - pos.entryTime) / 3_600_000;
        const currentR = unitRisk > 0 ? (pos.entryPrice - exitMark) / unitRisk : 0;

        if (exitMark >= pos.stopLoss) {
          closedTrades.push(this.closePosition(pos, exitMark, "STOP_LOSS"));
        } else if (pos.takeProfit > 0 && exitMark <= pos.takeProfit) {
          closedTrades.push(this.closePosition(pos, exitMark, "TAKE_PROFIT"));
        } else if (
          timeStopHours > 0 &&
          ageHours >= timeStopHours &&
          !pos.t1Hit &&
          Math.abs(currentR) < 0.35
        ) {
          closedTrades.push(this.closePosition(pos, exitMark, "TIME_STOP"));
        } else if (!pos.t1Hit && (pos.t1Price ?? 0) > 0 && exitMark <= (pos.t1Price ?? 0)) {
          const ev = this.closePositionPartial(pos, exitMark);
          if (ev) partialEvents.push(ev);
        } else if (pos.trailingDist && pos.trailingDist > 0) {
          const best = Math.min(pos.bestPrice ?? pos.entryPrice, exitMark);
          const favorable = pos.entryPrice - best;
          const gateOpen =
            pos.t1Hit === true || favorable >= 0.8 * Math.abs(pos.stopLoss - pos.entryPrice);
          const candidateSl = best + pos.trailingDist;
          if (best < (pos.bestPrice ?? pos.entryPrice) || (gateOpen && candidateSl < pos.stopLoss) || exChanged) {
            pos.bestPrice = best;
            if (gateOpen && candidateSl < pos.stopLoss) pos.stopLoss = candidateSl;
            this.storage.upsertOpenPosition(pos);
          }
        } else if (exChanged) {
          this.storage.upsertOpenPosition(pos);
        }
      }
    }

    // 3. Evaluate portfolio equity & -20% kill-switch
    const freshState = this.storage.getState();
    const equity = this.getEquity();
    if (equity > freshState.peakEquity) {
      freshState.peakEquity = equity;
      this.storage.saveState(freshState);
    }

    const dd = evaluateDrawdown(equity, freshState.peakEquity, this.config.risk);
    let killSwitchJustTriggered = false;

    if (!freshState.killSwitch && dd.killSwitchTriggered) {
      killSwitchJustTriggered = true;
      for (const pos of this.storage.getOpenPositions()) {
        const ticker = this.latestTickers.get(pos.symbol);
        const mark = ticker?.lastPrice || pos.entryPrice;
        closedTrades.push(this.closePosition(pos, mark, "KILL_SWITCH"));
      }
      const updated = this.storage.getState();
      updated.killSwitch = true;
      updated.paused = true;
      this.storage.saveState(updated);
    }

    return { closedTrades, partialEvents, killSwitchJustTriggered };
  }

  emergencyKillAll(): ClosedTrade[] {
    const closed: ClosedTrade[] = [];
    for (const pos of this.storage.getOpenPositions()) {
      const ticker = this.latestTickers.get(pos.symbol);
      const mark = ticker?.lastPrice || pos.entryPrice;
      closed.push(this.closePosition(pos, mark, "MANUAL_CLOSE"));
    }
    const state = this.storage.getState();
    state.paused = true;
    state.killSwitch = true;
    this.storage.saveState(state);
    return closed;
  }

  setPaused(paused: boolean, resetKillSwitch = false): void {
    const state = this.storage.getState();
    state.paused = paused;
    if (resetKillSwitch) {
      state.killSwitch = false;
      state.peakEquity = this.getEquity();
    }
    this.storage.saveState(state);
  }

  getStats(): PaperStats {
    const state = this.storage.getState();
    const openPositions = this.storage.getOpenPositions();
    const closed = this.storage.getClosedTrades();
    const equity = this.getEquity();
    const dd = evaluateDrawdown(equity, state.peakEquity, this.config.risk);

    const wins = closed.filter((t) => t.netPnlUsdt > 0);
    const grossWin = wins.reduce((s, t) => s + t.netPnlUsdt, 0);
    const grossLoss = Math.abs(
      closed.filter((t) => t.netPnlUsdt <= 0).reduce((s, t) => s + t.netPnlUsdt, 0)
    );
    const profitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 99 : 0;
    const winRatePct = closed.length > 0 ? (wins.length / closed.length) * 100 : 0;
    const safeInitial = Math.max(1, this.config.risk.initialCapital);
    const netProfitUsdt = equity - this.config.risk.initialCapital;
    const netReturnPct = (netProfitUsdt / safeInitial) * 100;
    const totalFeesUsdt = closed.reduce((s, t) => s + t.feesUsdt, 0);
    const totalFundingUsdt = closed.reduce((s, t) => s + t.fundingUsdt, 0);
    const daysRunning = Math.max(0, (Date.now() - state.startedAt) / 86_400_000);

    return {
      equity,
      cash: state.cash,
      peakEquity: state.peakEquity,
      drawdownPct: dd.drawdownPct,
      throttled: dd.throttled,
      paused: state.paused,
      killSwitch: state.killSwitch,
      openPositions,
      closedCount: closed.length,
      winRatePct,
      profitFactor,
      netProfitUsdt,
      netReturnPct,
      totalFeesUsdt,
      totalFundingUsdt,
      daysRunning,
    };
  }
}
