import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_NOTIFICATION_PREFS } from "../config.ts";
import type {
  ClosedTrade,
  NotificationPrefs,
  PendingOrder,
  PendingOrderStatus,
  PendingOrderType,
  Position,
  PriceAlert,
  Side,
} from "../types.ts";

export interface BotStateRow {
  cash: number;
  peakEquity: number;
  paused: boolean;
  killSwitch: boolean;
  lastCandleTsJson: Record<string, number>;
  lastDailyReportDate: string;
  startedAt: number;
}

export class PaperStorage {
  private readonly db: DatabaseSync;
  readonly dbPath: string;
  private txDepth = 0;

  constructor(dbPath: string, initialCapital: number) {
    this.dbPath = path.resolve(process.cwd(), dbPath);
    const dir = path.dirname(this.dbPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    this.db = new DatabaseSync(this.dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.initSchema(initialCapital);
  }

  /**
   * Executes a synchronous DB operation inside an atomic IMMEDIATE transaction.
   * Supports safe nesting without starting nested BEGIN blocks.
   */
  runTransaction<T>(fn: () => T): T {
    if (this.txDepth > 0) {
      this.txDepth += 1;
      try {
        return fn();
      } finally {
        this.txDepth -= 1;
      }
    }
    this.txDepth = 1;
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn();
      this.db.exec("COMMIT;");
      return result;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {
        // Ignore rollback failure
      }
      throw err;
    } finally {
      this.txDepth = 0;
    }
  }

  private initSchema(initialCapital: number): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS bot_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        cash REAL NOT NULL,
        peak_equity REAL NOT NULL,
        paused INTEGER NOT NULL DEFAULT 0,
        kill_switch INTEGER NOT NULL DEFAULT 0,
        last_candle_ts_json TEXT NOT NULL DEFAULT '{}',
        last_daily_report_date TEXT NOT NULL DEFAULT '',
        started_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS open_positions (
        id TEXT PRIMARY KEY,
        symbol TEXT NOT NULL UNIQUE,
        side TEXT NOT NULL,
        strategy TEXT NOT NULL,
        entry_time INTEGER NOT NULL,
        entry_price REAL NOT NULL,
        quantity REAL NOT NULL,
        notional REAL NOT NULL,
        margin_used REAL NOT NULL,
        leverage REAL NOT NULL,
        stop_loss REAL NOT NULL,
        take_profit REAL NOT NULL,
        trailing_dist REAL NOT NULL DEFAULT 0,
        best_price REAL NOT NULL DEFAULT 0,
        initial_risk_usdt REAL NOT NULL,
        entry_fee_usdt REAL NOT NULL,
        funding_paid_usdt REAL NOT NULL DEFAULT 0,
        last_funding_time INTEGER NOT NULL,
        reason TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS closed_trades (
        id TEXT PRIMARY KEY,
        symbol TEXT NOT NULL,
        side TEXT NOT NULL,
        strategy TEXT NOT NULL,
        entry_time INTEGER NOT NULL,
        exit_time INTEGER NOT NULL,
        entry_price REAL NOT NULL,
        exit_price REAL NOT NULL,
        quantity REAL NOT NULL,
        notional REAL NOT NULL,
        margin_used REAL NOT NULL,
        leverage REAL NOT NULL,
        stop_loss REAL NOT NULL,
        take_profit REAL NOT NULL,
        exit_reason TEXT NOT NULL,
        gross_pnl_usdt REAL NOT NULL,
        fees_usdt REAL NOT NULL,
        funding_usdt REAL NOT NULL,
        net_pnl_usdt REAL NOT NULL,
        r_multiple REAL NOT NULL,
        return_on_equity_pct REAL NOT NULL
      );

      CREATE TABLE IF NOT EXISTS equity_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp INTEGER NOT NULL,
        equity REAL NOT NULL,
        cash REAL NOT NULL,
        drawdown_pct REAL NOT NULL,
        open_positions_count INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS kv_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pending_orders (
        id TEXT PRIMARY KEY,
        symbol TEXT NOT NULL,
        side TEXT NOT NULL,
        order_type TEXT NOT NULL,
        trigger_price REAL NOT NULL,
        stop_loss REAL NOT NULL,
        take_profit REAL NOT NULL,
        risk_pct REAL,
        leverage REAL,
        note TEXT DEFAULT '',
        created_at INTEGER NOT NULL,
        expires_at INTEGER DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'OPEN',
        filled_at INTEGER DEFAULT 0,
        filled_price REAL DEFAULT 0,
        cancel_reason TEXT DEFAULT ''
      );

      CREATE INDEX IF NOT EXISTS idx_closed_trades_exit ON closed_trades(exit_time);
      CREATE INDEX IF NOT EXISTS idx_equity_snapshots_ts ON equity_snapshots(timestamp);
      CREATE INDEX IF NOT EXISTS idx_pending_orders_status ON pending_orders(status);
    `);

    for (const col of [
      "t1_price REAL DEFAULT 0",
      "t1_hit INTEGER DEFAULT 0",
      "original_quantity REAL DEFAULT 0",
      "partial_realized_pnl_usdt REAL DEFAULT 0",
      "effective_taker_fee_rate REAL DEFAULT 0",
      "mfe_price REAL DEFAULT 0",
      "mae_price REAL DEFAULT 0",
      "mfe_r REAL DEFAULT 0",
      "mae_r REAL DEFAULT 0",
    ]) {
      try {
        this.db.exec(`ALTER TABLE open_positions ADD COLUMN ${col}`);
      } catch {
        // column already exists
      }
    }

    for (const col of [
      "mfe_r REAL DEFAULT 0",
      "mae_r REAL DEFAULT 0",
    ]) {
      try {
        this.db.exec(`ALTER TABLE closed_trades ADD COLUMN ${col}`);
      } catch {
        // column already exists
      }
    }

    const existing = this.db.prepare("SELECT id FROM bot_state WHERE id = 1").get();
    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO bot_state (id, cash, peak_equity, paused, kill_switch, last_candle_ts_json, last_daily_report_date, started_at)
           VALUES (1, ?, ?, 0, 0, '{}', '', ?)`
        )
        .run(initialCapital, initialCapital, Date.now());
    }
  }

  getMeta(key: string): string {
    const row = this.db.prepare("SELECT value FROM kv_meta WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row ? String(row.value) : "";
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare(
        "INSERT INTO kv_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
      )
      .run(key, value);
  }

  getPriceAlerts(): PriceAlert[] {
    const raw = this.getMeta("price_alerts");
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (item): item is PriceAlert =>
          Boolean(item) &&
          typeof item === "object" &&
          typeof (item as PriceAlert).id === "string" &&
          typeof (item as PriceAlert).symbol === "string" &&
          ((item as PriceAlert).direction === "above" ||
            (item as PriceAlert).direction === "below") &&
          Number.isFinite((item as PriceAlert).targetPrice)
      );
    } catch {
      return [];
    }
  }

  savePriceAlerts(alerts: PriceAlert[]): void {
    this.setMeta("price_alerts", JSON.stringify(alerts.slice(0, 50)));
  }

  getTradeNotes(): Record<string, string> {
    const raw = this.getMeta("trade_notes");
    if (!raw) return {};
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === "string" && v.trim()) out[k] = v;
      }
      return out;
    } catch {
      return {};
    }
  }

  setTradeNote(tradeId: string, note: string): Record<string, string> {
    const cleanId = tradeId.trim();
    if (!cleanId) return this.getTradeNotes();
    const notes = this.getTradeNotes();
    const cleanNote = note.trim().slice(0, 280);
    if (!cleanNote) {
      delete notes[cleanId];
    } else {
      notes[cleanId] = cleanNote;
    }
    this.setMeta("trade_notes", JSON.stringify(notes));
    return notes;
  }

  getTradeTags(): Record<string, string[]> {
    const raw = this.getMeta("trade_tags");
    if (!raw) return {};
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      const out: Record<string, string[]> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (Array.isArray(v)) {
          const clean = v
            .map((item) => String(item).trim().slice(0, 24))
            .filter(Boolean)
            .slice(0, 6);
          if (clean.length) out[k] = clean;
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  setTradeTags(tradeId: string, tags: string[]): Record<string, string[]> {
    const cleanId = tradeId.trim();
    if (!cleanId) return this.getTradeTags();
    const map = this.getTradeTags();
    const cleanTags = Array.from(
      new Set(tags.map((t) => String(t).trim().slice(0, 24)).filter(Boolean))
    ).slice(0, 6);
    if (cleanTags.length === 0) {
      delete map[cleanId];
    } else {
      map[cleanId] = cleanTags;
    }
    this.setMeta("trade_tags", JSON.stringify(map));
    return map;
  }

  getNotifyPrefs(): NotificationPrefs {
    const raw = this.getMeta("tg_notify_prefs");
    if (!raw) return { ...DEFAULT_NOTIFICATION_PREFS };
    try {
      const p = JSON.parse(raw) as Partial<NotificationPrefs>;
      const numHour = (v: unknown, def: number): number => {
        const n = Math.floor(Number(v));
        return Number.isFinite(n) && n >= 0 && n <= 23 ? n : def;
      };
      return {
        entries: typeof p.entries === "boolean" ? p.entries : DEFAULT_NOTIFICATION_PREFS.entries,
        exits: typeof p.exits === "boolean" ? p.exits : DEFAULT_NOTIFICATION_PREFS.exits,
        partials: typeof p.partials === "boolean" ? p.partials : DEFAULT_NOTIFICATION_PREFS.partials,
        priceAlerts:
          typeof p.priceAlerts === "boolean" ? p.priceAlerts : DEFAULT_NOTIFICATION_PREFS.priceAlerts,
        macroAlerts:
          typeof p.macroAlerts === "boolean" ? p.macroAlerts : DEFAULT_NOTIFICATION_PREFS.macroAlerts,
        fundingAlerts:
          typeof p.fundingAlerts === "boolean"
            ? p.fundingAlerts
            : DEFAULT_NOTIFICATION_PREFS.fundingAlerts,
        regimeAlerts:
          typeof p.regimeAlerts === "boolean" ? p.regimeAlerts : DEFAULT_NOTIFICATION_PREFS.regimeAlerts,
        watchdogAlerts:
          typeof p.watchdogAlerts === "boolean"
            ? p.watchdogAlerts
            : DEFAULT_NOTIFICATION_PREFS.watchdogAlerts,
        quietHoursEnabled:
          typeof p.quietHoursEnabled === "boolean"
            ? p.quietHoursEnabled
            : DEFAULT_NOTIFICATION_PREFS.quietHoursEnabled,
        quietStartUtc: numHour(p.quietStartUtc, DEFAULT_NOTIFICATION_PREFS.quietStartUtc),
        quietEndUtc: numHour(p.quietEndUtc, DEFAULT_NOTIFICATION_PREFS.quietEndUtc),
      };
    } catch {
      return { ...DEFAULT_NOTIFICATION_PREFS };
    }
  }

  setNotifyPrefs(patch: Partial<NotificationPrefs>): NotificationPrefs {
    const cur = this.getNotifyPrefs();
    const numHour = (v: unknown, def: number): number => {
      const n = Math.floor(Number(v));
      return Number.isFinite(n) && n >= 0 && n <= 23 ? n : def;
    };
    const next: NotificationPrefs = {
      entries: typeof patch.entries === "boolean" ? patch.entries : cur.entries,
      exits: typeof patch.exits === "boolean" ? patch.exits : cur.exits,
      partials: typeof patch.partials === "boolean" ? patch.partials : cur.partials,
      priceAlerts: typeof patch.priceAlerts === "boolean" ? patch.priceAlerts : cur.priceAlerts,
      macroAlerts: typeof patch.macroAlerts === "boolean" ? patch.macroAlerts : cur.macroAlerts,
      fundingAlerts:
        typeof patch.fundingAlerts === "boolean" ? patch.fundingAlerts : cur.fundingAlerts,
      regimeAlerts: typeof patch.regimeAlerts === "boolean" ? patch.regimeAlerts : cur.regimeAlerts,
      watchdogAlerts:
        typeof patch.watchdogAlerts === "boolean" ? patch.watchdogAlerts : cur.watchdogAlerts,
      quietHoursEnabled:
        typeof patch.quietHoursEnabled === "boolean"
          ? patch.quietHoursEnabled
          : cur.quietHoursEnabled,
      quietStartUtc:
        patch.quietStartUtc !== undefined
          ? numHour(patch.quietStartUtc, cur.quietStartUtc)
          : cur.quietStartUtc,
      quietEndUtc:
        patch.quietEndUtc !== undefined
          ? numHour(patch.quietEndUtc, cur.quietEndUtc)
          : cur.quietEndUtc,
    };
    this.setMeta("tg_notify_prefs", JSON.stringify(next));
    return next;
  }

  getShadowArenaRaw(): string | null {
    const raw = this.getMeta("shadow_arena_v1");
    return raw ? raw : null;
  }

  setShadowArenaRaw(json: string): void {
    this.setMeta("shadow_arena_v1", json);
  }

  getPendingOrders(includeHistory = false): PendingOrder[] {
    const sql = includeHistory
      ? "SELECT * FROM pending_orders ORDER BY created_at DESC LIMIT 100"
      : "SELECT * FROM pending_orders WHERE status = 'OPEN' ORDER BY created_at DESC";
    const rows = this.db.prepare(sql).all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      symbol: String(r.symbol),
      side: String(r.side) as Side,
      orderType: String(r.order_type) as PendingOrderType,
      triggerPrice: Number(r.trigger_price),
      stopLoss: Number(r.stop_loss),
      takeProfit: Number(r.take_profit),
      riskPct: r.risk_pct !== null && r.risk_pct !== undefined ? Number(r.risk_pct) : undefined,
      leverage: r.leverage !== null && r.leverage !== undefined ? Number(r.leverage) : undefined,
      note: r.note ? String(r.note) : undefined,
      createdAt: Number(r.created_at),
      expiresAt: Number(r.expires_at ?? 0) || undefined,
      status: String(r.status) as PendingOrderStatus,
      filledAt: Number(r.filled_at ?? 0) || undefined,
      filledPrice: Number(r.filled_price ?? 0) || undefined,
      cancelReason: r.cancel_reason ? String(r.cancel_reason) : undefined,
    }));
  }

  upsertPendingOrder(order: PendingOrder): void {
    this.db
      .prepare(
        `INSERT INTO pending_orders (
          id, symbol, side, order_type, trigger_price, stop_loss, take_profit,
          risk_pct, leverage, note, created_at, expires_at, status,
          filled_at, filled_price, cancel_reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          trigger_price = excluded.trigger_price,
          stop_loss = excluded.stop_loss,
          take_profit = excluded.take_profit,
          risk_pct = excluded.risk_pct,
          leverage = excluded.leverage,
          note = excluded.note,
          expires_at = excluded.expires_at,
          status = excluded.status,
          filled_at = excluded.filled_at,
          filled_price = excluded.filled_price,
          cancel_reason = excluded.cancel_reason`
      )
      .run(
        order.id,
        order.symbol,
        order.side,
        order.orderType,
        order.triggerPrice,
        order.stopLoss,
        order.takeProfit,
        order.riskPct ?? null,
        order.leverage ?? null,
        order.note ?? "",
        order.createdAt,
        order.expiresAt ?? 0,
        order.status,
        order.filledAt ?? 0,
        order.filledPrice ?? 0,
        order.cancelReason ?? ""
      );
  }

  deletePendingOrder(id: string): boolean {
    const res = this.db.prepare("DELETE FROM pending_orders WHERE id = ?").run(id.trim());
    return Number(res.changes ?? 0) > 0;
  }

  getEquitySnapshots(limit = 500): Array<{ timestamp: number; equity: number; cash: number; drawdownPct: number }> {
    const rows = this.db
      .prepare(
        "SELECT timestamp, equity, cash, drawdown_pct FROM equity_snapshots ORDER BY timestamp DESC LIMIT ?"
      )
      .all(limit) as Array<Record<string, unknown>>;
    return rows
      .map((r) => ({
        timestamp: Number(r.timestamp),
        equity: Number(r.equity),
        cash: Number(r.cash),
        drawdownPct: Number(r.drawdown_pct),
      }))
      .reverse();
  }

  exportAccountBackup(meta: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      schemaVersion: 1,
      exportedAt: Date.now(),
      meta,
      botState: this.getState(),
      openPositions: this.getOpenPositions(),
      closedTrades: this.getClosedTrades(),
      pendingOrders: this.getPendingOrders(true),
      priceAlerts: this.getPriceAlerts(),
      tradeNotes: this.getTradeNotes(),
      tradeTags: this.getTradeTags(),
      notifyPrefs: this.getNotifyPrefs(),
      equitySnapshots: this.getEquitySnapshots(500),
    };
  }

  getState(): BotStateRow {
    const row = this.db
      .prepare("SELECT * FROM bot_state WHERE id = 1")
      .get() as Record<string, unknown> | undefined;
    if (!row) {
      throw new Error("bot_state row missing from database");
    }
    let lastMap: Record<string, number> = {};
    try {
      const parsed = JSON.parse(String(row.last_candle_ts_json || "{}"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        lastMap = parsed as Record<string, number>;
      }
    } catch {
      lastMap = {};
    }
    return {
      cash: Number(row.cash),
      peakEquity: Number(row.peak_equity),
      paused: Number(row.paused) === 1,
      killSwitch: Number(row.kill_switch) === 1,
      lastCandleTsJson: lastMap,
      lastDailyReportDate: String(row.last_daily_report_date || ""),
      startedAt: Number(row.started_at),
    };
  }

  saveState(state: BotStateRow): void {
    this.db
      .prepare(
        `UPDATE bot_state
         SET cash = ?, peak_equity = ?, paused = ?, kill_switch = ?,
             last_candle_ts_json = ?, last_daily_report_date = ?
         WHERE id = 1`
      )
      .run(
        state.cash,
        state.peakEquity,
        state.paused ? 1 : 0,
        state.killSwitch ? 1 : 0,
        JSON.stringify(state.lastCandleTsJson),
        state.lastDailyReportDate
      );
  }

  getOpenPositions(): Position[] {
    const rows = this.db
      .prepare("SELECT * FROM open_positions ORDER BY entry_time ASC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      symbol: String(r.symbol),
      side: String(r.side) as Side,
      strategy: String(r.strategy),
      entryTime: Number(r.entry_time),
      entryPrice: Number(r.entry_price),
      quantity: Number(r.quantity),
      notional: Number(r.notional),
      marginUsed: Number(r.margin_used),
      leverage: Number(r.leverage),
      stopLoss: Number(r.stop_loss),
      takeProfit: Number(r.take_profit),
      trailingDist: Number(r.trailing_dist ?? 0),
      bestPrice: Number(r.best_price ?? r.entry_price),
      initialRiskUsdt: Number(r.initial_risk_usdt),
      entryFeeUsdt: Number(r.entry_fee_usdt),
      fundingPaidUsdt: Number(r.funding_paid_usdt),
      lastFundingTime: Number(r.last_funding_time),
      reason: String(r.reason),
      t1Price: Number(r.t1_price ?? 0),
      t1Hit: Number(r.t1_hit ?? 0) === 1,
      originalQuantity: Number(r.original_quantity ?? 0) || Number(r.quantity),
      partialRealizedPnlUsdt: Number(r.partial_realized_pnl_usdt ?? 0),
      effectiveTakerFeeRate: Number(r.effective_taker_fee_rate ?? 0),
      mfePrice: Number(r.mfe_price ?? 0) || Number(r.entry_price),
      maePrice: Number(r.mae_price ?? 0) || Number(r.entry_price),
      mfeR: Number(r.mfe_r ?? 0),
      maeR: Number(r.mae_r ?? 0),
    }));
  }

  upsertOpenPosition(pos: Position): void {
    this.db
      .prepare(
        `INSERT INTO open_positions (
          id, symbol, side, strategy, entry_time, entry_price, quantity, notional,
          margin_used, leverage, stop_loss, take_profit, trailing_dist, best_price, initial_risk_usdt,
          entry_fee_usdt, funding_paid_usdt, last_funding_time, reason,
          t1_price, t1_hit, original_quantity, partial_realized_pnl_usdt, effective_taker_fee_rate,
          mfe_price, mae_price, mfe_r, mae_r
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(symbol) DO UPDATE SET
          quantity = excluded.quantity,
          notional = excluded.notional,
          margin_used = excluded.margin_used,
          entry_fee_usdt = excluded.entry_fee_usdt,
          initial_risk_usdt = excluded.initial_risk_usdt,
          t1_price = excluded.t1_price,
          t1_hit = excluded.t1_hit,
          original_quantity = excluded.original_quantity,
          partial_realized_pnl_usdt = excluded.partial_realized_pnl_usdt,
          effective_taker_fee_rate = excluded.effective_taker_fee_rate,
          mfe_price = excluded.mfe_price,
          mae_price = excluded.mae_price,
          mfe_r = excluded.mfe_r,
          mae_r = excluded.mae_r,
          funding_paid_usdt = excluded.funding_paid_usdt,
          last_funding_time = excluded.last_funding_time,
          stop_loss = excluded.stop_loss,
          take_profit = excluded.take_profit,
          trailing_dist = excluded.trailing_dist,
          best_price = excluded.best_price`
      )
      .run(
        pos.id,
        pos.symbol,
        pos.side,
        pos.strategy,
        pos.entryTime,
        pos.entryPrice,
        pos.quantity,
        pos.notional,
        pos.marginUsed,
        pos.leverage,
        pos.stopLoss,
        pos.takeProfit,
        pos.trailingDist ?? 0,
        pos.bestPrice ?? pos.entryPrice,
        pos.initialRiskUsdt,
        pos.entryFeeUsdt,
        pos.fundingPaidUsdt,
        pos.lastFundingTime,
        pos.reason,
        pos.t1Price ?? 0,
        pos.t1Hit ? 1 : 0,
        pos.originalQuantity ?? pos.quantity,
        pos.partialRealizedPnlUsdt ?? 0,
        pos.effectiveTakerFeeRate ?? 0,
        pos.mfePrice ?? pos.entryPrice,
        pos.maePrice ?? pos.entryPrice,
        pos.mfeR ?? 0,
        pos.maeR ?? 0
      );
  }

  deleteOpenPosition(symbol: string): void {
    this.db.prepare("DELETE FROM open_positions WHERE symbol = ?").run(symbol);
  }

  recordClosedTrade(trade: ClosedTrade): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO closed_trades (
          id, symbol, side, strategy, entry_time, exit_time, entry_price, exit_price,
          quantity, notional, margin_used, leverage, stop_loss, take_profit,
          exit_reason, gross_pnl_usdt, fees_usdt, funding_usdt, net_pnl_usdt,
          r_multiple, return_on_equity_pct, mfe_r, mae_r
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        trade.id,
        trade.symbol,
        trade.side,
        trade.strategy,
        trade.entryTime,
        trade.exitTime,
        trade.entryPrice,
        trade.exitPrice,
        trade.quantity,
        trade.notional,
        trade.marginUsed,
        trade.leverage,
        trade.stopLoss,
        trade.takeProfit,
        trade.exitReason,
        trade.grossPnlUsdt,
        trade.feesUsdt,
        trade.fundingUsdt,
        trade.netPnlUsdt,
        trade.rMultiple,
        trade.returnOnEquityPct,
        trade.mfeR ?? 0,
        trade.maeR ?? 0
      );
  }

  getClosedTrades(limit?: number): ClosedTrade[] {
    const sql = limit
      ? "SELECT * FROM closed_trades ORDER BY exit_time DESC LIMIT ?"
      : "SELECT * FROM closed_trades ORDER BY exit_time ASC";
    const rows = (
      limit ? this.db.prepare(sql).all(limit) : this.db.prepare(sql).all()
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      symbol: String(r.symbol),
      side: String(r.side) as Side,
      strategy: String(r.strategy),
      entryTime: Number(r.entry_time),
      exitTime: Number(r.exit_time),
      entryPrice: Number(r.entry_price),
      exitPrice: Number(r.exit_price),
      quantity: Number(r.quantity),
      notional: Number(r.notional),
      marginUsed: Number(r.margin_used),
      leverage: Number(r.leverage),
      stopLoss: Number(r.stop_loss),
      takeProfit: Number(r.take_profit),
      exitReason: String(r.exit_reason) as ClosedTrade["exitReason"],
      grossPnlUsdt: Number(r.gross_pnl_usdt),
      feesUsdt: Number(r.fees_usdt),
      fundingUsdt: Number(r.funding_usdt),
      netPnlUsdt: Number(r.net_pnl_usdt),
      rMultiple: Number(r.r_multiple),
      returnOnEquityPct: Number(r.return_on_equity_pct),
      mfeR: Number(r.mfe_r ?? 0),
      maeR: Number(r.mae_r ?? 0),
    }));
  }

  recordEquitySnapshot(
    equity: number,
    cash: number,
    drawdownPct: number,
    openPositionsCount: number
  ): void {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO equity_snapshots (timestamp, equity, cash, drawdown_pct, open_positions_count)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(now, equity, cash, drawdownPct, openPositionsCount);
    // Keep up to 180 days of equity snapshots so DB size stays bounded
    const cutoff = now - 180 * 86_400_000;
    this.db.prepare("DELETE FROM equity_snapshots WHERE timestamp < ?").run(cutoff);
  }

  formatTradesCsv(): string {
    const trades = this.getClosedTrades();
    const csvCell = (val: string): string => {
      const s = String(val);
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };

    const header = [
      "id",
      "symbol",
      "side",
      "strategy",
      "entry_time_utc",
      "exit_time_utc",
      "entry_price",
      "exit_price",
      "quantity",
      "notional_usdt",
      "margin_used_usdt",
      "leverage",
      "exit_reason",
      "gross_pnl_usdt",
      "fees_usdt",
      "funding_usdt",
      "net_pnl_usdt",
      "r_multiple",
    ].join(",");

    const lines = trades.map((t) =>
      [
        csvCell(t.id),
        csvCell(t.symbol),
        csvCell(t.side),
        csvCell(t.strategy),
        new Date(t.entryTime).toISOString(),
        new Date(t.exitTime).toISOString(),
        t.entryPrice.toFixed(4),
        t.exitPrice.toFixed(4),
        t.quantity.toFixed(6),
        t.notional.toFixed(2),
        t.marginUsed.toFixed(2),
        t.leverage.toFixed(2),
        csvCell(t.exitReason),
        t.grossPnlUsdt.toFixed(4),
        t.feesUsdt.toFixed(4),
        t.fundingUsdt.toFixed(4),
        t.netPnlUsdt.toFixed(4),
        t.rMultiple.toFixed(3),
      ].join(",")
    );

    return [header, ...lines].join("\n");
  }

  exportTradesCsv(outputPath: string): string {
    const resolved = path.resolve(process.cwd(), outputPath);
    const dir = path.dirname(resolved);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(resolved, this.formatTradesCsv(), "utf8");
    return resolved;
  }

  close(): void {
    this.db.close();
  }
}
