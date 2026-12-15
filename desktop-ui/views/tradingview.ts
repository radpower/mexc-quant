import { computeRiskCalculatorPreview } from "../../src/engine/analytics.ts";
import {
  mountOrUpdateBotLwChart,
  destroyBotLwChart,
  type BotLwCandle,
  type BotLwDragCommit,
  type BotLwTradeMark,
} from "../botLwChart.ts";
import { esc, fmtMoney, fmtPrice, ICONS, shortSym } from "../format.ts";
import { getLang, t } from "../i18n.ts";
import { state } from "../state.ts";
import type { CloudSnapshot, DeskReport, MarketCardSnapshot, OpenPositionWithMark } from "../types.ts";

export { destroyBotLwChart };

export interface TvSymbolSpec {
  botSymbol: string;
  tvSymbol: string;
  label: string;
}

export const TV_SYMBOLS: TvSymbolSpec[] = [
  { botSymbol: "BTC_USDT", tvSymbol: "MEXC:BTCUSDT", label: "BTC" },
  { botSymbol: "ETH_USDT", tvSymbol: "MEXC:ETHUSDT", label: "ETH" },
  { botSymbol: "SOL_USDT", tvSymbol: "MEXC:SOLUSDT", label: "SOL" },
  { botSymbol: "XAU_USDT", tvSymbol: "OANDA:XAUUSD", label: "XAU" },
  { botSymbol: "NAS100_USDT", tvSymbol: "PEPPERSTONE:NAS100", label: "NAS100" },
  { botSymbol: "SPX500_USDT", tvSymbol: "OANDA:SPX500USD", label: "SPX500" },
];

export const TV_INTERVALS: Array<{ value: string; label: string }> = [
  { value: "1", label: "1m" },
  { value: "5", label: "5m" },
  { value: "15", label: "15m" },
  { value: "60", label: "1H" },
  { value: "240", label: "4H" },
  { value: "D", label: "1D" },
];

export const TV_TO_MEXC_TF: Record<string, string> = {
  "1": "Min1",
  "5": "Min5",
  "15": "Min15",
  "60": "Min60",
  "240": "Hour4",
  D: "Day1",
};

interface BotCandle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

const BC_W = 920;
const BC_H = 440;
const BC_PAD_L = 8;
const BC_PAD_R = 76;
const BC_PRICE_B = 332;
const BC_VOL_T = 348;
const BC_VOL_B = 422;

let lastBotCandles: BotCandle[] = [];
let lastBotLo = 0;
let lastBotHi = 0;

function bcNum(x: unknown): number {
  const n = Number(x);
  return Number.isFinite(n) ? n : 0;
}

function bcNormTs(t: number): number {
  return t > 0 && t < 1e12 ? t * 1000 : t;
}

function parseBotCandles(raw: unknown): BotCandle[] {
  const obj = raw as { candles?: unknown } | unknown[] | null;
  const arr = Array.isArray(obj) ? obj : Array.isArray(obj?.candles) ? (obj?.candles as unknown[]) : [];
  const out: BotCandle[] = [];
  for (const it of arr) {
    if (Array.isArray(it)) {
      out.push({
        t: bcNormTs(bcNum(it[0])),
        o: bcNum(it[1]),
        h: bcNum(it[2]),
        l: bcNum(it[3]),
        c: bcNum(it[4]),
        v: bcNum(it[5]),
      });
    } else if (it && typeof it === "object") {
      const r = it as Record<string, unknown>;
      out.push({
        t: bcNormTs(bcNum(r.ts ?? r.t ?? r.time ?? r.timestamp)),
        o: bcNum(r.open ?? r.o),
        h: bcNum(r.high ?? r.h),
        l: bcNum(r.low ?? r.l),
        c: bcNum(r.close ?? r.c),
        v: bcNum(r.volume ?? r.v),
      });
    }
  }
  return out.filter((c) => c.t > 0 && c.h > 0).sort((a, b) => a.t - b.t);
}

function fmtBcTime(ms: number): string {
  const d = new Date(ms);
  return `${d.toISOString().slice(5, 10)} ${d.toISOString().slice(11, 16)}`;
}

function formatReadoutHtml(c: BotCandle): string {
  const up = c.c >= c.o;
  const chg = c.o > 0 ? ((c.c - c.o) / c.o) * 100 : 0;
  return `${fmtBcTime(c.t)} · O <b>${fmtPrice(c.o)}</b> H <b>${fmtPrice(c.h)}</b> L <b>${fmtPrice(c.l)}</b> C <b class="${up ? "text-ok" : "text-bad"}">${fmtPrice(c.c)}</b> <span class="${up ? "text-ok" : "text-bad"}">${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%</span> · Vol ${Math.round(c.v).toLocaleString("en-US")}`;
}

export function handleBotChartPointerMove(e: PointerEvent): void {
  if (state.activeTab !== "terminal" || state.termSubTab !== "chart" || state.tvChartMode !== "bot") return;
  const svg = document.getElementById("botChartSvg") as SVGSVGElement | null;
  const cross = document.getElementById("bcCross");
  const vLine = document.getElementById("bcV");
  const hLine = document.getElementById("bcH");
  const pBox = document.getElementById("bcPriceBox");
  const pTxt = document.getElementById("bcPriceTxt");
  const readout = document.getElementById("botChartReadout");
  const n = lastBotCandles.length;
  if (!svg || !cross || !vLine || !hLine || !pBox || !pTxt || n < 2) return;

  const r = svg.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return;
  const px = ((e.clientX - r.left) / r.width) * BC_W;
  const py = ((e.clientY - r.top) / r.height) * BC_H;
  const plotW = BC_W - BC_PAD_R - BC_PAD_L;
  const slot = plotW / n;

  if (
    e.clientX < r.left ||
    e.clientX > r.right ||
    e.clientY < r.top ||
    e.clientY > r.bottom ||
    px < BC_PAD_L ||
    px > BC_W - BC_PAD_R
  ) {
    cross.style.opacity = "0";
    if (readout && lastBotCandles[n - 1]) readout.innerHTML = formatReadoutHtml(lastBotCandles[n - 1]!);
    return;
  }

  const idx = Math.max(0, Math.min(n - 1, Math.floor((px - BC_PAD_L) / slot)));
  const x = BC_PAD_L + slot * (idx + 0.5);
  const yy = Math.min(BC_PRICE_B, Math.max(10, py));
  cross.style.opacity = "1";
  vLine.setAttribute("x1", x.toFixed(1));
  vLine.setAttribute("x2", x.toFixed(1));
  hLine.setAttribute("y1", yy.toFixed(1));
  hLine.setAttribute("y2", yy.toFixed(1));
  pBox.setAttribute("y", (yy - 9).toFixed(1));
  pTxt.setAttribute("y", (yy + 3.5).toFixed(1));
  pTxt.textContent = fmtPrice(lastBotHi - ((yy - 10) / (BC_PRICE_B - 10)) * (lastBotHi - lastBotLo));
  if (readout && lastBotCandles[idx]) readout.innerHTML = formatReadoutHtml(lastBotCandles[idx]!);
}

