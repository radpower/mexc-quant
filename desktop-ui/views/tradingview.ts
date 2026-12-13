import { esc, fmtMoney, fmtPrice, ICONS, shortSym } from "../format.ts";
import { getLang, t } from "../i18n.ts";
import { state } from "../state.ts";
import type { CloudSnapshot, DeskReport, MarketCardSnapshot, OpenPositionWithMark } from "../types.ts";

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
  "1": "Min5",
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

function buildBotChartInnerHtml(snap: CloudSnapshot): string {
  const sym = state.tvSymbol;
  const tf = TV_TO_MEXC_TF[state.tvInterval] || "Min60";
  const headerBar = `
    <div class="bot-chart-bar">
      <div style="display:flex;align-items:center;gap:8px;min-width:0;">
        <span class="badge badge-ok mono">${esc(shortSym(sym))} · ${esc(tf)}</span>
        <span id="botChartReadout" class="mono candle-readout" style="margin-top:0;">${esc(t("candle.loading"))}</span>
      </div>
      <span class="mono text-faint" style="font-size:10.5px;">${esc(t("term.botChartTfNote", { tf }))}</span>
    </div>`;

  if (state.botChartLoading && !state.botChartData) {
    lastBotCandles = [];
    return `${headerBar}<div class="candle-loading" style="height:calc(100% - 42px);"><span class="spinner"></span> ${esc(t("candle.loading"))}</div>`;
  }
  if (state.botChartError && !state.botChartData) {
    lastBotCandles = [];
    return `${headerBar}<div class="candle-loading text-bad" style="height:calc(100% - 42px);">${esc(state.botChartError)}</div>`;
  }

  const raw = state.botChartData;
  const candles = parseBotCandles(raw);
  lastBotCandles = candles;
  if (candles.length < 2) {
    return `${headerBar}<div class="candle-loading text-muted" style="height:calc(100% - 42px);">${esc(t("candle.empty", { sym: shortSym(sym) }))}</div>`;
  }

  const resp = (raw && typeof raw === "object" ? raw : {}) as {
    openPosition?: Record<string, unknown> | null;
    recentTrades?: Array<Record<string, unknown>>;
  };
  const snapPos = snap.openPositionsWithMark.find((p) => p.symbol === sym);
  const deskRep = state.deskReports.find((r) => r.symbol === sym);

  const levels: Array<{ label: string; price: number; color: string; dash?: boolean }> = [];
  const marks: Array<{ t: number; price: number; kind: "entry" | "exit"; side: string; win?: boolean }> = [];

  if (snapPos) {
    levels.push({ label: `ENTRY ${snapPos.side}`, price: snapPos.entryPrice, color: "#7aa2ff" });
    if (snapPos.stopLoss > 0) levels.push({ label: "SL", price: snapPos.stopLoss, color: "#f08a8f" });
    if (snapPos.t1Price && snapPos.t1Price > 0) {
      levels.push({ label: snapPos.t1Hit ? "T1 ✓" : "T1 (50%)", price: snapPos.t1Price, color: "#f2c477", dash: true });
    }
    if (snapPos.takeProfit > 0) levels.push({ label: "TP (T2)", price: snapPos.takeProfit, color: "#7fe3c4" });
    marks.push({ t: bcNormTs(snapPos.entryTime), price: snapPos.entryPrice, kind: "entry", side: snapPos.side });
  } else if (resp.openPosition) {
    const op = resp.openPosition;
    const en = bcNum(op.entryPrice);
    const sl = bcNum(op.stopLoss);
    const tp = bcNum(op.takeProfit);
    if (en > 0) levels.push({ label: `ENTRY ${String(op.side || "")}`, price: en, color: "#7aa2ff" });
    if (sl > 0) levels.push({ label: "SL", price: sl, color: "#f08a8f" });
    if (tp > 0) levels.push({ label: "TP", price: tp, color: "#7fe3c4" });
  } else if (deskRep) {
    if (deskRep.entry > 0) levels.push({ label: "DESK ENTRY", price: deskRep.entry, color: "#7aa2ff", dash: true });
    if (deskRep.stopLoss > 0) levels.push({ label: "DESK SL", price: deskRep.stopLoss, color: "#f08a8f", dash: true });
    if (deskRep.target1 > 0) levels.push({ label: "DESK T1", price: deskRep.target1, color: "#f2c477", dash: true });
    if (deskRep.target2 > 0) levels.push({ label: "DESK T2", price: deskRep.target2, color: "#7fe3c4", dash: true });
  }

  const trades = (
    resp.recentTrades && resp.recentTrades.length
      ? resp.recentTrades
      : (snap.closedTrades.filter((tr) => tr.symbol === sym) as unknown as Array<Record<string, unknown>>)
  ).slice(0, 20);
  for (const tr of trades) {
    const side = String(tr.side ?? "");
    const pnl = bcNum(tr.pnl ?? tr.netPnlUsdt);
    marks.push({ t: bcNormTs(bcNum(tr.entryTime)), price: bcNum(tr.entryPrice), kind: "entry", side });
    marks.push({ t: bcNormTs(bcNum(tr.exitTime)), price: bcNum(tr.exitPrice), kind: "exit", side, win: pnl >= 0 });
  }

  let lo = Math.min(...candles.map((c) => c.l));
  let hi = Math.max(...candles.map((c) => c.h));
  const span0 = hi - lo || hi * 0.01;
  for (const lv of levels) {
    if (lv.price > hi && lv.price < hi + span0 * 1.4) hi = lv.price;
    if (lv.price < lo && lv.price > lo - span0 * 1.4) lo = lv.price;
  }
  const pad = (hi - lo) * 0.06;
  lo -= pad;
  hi += pad;
  lastBotLo = lo;
  lastBotHi = hi;

  const n = candles.length;
  const maxV = Math.max(...candles.map((c) => c.v), 1);
  const plotW = BC_W - BC_PAD_R - BC_PAD_L;
  const slot = plotW / n;
  const bw = Math.max(2, slot * 0.64);
  const xAt = (i: number): number => BC_PAD_L + slot * (i + 0.5);
  const yAt = (p: number): number => 10 + ((hi - p) / (hi - lo || 1)) * (BC_PRICE_B - 10);

  // EMA 20 curve
  const k = 2 / 21;
  let emaVal = candles[0]!.c;
  const emaPts = candles.map((c, i) => {
    emaVal = i === 0 ? c.c : c.c * k + emaVal * (1 - k);
    return `${i === 0 ? "M" : "L"}${xAt(i).toFixed(1)},${yAt(emaVal).toFixed(1)}`;
  });

  const grid: string[] = [];
  for (let g = 0; g <= 5; g++) {
    const p = lo + ((hi - lo) * g) / 5;
    const y = yAt(p);
    grid.push(`<line x1="${BC_PAD_L}" x2="${BC_W - BC_PAD_R}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" class="cg-grid"/>`);
    grid.push(`<text x="${BC_W - BC_PAD_R + 6}" y="${(y + 3.5).toFixed(1)}" class="cg-axis">${fmtPrice(p)}</text>`);
  }
  const step = Math.max(1, Math.round(n / 6));
  for (let i = 0; i < n; i += step) {
    grid.push(`<text x="${xAt(i).toFixed(1)}" y="${BC_H - 4}" class="cg-axis" text-anchor="middle">${fmtBcTime(candles[i]!.t).slice(0, 5)}</text>`);
  }

  const bars = candles
    .map((c, i) => {
      const up = c.c >= c.o;
      const col = up ? "#7fe3c4" : "#f08a8f";
      const x = xAt(i);
      const yo = yAt(c.o);
      const yc = yAt(c.c);
      const vh = (c.v / maxV) * (BC_VOL_B - BC_VOL_T);
      return `<g>
        <line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${yAt(c.h).toFixed(1)}" y2="${yAt(c.l).toFixed(1)}" stroke="${col}" stroke-width="1.2"/>
        <rect x="${(x - bw / 2).toFixed(1)}" y="${Math.min(yo, yc).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1.2, Math.abs(yc - yo)).toFixed(1)}" fill="${col}" rx="1"/>
        <rect x="${(x - bw / 2).toFixed(1)}" y="${(BC_VOL_B - vh).toFixed(1)}" width="${bw.toFixed(1)}" height="${vh.toFixed(1)}" fill="${col}" opacity="0.3" rx="1"/>
      </g>`;
    })
    .join("");

  const lvSvg = levels
    .map((lv) => {
      const y = yAt(lv.price);
      if (y < 4 || y > BC_PRICE_B + 4) return "";
      return `<line x1="${BC_PAD_L}" x2="${BC_W - BC_PAD_R}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${lv.color}" stroke-width="1.3" ${lv.dash ? 'stroke-dasharray="5 4"' : ""} opacity="0.9"/>
        <rect x="${BC_W - BC_PAD_R}" y="${(y - 9).toFixed(1)}" width="${BC_PAD_R - 2}" height="18" rx="4" fill="${lv.color}"/>
        <text x="${BC_W - BC_PAD_R + 5}" y="${(y + 3.5).toFixed(1)}" class="cg-tag">${fmtPrice(lv.price)}</text>
        <text x="${BC_PAD_L + 6}" y="${(y - 4).toFixed(1)}" class="cg-lvl" fill="${lv.color}">${esc(lv.label)}</text>`;
    })
    .join("");

  const t0 = candles[0]!.t;
  const tN = candles[n - 1]!.t + (candles[n - 1]!.t - candles[n - 2]!.t);
  const markSvg = marks
    .filter((m) => m.t >= t0 && m.t <= tN && m.price > 0)
    .map((m) => {
      let idx = 0;
      for (let i = 0; i < n; i++) if (candles[i]!.t <= m.t) idx = i;
      const x = xAt(idx);
      const y = yAt(m.price);
      if (y < 4 || y > BC_PRICE_B) return "";
      if (m.kind === "entry") {
        const up = m.side === "LONG";
        const d = up
          ? `M${x - 6},${y + 11} L${x + 6},${y + 11} L${x},${y + 1} Z`
          : `M${x - 6},${y - 11} L${x + 6},${y - 11} L${x},${y - 1} Z`;
        return `<path d="${d}" fill="#7aa2ff" stroke="#0a0a0a" stroke-width="1"><title>${esc(m.side)} @ ${fmtPrice(m.price)}</title></path>`;
      }
      const col = m.win ? "#7fe3c4" : "#f08a8f";
      return `<g><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5.5" fill="${col}" stroke="#0a0a0a" stroke-width="1.5"/><text x="${x.toFixed(1)}" y="${(y + 3).toFixed(1)}" text-anchor="middle" font-size="8" font-weight="700" fill="#0a0a0a">✓</text><title>Exit @ ${fmtPrice(m.price)}</title></g>`;
    })
    .join("");

  const lastBar = candles[n - 1]!;
  return `
    <div class="bot-chart-bar">
      <div style="display:flex;align-items:center;gap:8px;min-width:0;">
        <span class="badge badge-ok mono">${esc(shortSym(sym))} · ${esc(tf)}</span>
        <span id="botChartReadout" class="mono candle-readout" style="margin-top:0;">${formatReadoutHtml(lastBar)}</span>
      </div>
      <span class="mono text-faint" style="font-size:10.5px;">EMA20 · ${esc(t("term.botChartTfNote", { tf }))}</span>
    </div>
    <svg id="botChartSvg" viewBox="0 0 ${BC_W} ${BC_H}" class="bot-chart-svg">
      ${grid.join("")}
      <line x1="${BC_PAD_L}" x2="${BC_W - BC_PAD_R}" y1="${BC_VOL_T - 6}" y2="${BC_VOL_T - 6}" class="cg-grid"/>
      <path d="${emaPts.join(" ")}" fill="none" stroke="#f2c477" stroke-width="1.4" opacity="0.8"/>
      ${bars}${lvSvg}${markSvg}
      <g id="bcCross" style="opacity:0;pointer-events:none">
        <line id="bcV" y1="6" y2="${BC_VOL_B}" class="cg-cross"/>
        <line id="bcH" x1="${BC_PAD_L}" x2="${BC_W - BC_PAD_R}" class="cg-cross"/>
        <rect id="bcPriceBox" x="${BC_W - BC_PAD_R}" width="${BC_PAD_R - 2}" height="18" rx="4" fill="#fff"/>
        <text id="bcPriceTxt" x="${BC_W - BC_PAD_R + 5}" class="cg-tag"></text>
      </g>
    </svg>`;
}

