import { esc, fmtPrice, shortSym } from "./format.ts";
import { t } from "./i18n.ts";
import { backend, state } from "./state.ts";

interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}
interface Level {
  label: string;
  price: number;
  color: string;
  dash?: boolean;
}
interface TradeMark {
  t: number;
  price: number;
  kind: "entry" | "exit";
  side: string;
  win?: boolean;
}

const W = 920;
const H = 430;
const PAD_R = 74;
const PAD_L = 8;
const PRICE_B = 322;
const VOL_T = 340;
const VOL_B = 418;

let reqId = 0;
let moveHandler: ((e: PointerEvent) => void) | null = null;

function num(x: unknown): number {
  const n = Number(x);
  return Number.isFinite(n) ? n : 0;
}

function normTs(t: number): number {
  return t > 0 && t < 1e12 ? t * 1000 : t;
}

function parseCandles(raw: unknown): Candle[] {
  const obj = raw as { candles?: unknown } | unknown[] | null;
  const arr = Array.isArray(obj) ? obj : Array.isArray(obj?.candles) ? (obj?.candles as unknown[]) : [];
  const out: Candle[] = [];
  for (const it of arr) {
    if (Array.isArray(it)) {
      out.push({ t: normTs(num(it[0])), o: num(it[1]), h: num(it[2]), l: num(it[3]), c: num(it[4]), v: num(it[5]) });
    } else if (it && typeof it === "object") {
      const r = it as Record<string, unknown>;
      out.push({
        t: normTs(num(r.ts ?? r.t ?? r.time ?? r.timestamp)),
        o: num(r.open ?? r.o),
        h: num(r.high ?? r.h),
        l: num(r.low ?? r.l),
        c: num(r.close ?? r.c),
        v: num(r.volume ?? r.v),
      });
    }
  }
  return out.filter((c) => c.t > 0 && c.h > 0).sort((a, b) => a.t - b.t);
}

function fmtTime(ms: number): string {
  const d = new Date(ms);
  return `${d.toISOString().slice(5, 10)} ${d.toISOString().slice(11, 16)}`;
}

export function closeCandleModal(): void {
  reqId++;
  const m = document.getElementById("candleModal");
  m?.classList.remove("open");
  if (moveHandler) {
    document.removeEventListener("pointermove", moveHandler);
    moveHandler = null;
  }
}

export function isCandleModalOpen(): boolean {
  return document.getElementById("candleModal")?.classList.contains("open") ?? false;
}

function ensureModal(): HTMLElement {
  let m = document.getElementById("candleModal");
  if (!m) {
    m = document.createElement("div");
    m.id = "candleModal";
    m.className = "candle-modal";
    m.addEventListener("click", (e) => {
      const t = e.target as HTMLElement;
      if (t.id === "candleModal" || t.closest("[data-candle-close]")) closeCandleModal();
    });
    document.body.appendChild(m);
  }
  return m;
}