function fmtInputPrice(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return "0";
  if (v >= 100) return v.toFixed(2);
  if (v >= 1) return v.toFixed(4);
  return v.toFixed(6);
}

function buildBotChartInnerHtml(snap: CloudSnapshot): string {
  const sym = state.tvSymbol;
  const tf = TV_TO_MEXC_TF[state.tvInterval] || "Min60";
  const headerBar = `
    <div class="bot-chart-bar">
      <div style="display:flex;align-items:center;gap:8px;min-width:0;">
        <span id="botChartTfBadge" class="badge badge-ok mono">${esc(shortSym(sym))} · ${esc(tf)}</span>
        <span id="botChartReadout" class="mono candle-readout" style="margin-top:0;">${esc(t("candle.loading"))}</span>
      </div>
      <span id="botChartTfNote" class="mono text-faint" style="font-size:10.5px;">EMA20 · ${esc(t("term.botChartTfNote", { tf }))}</span>
    </div>`;

  if (state.botChartLoading && !state.botChartData) {
    destroyBotLwChart();
    return `${headerBar}<div class="candle-loading" style="flex:1;min-height:300px;"><span class="spinner"></span> ${esc(t("candle.loading"))}</div>`;
  }
  if (state.botChartError && !state.botChartData) {
    destroyBotLwChart();
    return `${headerBar}<div class="candle-loading text-bad" style="flex:1;min-height:300px;">${esc(state.botChartError)}</div>`;
  }

  const raw = state.botChartData;
  const candles = parseBotCandles(raw);
  if (candles.length < 2) {
    destroyBotLwChart();
    return `${headerBar}<div class="candle-loading text-muted" style="flex:1;min-height:300px;">${esc(t("candle.empty", { sym: shortSym(sym) }))}</div>`;
  }

  return `${headerBar}<div id="botLwChartHost" class="bot-lw-host"></div>`;
}

let dragHandler: ((ev: BotLwDragCommit) => void) | null = null;
export function setBotChartDragHandler(fn: (ev: BotLwDragCommit) => void): void {
  dragHandler = fn;
}

function renderBotChartSeries(snap: CloudSnapshot): void {
  const host = document.getElementById("botLwChartHost");
  if (!host) return;
  const sym = state.tvSymbol;
  const tf = TV_TO_MEXC_TF[state.tvInterval] || "Min60";
  const raw = state.botChartData;
  const candles: BotLwCandle[] = parseBotCandles(raw);
  if (candles.length < 2) return;

  const resp = (raw && typeof raw === "object" ? raw : {}) as {
    recentTrades?: Array<Record<string, unknown>>;
  };
  const snapPos = snap.openPositionsWithMark.find((p) => p.symbol === sym) ?? null;
  const deskRep = state.deskReports.find((r) => r.symbol === sym) ?? null;

  const rawTrades = (
    resp.recentTrades && resp.recentTrades.length
      ? resp.recentTrades
      : (snap.closedTrades.filter((tr) => tr.symbol === sym) as unknown as Array<Record<string, unknown>>)
  ).slice(0, 20);
  const recentTrades: BotLwTradeMark[] = [];
  for (const tr of rawTrades) {
    const side = String(tr.side ?? "");
    const pnl = bcNum(tr.pnl ?? tr.netPnlUsdt);
    const et = bcNormTs(bcNum(tr.entryTime));
    const ep = bcNum(tr.entryPrice);
    const xt = bcNormTs(bcNum(tr.exitTime));
    const xp = bcNum(tr.exitPrice);
    const rMult = tr.rMultiple !== undefined ? bcNum(tr.rMultiple) : undefined;
    if (et > 0 && ep > 0) recentTrades.push({ t: et, price: ep, kind: "entry", side });
    if (xt > 0 && xp > 0) {
      recentTrades.push({ t: xt, price: xp, kind: "exit", side, win: pnl >= 0, rMultiple: rMult });
    }
  }

  mountOrUpdateBotLwChart(host, {
    symbol: sym,
    timeframe: tf,
    theme: state.theme,
    candles,
    openPosition: snapPos,
    pendingOrders: snap.pendingOrders ?? [],
    recentTrades,
    deskReport: deskRep,
    onDragSlTpCommit: dragHandler,
  });
}

export function patchBotChartBox(snap: CloudSnapshot): void {
  const box = document.getElementById("botChartContainer");
  if (!box) return;
  const tf = TV_TO_MEXC_TF[state.tvInterval] || "Min60";
  const tfBadge = document.getElementById("botChartTfBadge");
  if (tfBadge) tfBadge.textContent = `${shortSym(state.tvSymbol)} · ${tf}`;
  const tfNote = document.getElementById("botChartTfNote");
  if (tfNote) tfNote.textContent = `EMA20 · ${t("term.botChartTfNote", { tf })}`;
  const raw = state.botChartData;
  const candles = parseBotCandles(raw);
  const existingHost = document.getElementById("botLwChartHost");
  if (existingHost && candles.length >= 2) {
    renderBotChartSeries(snap);
    return;
  }
  box.innerHTML = buildBotChartInnerHtml(snap);
  if (candles.length >= 2) {
    renderBotChartSeries(snap);
  }
}