export function patchBotChartBox(snap: CloudSnapshot): void {
  const box = document.getElementById("botChartContainer");
  if (!box) return;
  box.innerHTML = buildBotChartInnerHtml(snap);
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

function buildDockPositionHtml(sym: string, pos?: OpenPositionWithMark): string {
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
        </div>
        <div class="term-sltp-edit">
          <div class="label-sm" style="margin-bottom:5px;">${esc(t("term.editSlTp"))}</div>
          <div class="term-sltp-inputs">
            <div>
              <label for="termEditSl">${esc(t("term.slLabel"))}</label>
              <input id="termEditSl" type="number" step="any" min="0" class="input input-sm mono" value="${pos.stopLoss}" />
            </div>
            <div>
              <label for="termEditTp">${esc(t("term.tpLabel"))}</label>
              <input id="termEditTp" type="number" step="any" min="0" class="input input-sm mono" value="${pos.takeProfit}" />
            </div>
          </div>
          <div class="terminal-trade-row" style="margin-top:6px;">
            <button class="btn btn-primary btn-sm" data-action="saveTerminalSlTp">${esc(t("term.saveSlTp"))}</button>
            <button class="btn btn-sm" data-action="moveTerminalSlBe">${esc(t("term.slToBe"))}</button>
          </div>
        </div>
        <button class="btn btn-danger btn-sm" style="width:100%;margin-top:9px;" data-close-symbol="${esc(sym)}">
          ${esc(t("pos.closeBtn"))} · ${esc(shortSym(sym))}
        </button>
      </div>`
    : `<div class="text-muted" style="font-size:11.5px;line-height:1.45;">${esc(t("term.noPos", { sym: shortSym(sym) }))}</div>`;

  return `
    <div class="terminal-dock-card">
      <div class="terminal-dock-head" style="margin-bottom:6px;">
        <span class="label-sm">${esc(t("term.quickTrade"))}</span>
        <span class="badge mono">${esc(shortSym(sym))}</span>
      </div>
      ${posBody}
      <div class="terminal-trade-row">
        <button class="btn btn-ok btn-sm" data-quick-trade="${esc(sym)}:LONG">${esc(t("term.buyLong"))}</button>
        <button class="btn btn-danger btn-sm" data-quick-trade="${esc(sym)}:SHORT">${esc(t("term.sellShort"))}</button>
      </div>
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
    buildDockPositionHtml(sym, pos),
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
          ></iframe>`;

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