export async function openCandleModal(symbol: string): Promise<void> {
  const modal = ensureModal();
  const my = ++reqId;
  const short = shortSym(symbol);
  modal.innerHTML = `
    <div class="candle-card">
      <div class="candle-head">
        <div>
          <div class="brand" style="font-size:16px;font-weight:600;">${esc(short)} <span class="text-muted" style="font-size:12px;font-weight:500;">${esc(t("candle.timeframe"))}</span></div>
          <div id="candleReadout" class="mono candle-readout">${esc(t("candle.loading"))}</div>
        </div>
        <button class="win-btn" data-candle-close title="${esc(t("common.close"))} (Esc)">✕</button>
      </div>
      <div id="candleBody" class="candle-body"><div class="candle-loading"><span class="spinner"></span> ${esc(t("candle.loading"))}</div></div>
      <div id="candleLegend" class="candle-legend"></div>
    </div>`;
  requestAnimationFrame(() => modal.classList.add("open"));

  let raw: unknown;
  try {
    raw = await backend.getCandles(symbol, 120);
  } catch (err) {
    if (my !== reqId) return;
    const body = document.getElementById("candleBody");
    if (body) body.innerHTML = `<div class="candle-loading text-bad">${esc(t("candle.failed", { err: String(err) }))}</div>`;
    return;
  }
  if (my !== reqId) return;

  const candles = parseCandles(raw);
  const body = document.getElementById("candleBody");
  if (!body) return;
  if (candles.length < 2) {
    body.innerHTML = `<div class="candle-loading text-muted">${esc(t("candle.empty", { sym: short }))}</div>`;
    return;
  }

  const resp = (raw && typeof raw === "object" ? raw : {}) as {
    openPosition?: Record<string, unknown> | null;
    recentTrades?: Array<Record<string, unknown>>;
  };
  const snap = state.app?.snapshot;
  const levels: Level[] = [];
  const marks: TradeMark[] = [];

  const op =
    resp.openPosition ??
    (snap?.openPositionsWithMark.find((p) => p.symbol === symbol) as unknown as Record<string, unknown> | undefined) ??
    null;
  if (op) {
    const side = String(op.side ?? "");
    const entry = num(op.entryPrice);
    const sl = num(op.stopLoss);
    const tp = num(op.takeProfit);
    if (entry > 0) levels.push({ label: t("candle.entry", { side }), price: entry, color: "#7aa2ff" });
    if (sl > 0) levels.push({ label: "Stop Loss", price: sl, color: "#f08a8f" });
    if (tp > 0) levels.push({ label: "Take Profit", price: tp, color: "#7fe3c4" });
    const et = normTs(num(op.entryTime));
    if (et > 0 && entry > 0) marks.push({ t: et, price: entry, kind: "entry", side });
  }

  const trades = (
    resp.recentTrades && resp.recentTrades.length
      ? resp.recentTrades
      : (snap?.closedTrades.filter((t) => t.symbol === symbol) as unknown as Array<Record<string, unknown>> | undefined) ?? []
  ).slice();
  trades.sort((a, b) => num(b.exitTime) - num(a.exitTime));
  trades.forEach((tr, i) => {
    const side = String(tr.side ?? "");
    const pnl = num(tr.pnl ?? tr.netPnlUsdt);
    const en = num(tr.entryPrice);
    const ex = num(tr.exitPrice);
    marks.push({ t: normTs(num(tr.entryTime)), price: en, kind: "entry", side });
    marks.push({ t: normTs(num(tr.exitTime)), price: ex, kind: "exit", side, win: pnl >= 0 });
    if (i === 0 && !op) {
      if (en > 0) levels.push({ label: "Entrada (último)", price: en, color: "#7aa2ff", dash: true });
      if (ex > 0) levels.push({ label: "Saída (último)", price: ex, color: pnl >= 0 ? "#7fe3c4" : "#f08a8f", dash: true });
      const sl = num(tr.stopLoss);
      const tp = num(tr.takeProfit);
      if (sl > 0) levels.push({ label: "Stop Loss", price: sl, color: "#f08a8f", dash: true });
      if (tp > 0) levels.push({ label: "Take Profit", price: tp, color: "#7fe3c4", dash: true });
    }
  });

  // y-range
  let lo = Math.min(...candles.map((c) => c.l));
  let hi = Math.max(...candles.map((c) => c.h));
  const span0 = hi - lo || hi * 0.01;
  for (const lv of levels) {
    if (lv.price > hi && lv.price < hi + span0 * 1.2) hi = lv.price;
    if (lv.price < lo && lv.price > lo - span0 * 1.2) lo = lv.price;
  }
  const pad = (hi - lo) * 0.06;
  lo -= pad;
  hi += pad;
  const maxV = Math.max(...candles.map((c) => c.v), 1);

  const n = candles.length;
  const plotW = W - PAD_R - PAD_L;
  const slot = plotW / n;
  const bw = Math.max(2, slot * 0.64);
  const xAt = (i: number): number => PAD_L + slot * (i + 0.5);
  const yAt = (p: number): number => 10 + ((hi - p) / (hi - lo)) * (PRICE_B - 10);

  const grid: string[] = [];
  for (let g = 0; g <= 5; g++) {
    const p = lo + ((hi - lo) * g) / 5;
    const y = yAt(p);
    grid.push(`<line x1="${PAD_L}" x2="${W - PAD_R}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" class="cg-grid"/>`);
    grid.push(`<text x="${W - PAD_R + 6}" y="${(y + 3.5).toFixed(1)}" class="cg-axis">${fmtPrice(p)}</text>`);
  }
  const step = Math.max(1, Math.round(n / 6));
  for (let i = 0; i < n; i += step) {
    grid.push(`<text x="${xAt(i).toFixed(1)}" y="${H - 2}" class="cg-axis" text-anchor="middle">${fmtTime(candles[i]!.t).slice(0, 5)}</text>`);
  }

  const bars = candles
    .map((c, i) => {
      const up = c.c >= c.o;
      const col = up ? "#7fe3c4" : "#f08a8f";
      const x = xAt(i);
      const yo = yAt(c.o);
      const yc = yAt(c.c);
      const vh = (c.v / maxV) * (VOL_B - VOL_T);
      return `<g class="cg-candle" style="animation-delay:${Math.min(i * 6, 420)}ms">
        <line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${yAt(c.h).toFixed(1)}" y2="${yAt(c.l).toFixed(1)}" stroke="${col}" stroke-width="1.2"/>
        <rect x="${(x - bw / 2).toFixed(1)}" y="${Math.min(yo, yc).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1.2, Math.abs(yc - yo)).toFixed(1)}" fill="${col}" rx="1"/>
        <rect x="${(x - bw / 2).toFixed(1)}" y="${(VOL_B - vh).toFixed(1)}" width="${bw.toFixed(1)}" height="${vh.toFixed(1)}" fill="${col}" opacity="0.32" rx="1"/>
      </g>`;
    })
    .join("");

  const lvSvg = levels
    .map((lv) => {
      const y = yAt(lv.price);
      if (y < 4 || y > PRICE_B + 4) return "";
      return `<line x1="${PAD_L}" x2="${W - PAD_R}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${lv.color}" stroke-width="1.3" ${lv.dash ? 'stroke-dasharray="5 4"' : ""} opacity="0.9"/>
        <rect x="${W - PAD_R}" y="${(y - 9).toFixed(1)}" width="${PAD_R - 2}" height="18" rx="4" fill="${lv.color}"/>
        <text x="${W - PAD_R + 5}" y="${(y + 3.5).toFixed(1)}" class="cg-tag">${fmtPrice(lv.price)}</text>
        <text x="${PAD_L + 6}" y="${(y - 4).toFixed(1)}" class="cg-lvl" fill="${lv.color}">${esc(lv.label)}</text>`;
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
      if (y < 4 || y > PRICE_B) return "";
      const long = m.side === "LONG";
      if (m.kind === "entry") {
        const up = long;
        const d = up ? `M${x - 6},${y + 11} L${x + 6},${y + 11} L${x},${y + 1} Z` : `M${x - 6},${y - 11} L${x + 6},${y - 11} L${x},${y - 1} Z`;
        return `<path d="${d}" fill="#7aa2ff" stroke="#0a0a0a" stroke-width="1"><title>Entrada ${esc(m.side)} @ ${fmtPrice(m.price)}</title></path>`;
      }
      const col = m.win ? "#7fe3c4" : "#f08a8f";
      return `<g><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5.5" fill="${col}" stroke="#0a0a0a" stroke-width="1.5"/><title>Saída @ ${fmtPrice(m.price)}</title></g>`;
    })
    .join("");

  body.innerHTML = `
    <svg id="candleSvg" viewBox="0 0 ${W} ${H}" class="candle-svg">
      ${grid.join("")}
      <line x1="${PAD_L}" x2="${W - PAD_R}" y1="${VOL_T - 6}" y2="${VOL_T - 6}" class="cg-grid"/>
      ${bars}${lvSvg}${markSvg}
      <g id="cgCross" style="opacity:0;pointer-events:none">
        <line id="cgV" y1="6" y2="${VOL_B}" class="cg-cross"/>
        <line id="cgH" x1="${PAD_L}" x2="${W - PAD_R}" class="cg-cross"/>
        <rect id="cgPriceBox" x="${W - PAD_R}" width="${PAD_R - 2}" height="18" rx="4" fill="#fff"/>
        <text id="cgPriceTxt" x="${W - PAD_R + 5}" class="cg-tag"></text>
      </g>
    </svg>`;

  const legendItems = levels
    .map((lv) => `<span class="candle-chip"><i style="background:${lv.color}"></i>${esc(lv.label)} <b class="mono">${fmtPrice(lv.price)}</b></span>`)
    .join("");
  const legend = document.getElementById("candleLegend");
  if (legend) {
    legend.innerHTML =
      legendItems ||
      `<span class="text-muted" style="font-size:12px;">${esc(t("candle.empty", { sym: short }))}</span>`;
  }

  const readout = document.getElementById("candleReadout");
  const showReadout = (c: Candle): void => {
    if (!readout) return;
    const up = c.c >= c.o;
    const chg = c.o > 0 ? ((c.c - c.o) / c.o) * 100 : 0;
    readout.innerHTML = `${fmtTime(c.t)} · O <b>${fmtPrice(c.o)}</b> H <b>${fmtPrice(c.h)}</b> L <b>${fmtPrice(c.l)}</b> C <b class="${up ? "text-ok" : "text-bad"}">${fmtPrice(c.c)}</b> <span class="${up ? "text-ok" : "text-bad"}">${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%</span> · Vol ${Math.round(c.v).toLocaleString("en-US")}`;
  };
  showReadout(candles[n - 1]!);

  const svg = document.getElementById("candleSvg") as SVGSVGElement | null;
  const cross = document.getElementById("cgCross");
  const cgV = document.getElementById("cgV");
  const cgH = document.getElementById("cgH");
  const pBox = document.getElementById("cgPriceBox");
  const pTxt = document.getElementById("cgPriceTxt");
  if (!svg || !cross || !cgV || !cgH || !pBox || !pTxt) return;

  if (moveHandler) document.removeEventListener("pointermove", moveHandler);
  moveHandler = (e: PointerEvent): void => {
    const r = svg.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const py = ((e.clientY - r.top) / r.height) * H;
    if (px < PAD_L || px > W - PAD_R || py < 0 || py > H || e.clientX < r.left || e.clientX > r.right) {
      cross.style.opacity = "0";
      showReadout(candles[n - 1]!);
      return;
    }
    const idx = Math.max(0, Math.min(n - 1, Math.floor((px - PAD_L) / slot)));
    const x = xAt(idx);
    cross.style.opacity = "1";
    cgV.setAttribute("x1", x.toFixed(1));
    cgV.setAttribute("x2", x.toFixed(1));
    const yy = Math.min(PRICE_B, Math.max(10, py));
    cgH.setAttribute("y1", yy.toFixed(1));
    cgH.setAttribute("y2", yy.toFixed(1));
    pBox.setAttribute("y", (yy - 9).toFixed(1));
    pTxt.setAttribute("y", (yy + 3.5).toFixed(1));
    pTxt.textContent = fmtPrice(hi - ((yy - 10) / (PRICE_B - 10)) * (hi - lo));
    showReadout(candles[idx]!);
  };
  document.addEventListener("pointermove", moveHandler);
}