function buildTvHudHtml(snap: CloudSnapshot, sym: string): string {
  const pos = snap.openPositionsWithMark.find((p) => p.symbol === sym);
  if (!pos) return "";
  const tpTxt = pos.takeProfit > 0 ? fmtPrice(pos.takeProfit) : "Trailing";
  const t1Txt = pos.t1Price && pos.t1Price > 0 ? ` · T1 ${fmtPrice(pos.t1Price)}${pos.t1Hit ? " ✓" : ""}` : "";
  return `
    <div id="tvPositionHud" class="tv-pos-hud">
      <div class="tv-pos-hud-left mono">
        <span class="badge ${pos.side === "LONG" ? "badge-ok" : "badge-bad"}">${pos.side} ${pos.leverage}x</span>
        <span>E <b>${fmtPrice(pos.entryPrice)}</b></span>
        <span class="text-bad">SL <b>${fmtPrice(pos.stopLoss)}</b></span>
        <span class="text-ok">TP <b>${tpTxt}</b>${esc(t1Txt)}</span>
        <span class="money-val ${pos.unrealizedPnl >= 0 ? "text-ok" : "text-bad"}" style="font-weight:700;">
          ${fmtMoney(pos.unrealizedPnl, true)} USDT
        </span>
      </div>
      <button type="button" class="btn btn-primary btn-sm" data-chart-mode="bot" title="${esc(t("term.tvHudNote"))}">
        ${esc(t("term.viewLines"))}
      </button>
    </div>
  `;
}

export function resolveTvSymbol(botSymbol: string): TvSymbolSpec {
  return TV_SYMBOLS.find((s) => s.botSymbol === botSymbol) ?? TV_SYMBOLS[0]!;
}

export function buildTradingViewUrl(botSymbol: string, interval: string): string {
  const spec = resolveTvSymbol(botSymbol);
  const safeInterval = TV_INTERVALS.some((i) => i.value === interval) ? interval : "60";
  const isLight = state.theme === "frost";
  const theme = isLight ? "light" : "dark";
  const toolbarBg = isLight ? "f4f5f7" : "0a0c10";
  const params = new URLSearchParams({
    symbol: spec.tvSymbol,
    interval: safeInterval,
    hidesidetoolbar: "0",
    symboledit: "1",
    saveimage: "0",
    toolbarbg: toolbarBg,
    theme,
    style: "1",
    timezone: "Etc/UTC",
    withdateranges: "1",
    locale: getLang() === "pt" ? "pt" : "en",
  });
  return `https://s.tradingview.com/widgetembed/?${params.toString()}`;
}

export function replaceTradingViewIframe(botSymbol: string, interval: string): void {
  const oldFrame = document.getElementById("tvFrame") as HTMLIFrameElement | null;
  if (!oldFrame) return;
  const spec = resolveTvSymbol(botSymbol);
  const nextFrame = document.createElement("iframe");
  nextFrame.id = "tvFrame";
  nextFrame.className = "tv-frame";
  nextFrame.src = buildTradingViewUrl(botSymbol, interval);
  nextFrame.title = `TradingView ${spec.label}`;
  nextFrame.setAttribute("allowtransparency", "true");
  nextFrame.frameBorder = "0";
  nextFrame.scrolling = "no";
  nextFrame.allowFullscreen = true;
  oldFrame.replaceWith(nextFrame);
}

function verdictMeta(v: DeskReport["verdict"]): { cls: string; label: string } {
  if (v === "GO") return { cls: "badge badge-ok", label: "GO" };
  if (v === "GO_SMALLER") return { cls: "badge badge-warn", label: "GO SMALLER" };
  return { cls: "badge badge-bad", label: "NO-GO" };
}

function effectiveTakerFee(snap: CloudSnapshot, symbol: string): number {
  const mode = snap.config.risk.feeMode ?? "mexc_auto";
  if (mode === "mexc_auto") {
    return snap.contractFees?.[symbol] ?? snap.config.risk.takerFeeRate;
  }
  if (mode === "conservative") return 0.0006;
  return snap.config.risk.takerFeeRate;
}

function buildRegimeBadge(snap: CloudSnapshot, symbol: string): string {
  const reg = snap.regimes?.[symbol];
  if (!reg) return `<span class="badge mono">—</span>`;
  const r = String(reg.regime || "").toUpperCase();
  const cls =
    r === "TRENDING" ? "badge badge-ok" : r === "HIGH_VOL" ? "badge badge-bad" : "badge badge-warn";
  const label =
    r === "TRENDING"
      ? t("dash.regime.trending")
      : r === "HIGH_VOL"
      ? t("dash.regime.highVol")
      : t("dash.regime.ranging");
  const arrow = reg.trendDir === "UP" ? "↑" : reg.trendDir === "DOWN" ? "↓" : "→";
  return `<span class="${cls} mono">${arrow} ${esc(label)} · ADX ${Math.round(reg.adx)}</span>`;
}

function buildDockTelemetryHtml(snap: CloudSnapshot, sym: string, mkt?: MarketCardSnapshot): string {
  const price = mkt?.lastPrice ?? 0;
  const spread = mkt?.spreadPct ?? 0;
  const fund = mkt?.fundingRate ?? 0;
  const feePct = effectiveTakerFee(snap, sym) * 100;
  const sessBadge =
    !mkt || mkt.assetClass === "crypto"
      ? `<span class="badge badge-ok">24/7</span>`
      : mkt.sessionOpen
      ? `<span class="badge badge-ok">${esc(t("dash.sessionOpen"))}</span>`
      : `<span class="badge badge-warn">${esc(t("dash.sessionWeekend"))}</span>`;

  return `
    <div class="terminal-dock-card">
      <div class="terminal-dock-head">
        <div>
          <span class="label-sm">${esc(t("term.marketTelemetry"))}</span>
          <div style="display:flex;align-items:center;gap:8px;margin-top:2px;">
            <span class="brand" style="font-size:17px;font-weight:700;">${esc(shortSym(sym))}</span>
            ${sessBadge}
          </div>
        </div>
        <div class="mono" style="font-size:18px;font-weight:700;">${price > 0 ? fmtPrice(price) : "—"}</div>
      </div>
      <div class="terminal-kv-grid mono">
        <div><span>Spread</span><b>${spread.toFixed(3)}%</b></div>
        <div><span>${esc(t("term.realFee"))}</span><b class="text-ok">${feePct.toFixed(2)}%</b></div>
        <div><span>Funding 8h</span><b>${(fund * 100).toFixed(4)}%</b></div>
        <div><span>Regime</span>${buildRegimeBadge(snap, sym)}</div>
      </div>
    </div>
  `;
}

function ensureCalcDefaults(snap: CloudSnapshot, sym: string, curPrice: number): void {
  if (state.calcSymbol !== sym && curPrice > 0) {
    state.calcSymbol = sym;
    state.calcEntry = fmtInputPrice(curPrice);
    const slDist = curPrice * 0.012;
    const isLong = state.calcSide === "LONG";
    state.calcSl = fmtInputPrice(isLong ? curPrice - slDist : curPrice + slDist);
    state.calcTp = fmtInputPrice(isLong ? curPrice + slDist * 2 : curPrice - slDist * 2);
  }
  if (!state.calcRiskPct) state.calcRiskPct = String(snap.config.risk.riskPerTradePct || 1);
  if (!state.calcLeverage) state.calcLeverage = String(snap.config.risk.maxLeverage || 3);
}

export function buildCalcPreviewHtml(snap: CloudSnapshot): string {
  const sym = state.tvSymbol;
  const mkt = snap.markets.find((m) => m.symbol === sym);
  const curPrice = mkt?.lastPrice ?? 0;
  const entry =
    state.calcOrderType === "MARKET"
      ? curPrice
      : Number(state.calcEntry) || curPrice;
  const sl = Number(state.calcSl);
  const tp = Number(state.calcTp) || 0;
  const riskPct = Number(state.calcRiskPct) || snap.config.risk.riskPerTradePct;
  const lev = Number(state.calcLeverage) || snap.config.risk.maxLeverage;
  const feeRate =
    state.calcOrderType === "LIMIT" && snap.config.risk.orderExecutionMode === "maker_post_only"
      ? 0
      : effectiveTakerFee(snap, sym);

  const prev = computeRiskCalculatorPreview({
    equity: snap.stats.equity,
    side: state.calcSide,
    entryPrice: entry,
    stopLoss: sl,
    takeProfit: tp,
    riskPct,
    maxLeverage: lev,
    feeRate,
    slippageRate: snap.config.risk.slippageRate,
  });

  if (!prev.valid) {
    return `<div class="text-warn mono" style="font-size:11px;padding:6px 0;">${esc(prev.error || "—")}</div>`;
  }

  return `
    <div class="terminal-kv-grid mono" style="margin-top:6px;">
      <div><span>${esc(t("calc.notional"))}</span><b>${fmtMoney(prev.notionalUsdt)}</b></div>
      <div><span>${esc(t("calc.margin"))}</span><b>${fmtMoney(prev.marginUsdt)}</b></div>
      <div><span>${esc(t("calc.effLev"))}</span><b>${prev.effectiveLeverage}x</b></div>
      <div><span>${esc(t("calc.rr"))}</span><b class="${prev.rrRatio >= 1.5 ? "text-ok" : "text-warn"}">${prev.rrRatio > 0 ? `${prev.rrRatio.toFixed(2)}x` : "—"}</b></div>
      <div><span>${esc(t("calc.estRisk"))}</span><b class="text-bad">-${fmtMoney(prev.riskUsdt)}</b></div>
      <div><span>${esc(t("calc.estReward"))}</span><b class="text-ok">${prev.rewardUsdt > 0 ? `+${fmtMoney(prev.rewardUsdt)}` : "—"}</b></div>
      <div><span>${esc(t("term.liqPrice"))}</span><b class="text-bad">${fmtPrice(prev.liquidationPrice)}</b></div>
      <div><span>${esc(t("calc.estFees"))}</span><b>${prev.estRoundTripFeeUsdt.toFixed(2)} USDT</b></div>
    </div>
  `;
}

function buildDockPositionHtml(snap: CloudSnapshot, sym: string, pos?: OpenPositionWithMark): string {
  const mkt = snap.markets.find((m) => m.symbol === sym);
  const curPrice = mkt?.lastPrice ?? 0;
  ensureCalcDefaults(snap, sym, curPrice);

  const posBody = pos
    ? `
      <div class="terminal-pos-box">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <span class="badge ${pos.side === "LONG" ? "badge-ok" : "badge-bad"}">${pos.side} ${pos.leverage}x</span>
          <span class="mono money-val ${pos.unrealizedPnl >= 0 ? "text-ok" : "text-bad"}" style="font-weight:700;font-size:13.5px;">
            ${fmtMoney(pos.unrealizedPnl, true)} USDT
          </span>
        </div>
        <div class="terminal-kv-grid mono" style="margin-top:8px;">
          <div><span>${esc(t("notif.invested"))}</span><b class="money-val">${fmtMoney(pos.marginUsed)} USDT</b></div>
          <div><span>Entry</span><b>${fmtPrice(pos.entryPrice)}</b></div>
          <div><span>SL</span><b class="text-bad">${fmtPrice(pos.stopLoss)}</b></div>
          <div><span>T1</span><b class="${pos.t1Hit ? "text-ok" : ""}">${pos.t1Price ? fmtPrice(pos.t1Price) : "—"} ${pos.t1Hit ? "✓" : ""}</b></div>
          <div><span>TP</span><b class="text-ok">${pos.takeProfit > 0 ? fmtPrice(pos.takeProfit) : "Trailing"}</b></div>
          <div><span>Notional</span><b class="money-val">${fmtMoney(pos.notional)}</b></div>
          <div><span>${esc(t("term.liqPrice"))}</span><b class="text-bad">${pos.liquidationPrice && pos.liquidationPrice > 0 ? fmtPrice(pos.liquidationPrice) : "—"}</b></div>
          <div><span>${esc(t("term.mfeMae"))}</span><b><span class="text-ok">+${(pos.mfeR ?? 0).toFixed(2)}R</span> / <span class="text-bad">-${Math.abs(pos.maeR ?? 0).toFixed(2)}R</span></b></div>
        </div>
        <div class="term-sltp-edit">
          <div class="label-sm" style="margin-bottom:5px;">${esc(t("term.editSlTp"))}</div>
          <div class="term-sltp-inputs">
            <div>
              <label for="termEditSl">${esc(t("term.slLabel"))}</label>
              <input id="termEditSl" type="number" step="any" min="0" class="input input-sm mono" value="${esc(fmtInputPrice(pos.stopLoss))}" />
            </div>
            <div>
              <label for="termEditTp">${esc(t("term.tpLabel"))}</label>
              <input id="termEditTp" type="number" step="any" min="0" class="input input-sm mono" value="${esc(fmtInputPrice(pos.takeProfit))}" />
            </div>
          </div>
          <div style="margin-top:6px;">
            <label for="termEditTrail" style="font-size:10.5px;color:var(--color-muted);display:block;margin-bottom:2px;">${esc(t("pos.trailLabel"))}</label>
            <input id="termEditTrail" type="number" step="any" min="0" class="input input-sm mono" value="${esc(String(pos.trailingDist ?? 0))}" />
          </div>
          <div class="terminal-trade-row" style="margin-top:6px;">
            <button class="btn btn-primary btn-sm" data-action="saveTerminalSlTp">${esc(t("term.saveSlTp"))}</button>
            <button class="btn btn-sm" data-action="moveTerminalSlBe">${esc(t("term.slToBe"))}</button>
          </div>
        </div>
        <div class="terminal-trade-row" style="margin-top:7px;">
          <button class="btn btn-sm" data-partial-close="${esc(sym)}:0.25">${esc(t("pos.close25"))}</button>
          <button class="btn btn-sm" data-partial-close="${esc(sym)}:0.5">${esc(t("pos.close50"))}</button>
        </div>
        <button class="btn btn-danger btn-sm" style="width:100%;margin-top:6px;" data-close-symbol="${esc(sym)}">
          ${esc(t("pos.closeBtn"))} · ${esc(shortSym(sym))}
        </button>
      </div>`
    : `
      <div class="calc-ticket">
        <div class="calc-tabs">
          <button type="button" class="filter-chip ${state.calcOrderType === "MARKET" ? "active" : ""}" data-calc-type="MARKET">${esc(t("calc.market"))}</button>
          <button type="button" class="filter-chip ${state.calcOrderType === "LIMIT" ? "active" : ""}" data-calc-type="LIMIT">${esc(t("calc.limit"))}</button>
          <button type="button" class="filter-chip ${state.calcOrderType === "STOP_ENTRY" ? "active" : ""}" data-calc-type="STOP_ENTRY">${esc(t("calc.stopEntry"))}</button>
        </div>
        <div class="terminal-trade-row" style="margin-top:6px;">
          <button type="button" class="btn btn-sm ${state.calcSide === "LONG" ? "btn-ok" : ""}" data-calc-side="LONG">LONG</button>
          <button type="button" class="btn btn-sm ${state.calcSide === "SHORT" ? "btn-danger" : ""}" data-calc-side="SHORT">SHORT</button>
        </div>
        <div class="term-sltp-inputs" style="margin-top:6px;">
          <div>
            <label for="calcEntry">${esc(t("calc.entry"))}</label>
            <input id="calcEntry" type="number" step="any" min="0" class="input input-sm mono" value="${esc(state.calcOrderType === "MARKET" ? fmtInputPrice(curPrice) : state.calcEntry)}" ${state.calcOrderType === "MARKET" ? "disabled" : ""} />
          </div>
          <div>
            <label for="calcRiskPct">${esc(t("calc.riskPct"))}</label>
            <input id="calcRiskPct" type="number" step="0.1" min="0.1" max="5" class="input input-sm mono" value="${esc(state.calcRiskPct)}" />
          </div>
          <div>
            <label for="calcSl">${esc(t("calc.sl"))}</label>
            <input id="calcSl" type="number" step="any" min="0" class="input input-sm mono" value="${esc(state.calcSl)}" />
          </div>
          <div>
            <label for="calcTp">${esc(t("calc.tp"))}</label>
            <input id="calcTp" type="number" step="any" min="0" class="input input-sm mono" value="${esc(state.calcTp)}" />
          </div>
          <div>
            <label for="calcLev">${esc(t("calc.lev"))}</label>
            <input id="calcLev" type="number" step="1" min="1" max="${snap.config.risk.maxLeverage}" class="input input-sm mono" value="${esc(state.calcLeverage)}" />
          </div>
          ${
            state.calcOrderType !== "MARKET"
              ? `<div>
                  <label for="calcExpiry">${esc(t("calc.expiry"))}</label>
                  <select id="calcExpiry" class="select select-sm">
                    <option value="0" ${state.calcExpiryHours === "0" ? "selected" : ""}>${esc(t("calc.expiryGtc"))}</option>
                    <option value="4" ${state.calcExpiryHours === "4" ? "selected" : ""}>4h</option>
                    <option value="24" ${state.calcExpiryHours === "24" ? "selected" : ""}>24h</option>
                    <option value="72" ${state.calcExpiryHours === "72" ? "selected" : ""}>72h</option>
                  </select>
                </div>`
              : `<div></div>`
          }
        </div>
        <div id="calcPreviewGrid">${buildCalcPreviewHtml(snap)}</div>
        <button type="button" class="btn btn-sm ${state.calcSide === "LONG" ? "btn-ok" : "btn-danger"}" style="width:100%;margin-top:8px;" data-action="submitCalcOrder">
          ${
            state.calcOrderType === "MARKET"
              ? esc(t("calc.submitMarket", { side: state.calcSide }))
              : esc(t("calc.submitPending", { type: state.calcOrderType === "LIMIT" ? "LIMIT" : "STOP", side: state.calcSide }))
          }
        </button>
      </div>`;

  const pendingList = (snap.pendingOrders ?? []).filter((o) => o.status === "OPEN");
  const pendingHtml =
    pendingList.length === 0
      ? ""
      : `
      <div style="margin-top:10px;padding-top:8px;border-top:1px solid var(--color-line);">
        <div class="label-sm" style="margin-bottom:5px;">${esc(t("pend.title", { n: pendingList.length }))}</div>
        ${pendingList
          .map(
            (o) => `
          <div class="pending-order-row mono">
            <div>
              <span class="badge ${o.side === "LONG" ? "badge-ok" : "badge-bad"}">${o.orderType === "LIMIT" ? "LMT" : "STP"} ${o.side}</span>
              <b>${esc(shortSym(o.symbol))}</b> @ ${fmtPrice(o.triggerPrice)}
            </div>
            <button type="button" class="btn btn-sm btn-danger" data-cancel-pending="${esc(o.id)}" title="${esc(t("common.cancel"))}">✕</button>
          </div>`
          )
          .join("")}
      </div>`;

  return `
    <div class="terminal-dock-card">
      <div class="terminal-dock-head" style="margin-bottom:6px;">
        <span class="label-sm">${pos ? esc(t("term.quickTrade")) : esc(t("calc.title"))}</span>
        <span class="badge mono">${esc(shortSym(sym))}</span>
      </div>
      ${posBody}
      ${pendingHtml}
    </div>
  `;
}

function buildDockDeskHtml(sym: string): string {
  const report = state.deskReports.find((r) => r.symbol === sym);
  const refreshBtn = `
    <button class="btn btn-sm" data-action="refreshDesk" ${state.deskLoading ? "disabled" : ""}>
      ${state.deskLoading ? `<span class="spinner"></span>` : esc(t("common.refresh"))}
    </button>`;

  let content = `<div class="text-muted" style="font-size:11.5px;padding:6px 0;">${esc(t("dash.deskEmpty"))}</div>`;
  if (state.deskLoading && !report) {
    content = `<div class="candle-loading" style="min-height:70px;"><span class="spinner"></span> ${esc(t("dash.deskRefreshing"))}</div>`;
  } else if (state.deskError && !report) {
    content = `<div class="text-bad mono" style="font-size:11px;">${esc(state.deskError)}</div>`;
  } else if (report) {
    const vm = verdictMeta(report.verdict);
    const bulls = report.bullPoints.slice(0, 2).map((p) => `<li>${esc(p)}</li>`).join("");
    const bears = report.bearPoints.slice(0, 2).map((p) => `<li>${esc(p)}</li>`).join("");
    content = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin:4px 0 8px;">
        <span class="${vm.cls}">${vm.label}</span>
        <span class="mono text-muted" style="font-size:11px;">${esc(t("dash.deskConf", { pct: Math.round(report.confidence) }))} · R:R ${report.rrRatio.toFixed(1)}x</span>
      </div>
      <div class="desk-levels mono" style="font-size:11px;padding:6px 8px;">
        <span><b>E</b> ${fmtPrice(report.entry)}</span>
        <span class="text-bad"><b>SL</b> ${fmtPrice(report.stopLoss)}</span>
        <span class="text-ok"><b>T1</b> ${fmtPrice(report.target1)}</span>
        <span class="text-ok"><b>T2</b> ${fmtPrice(report.target2)}</span>
      </div>
      <div class="terminal-desk-bullets">
        <div><span class="text-ok" style="font-weight:600;">▲ Bull:</span> <ul>${bulls || "<li>—</li>"}</ul></div>
        <div><span class="text-bad" style="font-weight:600;">▼ Bear:</span> <ul>${bears || "<li>—</li>"}</ul></div>
      </div>
      <div class="text-muted" style="font-size:11px;line-height:1.4;border-top:1px solid var(--color-line);padding-top:6px;">
        ${esc(report.judgeNote)}
      </div>
    `;
  }

  return `
    <div class="terminal-dock-card">
      <div class="terminal-dock-head">
        <span class="label-sm">${esc(t("term.deskSignal"))}</span>
        ${refreshBtn}
      </div>
      ${content}
    </div>
  `;
}

function buildDockAlertHtml(sym: string, curPrice: number): string {
  const placeholder = curPrice > 0 ? fmtPrice(curPrice).replace(/,/g, "") : "0.00";
  return `
    <div class="terminal-dock-card">
      <div class="terminal-dock-head" style="margin-bottom:6px;">
        <span class="label-sm">${esc(t("term.quickAlert"))}</span>
        <span class="mono text-muted" style="font-size:10.5px;">${esc(shortSym(sym))}</span>
      </div>
      <div class="terminal-alert-row">
        <select id="termAlertDir" class="select select-sm">
          <option value="above">≥</option>
          <option value="below">≤</option>
        </select>
        <input id="termAlertPrice" type="number" step="any" min="0" class="input input-sm mono" placeholder="${esc(placeholder)}" />
        <button class="btn btn-primary btn-sm" data-action="addTerminalAlert">+</button>
      </div>
    </div>
  `;
}

function buildTerminalDockHtml(snap: CloudSnapshot, sym: string): string {
  const mkt = snap.markets.find((m) => m.symbol === sym);
  const pos = snap.openPositionsWithMark.find((p) => p.symbol === sym);
  return [
    buildDockTelemetryHtml(snap, sym, mkt),
    buildDockPositionHtml(snap, sym, pos),
    buildDockDeskHtml(sym),
    buildDockAlertHtml(sym, mkt?.lastPrice ?? 0),
  ].join("");
}

function buildPosStripHtml(snap: CloudSnapshot): string {
  const list = snap.openPositionsWithMark;
  if (list.length === 0) {
    return `<span class="text-faint" style="font-size:11.5px;">${esc(t("term.noOpenPositions"))}</span>`;
  }
  const label = `<span class="label-sm" style="margin-right:4px;">${esc(t("term.openPositionsStrip"))} (${list.length}):</span>`;
  const pills = list
    .map((p) => {
      const active = p.symbol === state.tvSymbol ? "active" : "";
      return `
        <div class="term-pos-pill ${active}">
          <button class="term-pos-jump" data-tv-symbol="${esc(p.symbol)}">
            <span class="brand" style="font-weight:700;">${esc(shortSym(p.symbol))}</span>
            <span class="badge ${p.side === "LONG" ? "badge-ok" : "badge-bad"}">${p.side} ${p.leverage}x</span>
            <span class="mono money-val ${p.unrealizedPnl >= 0 ? "text-ok" : "text-bad"}">${fmtMoney(p.unrealizedPnl, true)}</span>
          </button>
          <button class="term-pos-close" data-close-symbol="${esc(p.symbol)}" title="${esc(t("pos.closeBtn"))}">✕</button>
        </div>`;
    })
    .join("");
  return `${label}${pills}`;
}

export function buildDeskFullViewHtml(): string {
  const updatedStr = state.deskUpdatedAt
    ? new Date(state.deskUpdatedAt).toISOString().slice(11, 16) + " UTC"
    : "";

  let bodyHtml = `<div class="text-muted" style="font-size:12.5px;padding:14px 0;">${esc(t("dash.deskEmpty"))}</div>`;
  if (state.deskLoading && state.deskReports.length === 0) {
    bodyHtml = `<div class="candle-loading" style="min-height:140px;"><span class="spinner"></span> ${esc(t("dash.deskRefreshing"))}</div>`;
  } else if (state.deskError && state.deskReports.length === 0) {
    bodyHtml = `<div class="text-bad mono" style="font-size:12px;padding:12px 0;">${esc(state.deskError)}</div>`;
  } else if (state.deskReports.length > 0) {
    bodyHtml = `
      <div class="desk-grid">
        ${state.deskReports
          .map((r) => {
            const vm = verdictMeta(r.verdict);
            const arrow = r.trendDir === "UP" ? "↑" : r.trendDir === "DOWN" ? "↓" : "→";
            const bulls = r.bullPoints.slice(0, 3).map((p) => `<li>${esc(p)}</li>`).join("");
            const bears = r.bearPoints.slice(0, 3).map((p) => `<li>${esc(p)}</li>`).join("");
            return `
              <div class="desk-item">
                <div class="desk-item-head">
                  <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                    <span class="brand" style="font-weight:700;font-size:14px;">${esc(shortSym(r.symbol))}</span>
                    <span class="badge mono">${arrow} ${esc(r.regime)} · ADX ${Math.round(r.adx)}</span>
                  </div>
                  <div style="display:flex;align-items:center;gap:6px;">
                    <span class="mono text-muted" style="font-size:11px;">${esc(t("dash.deskConf", { pct: Math.round(r.confidence) }))}</span>
                    <span class="${vm.cls}">${vm.label}</span>
                    <button class="btn btn-sm" data-open-terminal="${esc(r.symbol)}">${esc(t("term.openChart"))}</button>
                  </div>
                </div>
                <div class="desk-levels mono">
                  <span><b>${esc(t("dash.deskEntry"))}</b> ${fmtPrice(r.entry)}</span>
                  <span class="text-bad"><b>${esc(t("dash.deskSl"))}</b> ${fmtPrice(r.stopLoss)}</span>
                  <span class="text-ok"><b>${esc(t("dash.deskT1"))}</b> ${fmtPrice(r.target1)}</span>
                  <span class="text-ok"><b>${esc(t("dash.deskT2"))}</b> ${fmtPrice(r.target2)}</span>
                  <span><b>${esc(t("dash.deskRr"))}</b> ${r.rrRatio.toFixed(1)}x</span>
                </div>
                <div class="desk-debate">
                  <div class="desk-side bull">
                    <div class="desk-side-title text-ok">${esc(t("dash.deskBull"))}</div>
                    <ul>${bulls || `<li class="text-faint">—</li>`}</ul>
                  </div>
                  <div class="desk-side bear">
                    <div class="desk-side-title text-bad">${esc(t("dash.deskBear"))}</div>
                    <ul>${bears || `<li class="text-faint">—</li>`}</ul>
                  </div>
                </div>
                <div class="desk-judge text-muted">${esc(r.judgeNote)}</div>
              </div>`;
          })
          .join("")}
      </div>`;
  }

  return `
    <div class="card">
      <div class="card-header" style="margin-bottom:12px;">
        <div>
          <div class="card-title">${esc(t("dash.deskTitle"))}</div>
          <div class="text-muted" style="font-size:11.5px;margin-top:2px;">${esc(t("dash.deskSubtitle"))}${updatedStr ? ` · ${esc(updatedStr)}` : ""}</div>
        </div>
        <button class="btn btn-sm btn-primary" data-action="refreshDesk" ${state.deskLoading ? "disabled" : ""}>
          ${state.deskLoading ? `<span class="spinner"></span> ${esc(t("dash.deskRefreshing"))}` : esc(t("dash.deskRefresh"))}
        </button>
      </div>
      ${bodyHtml}
    </div>
  `;
}

export function renderTerminalHtml(snap: CloudSnapshot): string {
  const subBar = `
    <div class="subtab-bar">
      <button class="subtab-btn ${state.termSubTab === "chart" ? "active" : ""}" data-subtab="term:chart">
        ${esc(t("sub.liveChart"))}
      </button>
      <button class="subtab-btn ${state.termSubTab === "desk" ? "active" : ""}" data-subtab="term:desk">
        ${esc(t("sub.quantDesk"))}
      </button>
    </div>
  `;

  if (state.termSubTab === "desk") {
    return `${subBar}<div id="terminalDeskView">${buildDeskFullViewHtml()}</div>`;
  }

  const mktMap = new Map(snap.markets.map((m) => [m.symbol, m]));
  const openSet = new Set(snap.openPositionsWithMark.map((p) => p.symbol));

  const symBtns = TV_SYMBOLS.map((s) => {
    const active = s.botSymbol === state.tvSymbol;
    const price = mktMap.get(s.botSymbol)?.lastPrice ?? 0;
    const dot = openSet.has(s.botSymbol) ? `<span class="status-dot ok"></span>` : "";
    return `
      <button class="btn btn-sm terminal-sym-btn ${active ? "btn-primary" : ""}" data-tv-symbol="${esc(s.botSymbol)}">
        ${dot}
        <span>${esc(s.label)}</span>
        <span id="tvTickPrice-${esc(s.botSymbol)}" class="mono" style="opacity:0.8;font-size:10.5px;">${price > 0 ? fmtPrice(price) : ""}</span>
      </button>`;
  }).join("");

  const intBtns = TV_INTERVALS.map((iv) => {
    const cls = iv.value === state.tvInterval ? "btn btn-sm btn-primary" : "btn btn-sm";
    return `<button class="${cls}" data-tv-interval="${esc(iv.value)}">${esc(iv.label)}</button>`;
  }).join("");

  const spec = resolveTvSymbol(state.tvSymbol);
  const url = buildTradingViewUrl(state.tvSymbol, state.tvInterval);
  const modeToggle = `
    <div class="chart-mode-pill" role="tablist">
      <button type="button" class="filter-chip ${state.tvChartMode === "tv" ? "active" : ""}" data-chart-mode="tv">${esc(t("term.modeTv"))}</button>
      <button type="button" class="filter-chip ${state.tvChartMode === "bot" ? "active" : ""}" data-chart-mode="bot">${esc(t("term.modeBot"))}</button>
    </div>`;

  const chartBodyHtml =
    state.tvChartMode === "bot"
      ? `<div id="botChartContainer" class="bot-chart-wrap">${buildBotChartInnerHtml(snap)}</div>`
      : `<iframe
            id="tvFrame"
            class="tv-frame"
            src="${esc(url)}"
            title="TradingView ${esc(spec.label)}"
            allowtransparency="true"
            frameborder="0"
            scrolling="no"
            allowfullscreen
          ></iframe><div id="tvPositionHudSlot">${buildTvHudHtml(snap, state.tvSymbol)}</div>`;

  return `
    ${subBar}
    <div id="terminalWorkspace" class="terminal-workspace ${state.tvFullscreen ? "is-fullscreen" : ""}">
      <div class="card terminal-toolbar">
        <div class="tv-group">${symBtns}</div>
        <div class="tv-group">
          ${modeToggle}
          ${intBtns}
          <span id="tvActiveBadge" class="badge mono">${esc(spec.tvSymbol)}</span>
          <button id="tvFullscreenBtn" class="btn btn-sm" data-action="toggleTvFullscreen" title="${esc(
            state.tvFullscreen ? t("term.exitFullscreen") : t("term.fullscreen")
          )}">
            ${state.tvFullscreen ? ICONS.collapse : ICONS.expand}
          </button>
        </div>
      </div>

      <div class="terminal-body">
        <div id="terminalChartCol" class="terminal-chart-col card">
          ${chartBodyHtml}
        </div>
        <aside id="terminalDock" class="terminal-dock scroll-thin">
          ${buildDockTelemetryHtml(snap, state.tvSymbol, mktMap.get(state.tvSymbol))}
          ${buildDockPositionHtml(
            snap,
            state.tvSymbol,
            snap.openPositionsWithMark.find((p) => p.symbol === state.tvSymbol)
          )}
          ${buildDockDeskHtml(state.tvSymbol)}
          ${buildDockAlertHtml(state.tvSymbol, mktMap.get(state.tvSymbol)?.lastPrice ?? 0)}
        </aside>
      </div>

      <div id="terminalPosStrip" class="card terminal-pos-strip">
        ${buildPosStripHtml(snap)}
      </div>
    </div>
  `;
}

export function patchTerminalInPlace(snap: CloudSnapshot): boolean {
  if (state.termSubTab === "desk") {
    const deskEl = document.getElementById("terminalDeskView");
    if (!deskEl) return false;
    deskEl.innerHTML = buildDeskFullViewHtml();
    return true;
  }

  const ws = document.getElementById("terminalWorkspace");
  if (!ws) return false;
  ws.classList.toggle("is-fullscreen", state.tvFullscreen);

  const mktMap = new Map(snap.markets.map((m) => [m.symbol, m]));
  for (const s of TV_SYMBOLS) {
    const pEl = document.getElementById(`tvTickPrice-${s.botSymbol}`);
    const price = mktMap.get(s.botSymbol)?.lastPrice ?? 0;
    if (pEl && price > 0) pEl.textContent = fmtPrice(price);
  }

  const activeEl = document.activeElement as HTMLElement | null;
  const dockEl = document.getElementById("terminalDock");
  if (dockEl && (!activeEl || !dockEl.contains(activeEl))) {
    dockEl.innerHTML = buildTerminalDockHtml(snap, state.tvSymbol);
  }

  const stripEl = document.getElementById("terminalPosStrip");
  if (stripEl) {
    stripEl.innerHTML = buildPosStripHtml(snap);
  }
  if (state.tvChartMode === "bot") {
    patchBotChartBox(snap);
  } else {
    const hudSlot = document.getElementById("tvPositionHudSlot");
    if (hudSlot) hudSlot.innerHTML = buildTvHudHtml(snap, state.tvSymbol);
  }
  return true;
}

export function patchTerminalDeskOnly(snap?: CloudSnapshot): void {
  if (state.activeTab !== "terminal") return;
  if (state.termSubTab === "desk") {
    const deskEl = document.getElementById("terminalDeskView");
    if (deskEl) deskEl.innerHTML = buildDeskFullViewHtml();
    return;
  }
  if (snap) {
    const dockEl = document.getElementById("terminalDock");
    if (dockEl) dockEl.innerHTML = buildTerminalDockHtml(snap, state.tvSymbol);
  }
}
