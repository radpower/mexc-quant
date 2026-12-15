import {
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { esc, fmtMoney, fmtPrice } from "./format.ts";
import type { ThemeId } from "./state.ts";
import type { DeskReport, OpenPositionWithMark, PendingOrder } from "./types.ts";

export interface BotLwCandle {
  t: number; // ms
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface BotLwTradeMark {
  t: number; // ms
  price: number;
  kind: "entry" | "exit";
  side: string;
  win?: boolean;
  rMultiple?: number;
}

export interface BotLwDragCommit {
  symbol: string;
  field: "stopLoss" | "takeProfit";
  price: number;
  estPnlUsdt: number;
}

export interface BotLwChartPayload {
  symbol: string;
  timeframe: string;
  theme: ThemeId;
  candles: BotLwCandle[];
  openPosition?: OpenPositionWithMark | null;
  pendingOrders?: PendingOrder[];
  recentTrades: BotLwTradeMark[];
  deskReport?: DeskReport | null;
  onDragSlTpCommit?: ((ev: BotLwDragCommit) => void) | null;
}

let hostEl: HTMLElement | null = null;
let chart: IChartApi | null = null;
let candleSeries: ISeriesApi<"Candlestick"> | null = null;
let volumeSeries: ISeriesApi<"Histogram"> | null = null;
let emaSeries: ISeriesApi<"Line"> | null = null;
let markersPlugin: ISeriesMarkersPluginApi<Time> | null = null;
let priceLines: IPriceLine[] = [];
let ro: ResizeObserver | null = null;
let mountedKey = "";
let candleMap = new Map<number, BotLwCandle>();

let slPriceLine: IPriceLine | null = null;
let tpPriceLine: IPriceLine | null = null;
let currentOpenPos: OpenPositionWithMark | null = null;
let currentSymbol = "";
let dragCommitCb: ((ev: BotLwDragCommit) => void) | null = null;
let dragPillEl: HTMLDivElement | null = null;
let dragField: "stopLoss" | "takeProfit" | null = null;
let dragPrice = 0;
let dragStartPrice = 0;
let dragCleanup: (() => void) | null = null;

function themePalette(theme: ThemeId) {
  if (theme === "frost") {
    return {
      bg: "#f4f5f7",
      text: "#1e2430",
      grid: "rgba(30, 36, 48, 0.08)",
      border: "rgba(30, 36, 48, 0.16)",
      up: "#109b6c",
      down: "#d14357",
      ema: "#b87a00",
    };
  }
  if (theme === "graphite") {
    return {
      bg: "#12151c",
      text: "#9da9bc",
      grid: "rgba(255, 255, 255, 0.05)",
      border: "rgba(255, 255, 255, 0.12)",
      up: "#4ef2b8",
      down: "#ff5c7c",
      ema: "#f5b749",
    };
  }
  return {
    bg: "#080a0e",
    text: "#8492a6",
    grid: "rgba(255, 255, 255, 0.045)",
    border: "rgba(255, 255, 255, 0.1)",
    up: "#4ef2b8",
    down: "#ff5c7c",
    ema: "#f5b749",
  };
}

function updateReadoutBar(bar?: BotLwCandle): void {
  const el = document.getElementById("botChartReadout");
  if (!el || !bar) return;
  const cls = bar.c >= bar.o ? "text-ok" : "text-bad";
  const dt = new Date(bar.t);
  const ts = `${dt.toISOString().slice(5, 10)} ${dt.toISOString().slice(11, 16)}`;
  el.innerHTML = `<span class="text-muted">${esc(ts)}</span> O <b>${fmtPrice(bar.o)}</b> H <b>${fmtPrice(bar.h)}</b> L <b>${fmtPrice(bar.l)}</b> C <b class="${cls}">${fmtPrice(bar.c)}</b>`;
}

export function destroyBotLwChart(): void {
  if (dragCleanup) {
    dragCleanup();
    dragCleanup = null;
  }
  dragField = null;
  dragPillEl = null;
  slPriceLine = null;
  tpPriceLine = null;
  currentOpenPos = null;
  if (ro) {
    ro.disconnect();
    ro = null;
  }
  for (const line of priceLines) {
    try {
      candleSeries?.removePriceLine(line);
    } catch {
      // ignore
    }
  }
  priceLines = [];
  if (markersPlugin) {
    try {
      markersPlugin.detach();
    } catch {
      // ignore
    }
    markersPlugin = null;
  }
  if (chart) {
    chart.remove();
    chart = null;
  }
  candleSeries = null;
  volumeSeries = null;
  emaSeries = null;
  hostEl = null;
  mountedKey = "";
  candleMap.clear();
}

function pricePrecision(sample: number): { precision: number; minMove: number } {
  if (!Number.isFinite(sample) || sample <= 0) return { precision: 2, minMove: 0.01 };
  if (sample >= 1000) return { precision: 2, minMove: 0.01 };
  if (sample >= 20) return { precision: 2, minMove: 0.01 };
  if (sample >= 1) return { precision: 4, minMove: 0.0001 };
  return { precision: 5, minMove: 0.00001 };
}

export function mountOrUpdateBotLwChart(
  container: HTMLElement,
  payload: BotLwChartPayload
): void {
  const {
    candles,
    openPosition,
    pendingOrders = [],
    recentTrades,
    deskReport,
    theme,
    symbol,
    timeframe,
    onDragSlTpCommit,
  } = payload;
  if (candles.length < 2) return;
  if (onDragSlTpCommit !== undefined) dragCommitCb = onDragSlTpCommit;
  currentSymbol = symbol;
  currentOpenPos = openPosition ?? null;

  // Strictly ascending unique UTC timestamps (in seconds)
  const dedup = new Map<number, BotLwCandle>();
  for (const c of candles) {
    const sec = Math.floor(c.t / 1000);
    if (sec > 0 && Number.isFinite(c.c)) dedup.set(sec, c);
  }
  const sortedSecs = Array.from(dedup.keys()).sort((a, b) => a - b);
  if (sortedSecs.length < 2) return;

  const pal = themePalette(theme);
  const seriesKey = `${symbol}|${timeframe}`;
  const containerChanged = hostEl !== container || !chart || !candleSeries;

  if (containerChanged) {
    destroyBotLwChart();
    hostEl = container;
    container.innerHTML = "";
    const width = Math.max(320, container.clientWidth || 720);
    const height = Math.max(280, container.clientHeight || 420);

    chart = createChart(container, {
      width,
      height,
      layout: {
        background: { type: ColorType.Solid, color: pal.bg },
        textColor: pal.text,
        fontSize: 11,
      },
      grid: {
        vertLines: { color: pal.grid },
        horzLines: { color: pal.grid },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
      },
      rightPriceScale: {
        borderColor: pal.border,
        scaleMargins: { top: 0.1, bottom: 0.22 },
      },
      timeScale: {
        borderColor: pal.border,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 6,
      },
    });

    const pf = pricePrecision(candles[candles.length - 1]!.c);
    candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: pal.up,
      downColor: pal.down,
      borderVisible: false,
      wickUpColor: pal.up,
      wickDownColor: pal.down,
      priceFormat: { type: "price", precision: pf.precision, minMove: pf.minMove },
    });

    emaSeries = chart.addSeries(LineSeries, {
      color: pal.ema,
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    });

    volumeSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
      priceScaleId: "",
      priceLineVisible: false,
      lastValueVisible: false,
    });
    volumeSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.82, bottom: 0.01 },
    });

    markersPlugin = createSeriesMarkers(candleSeries, []);

    chart.subscribeCrosshairMove((param) => {
      if (!param.time || typeof param.time !== "number") {
        const lastSec = sortedSecs[sortedSecs.length - 1];
        updateReadoutBar(lastSec ? candleMap.get(lastSec) : undefined);
        return;
      }
      const hit = candleMap.get(param.time);
      if (hit) updateReadoutBar(hit);
    });

    ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry || !chart) return;
      const w = Math.floor(entry.contentRect.width);
      const h = Math.floor(entry.contentRect.height);
      if (w > 40 && h > 40) {
        chart.applyOptions({ width: w, height: h });
      }
    });
    ro.observe(container);
    mountedKey = "";

    dragPillEl = document.createElement("div");
    dragPillEl.className = "lw-drag-pill mono";
    dragPillEl.hidden = true;
    container.appendChild(dragPillEl);

    const estPnlAt = (pos: OpenPositionWithMark, px: number): number => {
      const dir = pos.side === "LONG" ? 1 : -1;
      return dir * (px - pos.entryPrice) * pos.quantity;
    };

    const hitField = (y: number): "stopLoss" | "takeProfit" | null => {
      if (!currentOpenPos || !candleSeries) return null;
      const slY = currentOpenPos.stopLoss > 0 ? candleSeries.priceToCoordinate(currentOpenPos.stopLoss) : null;
      const tpY = currentOpenPos.takeProfit > 0 ? candleSeries.priceToCoordinate(currentOpenPos.takeProfit) : null;
      const dSl = slY !== null ? Math.abs(y - slY) : Infinity;
      const dTp = tpY !== null ? Math.abs(y - tpY) : Infinity;
      if (dSl <= 8 && dSl <= dTp) return "stopLoss";
      if (dTp <= 8) return "takeProfit";
      return null;
    };

    const onDown = (e: PointerEvent): void => {
      if (e.button !== 0 || !currentOpenPos || !candleSeries) return;
      const rect = container.getBoundingClientRect();
      const y = e.clientY - rect.top;
      const field = hitField(y);
      if (!field) return;
      dragField = field;
      dragStartPrice = field === "stopLoss" ? currentOpenPos.stopLoss : currentOpenPos.takeProfit;
      dragPrice = dragStartPrice;
      chart?.applyOptions({ handleScroll: false, handleScale: false });
      try {
        container.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      e.preventDefault();
      e.stopPropagation();
    };

    const onMove = (e: PointerEvent): void => {
      if (!candleSeries) return;
      const rect = container.getBoundingClientRect();
      const y = Math.max(4, Math.min(rect.height - 4, e.clientY - rect.top));
      if (!dragField) {
        container.style.cursor = hitField(y) ? "ns-resize" : "";
        return;
      }
      if (!currentOpenPos) return;
      const p = candleSeries.coordinateToPrice(y);
      if (p === null || !Number.isFinite(p) || p <= 0) return;
      dragPrice = Number(p);
      const line = dragField === "stopLoss" ? slPriceLine : tpPriceLine;
      line?.applyOptions({ price: dragPrice });
      if (dragPillEl) {
        const est = estPnlAt(currentOpenPos, dragPrice);
        const tag = dragField === "stopLoss" ? "SL" : "TP";
        dragPillEl.textContent = `${tag} → ${fmtPrice(dragPrice)} (Est. ${fmtMoney(est, true)} USDT)`;
        dragPillEl.className = `lw-drag-pill mono ${est >= 0 ? "ok" : "bad"}`;
        dragPillEl.style.top = `${Math.max(8, Math.min(rect.height - 32, y - 13)).toFixed(0)}px`;
        dragPillEl.hidden = false;
      }
    };

    const finishDrag = (e: PointerEvent, commit: boolean): void => {
      if (!dragField) return;
      const field = dragField;
      const finalPrice = dragPrice;
      const pos = currentOpenPos;
      dragField = null;
      chart?.applyOptions({ handleScroll: true, handleScale: true });
      container.style.cursor = "";
      if (dragPillEl) dragPillEl.hidden = true;
      try {
        if (container.hasPointerCapture(e.pointerId)) container.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      if (commit && pos && finalPrice > 0 && Math.abs(finalPrice - dragStartPrice) / (dragStartPrice || 1) > 1e-6) {
        dragCommitCb?.({
          symbol: currentSymbol,
          field,
          price: finalPrice,
          estPnlUsdt: estPnlAt(pos, finalPrice),
        });
      }
    };

    const onUp = (e: PointerEvent): void => finishDrag(e, true);
    const onCancel = (e: PointerEvent): void => finishDrag(e, false);

    container.addEventListener("pointerdown", onDown, true);
    container.addEventListener("pointermove", onMove);
    container.addEventListener("pointerup", onUp);
    container.addEventListener("pointercancel", onCancel);
    dragCleanup = () => {
      container.removeEventListener("pointerdown", onDown, true);
      container.removeEventListener("pointermove", onMove);
      container.removeEventListener("pointerup", onUp);
      container.removeEventListener("pointercancel", onCancel);
    };
  } else {
    chart!.applyOptions({
      layout: {
        background: { type: ColorType.Solid, color: pal.bg },
        textColor: pal.text,
      },
      grid: {
        vertLines: { color: pal.grid },
        horzLines: { color: pal.grid },
      },
      rightPriceScale: { borderColor: pal.border },
      timeScale: { borderColor: pal.border },
    });
  }

  candleMap = dedup;
  const ohlcData = sortedSecs.map((sec) => {
    const c = dedup.get(sec)!;
    return { time: sec as UTCTimestamp, open: c.o, high: c.h, low: c.l, close: c.c };
  });
  const volData = sortedSecs.map((sec) => {
    const c = dedup.get(sec)!;
    return {
      time: sec as UTCTimestamp,
      value: c.v,
      color: c.c >= c.o ? "rgba(78, 242, 184, 0.28)" : "rgba(255, 92, 124, 0.28)",
    };
  });

  const k = 2 / 21;
  let emaVal = dedup.get(sortedSecs[0]!)!.c;
  const emaData = sortedSecs.map((sec, idx) => {
    const c = dedup.get(sec)!.c;
    emaVal = idx === 0 ? c : c * k + emaVal * (1 - k);
    return { time: sec as UTCTimestamp, value: emaVal };
  });

  const pf = pricePrecision(ohlcData[ohlcData.length - 1]!.close);
  candleSeries!.applyOptions({
    upColor: pal.up,
    downColor: pal.down,
    wickUpColor: pal.up,
    wickDownColor: pal.down,
    priceFormat: { type: "price", precision: pf.precision, minMove: pf.minMove },
  });
  candleSeries!.setData(ohlcData);
  volumeSeries!.setData(volData);
  emaSeries!.setData(emaData);

  // Clear previous horizontal lines & redraw live position or desk levels (skip while dragging)
  if (!dragField) {
    for (const line of priceLines) {
      try {
        candleSeries!.removePriceLine(line);
      } catch {
        // ignore
      }
    }
    priceLines = [];
    slPriceLine = null;
    tpPriceLine = null;

    if (openPosition) {
      const pnlTag = `${fmtMoney(openPosition.unrealizedPnl, true)} USDT`;
      priceLines.push(
        candleSeries!.createPriceLine({
          price: openPosition.entryPrice,
          color: "#60a5fa",
          lineWidth: 2,
          lineStyle: LineStyle.Solid,
          axisLabelVisible: true,
          title: `ENTRY ${openPosition.side} ${openPosition.leverage}x · ${pnlTag}`,
        })
      );
      if (openPosition.stopLoss > 0) {
        slPriceLine = candleSeries!.createPriceLine({
          price: openPosition.stopLoss,
          color: "#ff5c7c",
          lineWidth: 2,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: openPosition.t1Hit ? "SL (BE)" : "STOP LOSS",
        });
        priceLines.push(slPriceLine);
      }
      if (openPosition.t1Price && openPosition.t1Price > 0) {
        priceLines.push(
          candleSeries!.createPriceLine({
            price: openPosition.t1Price,
            color: "#f5b749",
            lineWidth: 1,
            lineStyle: LineStyle.Dotted,
            axisLabelVisible: true,
            title: openPosition.t1Hit ? "T1 ✓" : "T1 (50%)",
          })
        );
      }
      if (openPosition.takeProfit > 0) {
        tpPriceLine = candleSeries!.createPriceLine({
          price: openPosition.takeProfit,
          color: "#4ef2b8",
          lineWidth: 2,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: "TP (T2)",
        });
        priceLines.push(tpPriceLine);
      }
      if (openPosition.liquidationPrice && openPosition.liquidationPrice > 0) {
        priceLines.push(
          candleSeries!.createPriceLine({
            price: openPosition.liquidationPrice,
            color: "#991b1b",
            lineWidth: 1,
            lineStyle: LineStyle.Dotted,
            axisLabelVisible: true,
            title: "LIQ",
          })
        );
      }
    } else if (deskReport) {
      if (deskReport.entry > 0) {
        priceLines.push(
          candleSeries!.createPriceLine({
            price: deskReport.entry,
            color: "#60a5fa",
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: `DESK ENTRY`,
          })
        );
      }
      if (deskReport.stopLoss > 0) {
        priceLines.push(
          candleSeries!.createPriceLine({
            price: deskReport.stopLoss,
            color: "#ff5c7c",
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: `DESK SL`,
          })
        );
      }
      if (deskReport.target1 > 0) {
        priceLines.push(
          candleSeries!.createPriceLine({
            price: deskReport.target1,
            color: "#f5b749",
            lineWidth: 1,
            lineStyle: LineStyle.Dotted,
            axisLabelVisible: true,
            title: `DESK T1`,
          })
        );
      }
      if (deskReport.target2 > 0) {
        priceLines.push(
          candleSeries!.createPriceLine({
            price: deskReport.target2,
            color: "#4ef2b8",
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: `DESK T2`,
          })
        );
      }
    }

    for (const po of pendingOrders) {
      if (po.symbol !== symbol || po.status !== "OPEN" || po.triggerPrice <= 0) continue;
      const prefix = po.orderType === "LIMIT" ? "LMT" : "STP";
      priceLines.push(
        candleSeries!.createPriceLine({
          price: po.triggerPrice,
          color: po.side === "LONG" ? "#38bdf8" : "#f5b749",
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: `${prefix} ${po.side}`,
        })
      );
    }
  }

  // Map historical trades & current entry to closest bar timestamp
  const firstSec = sortedSecs[0]!;
  const lastSec = sortedSecs[sortedSecs.length - 1]!;
  const stepSec = sortedSecs.length >= 2 ? sortedSecs[1]! - sortedSecs[0]! : 3600;
  const markers: Array<SeriesMarker<Time>> = [];

  const snapToBarSec = (ms: number): number | null => {
    const target = Math.floor(ms / 1000);
    if (target < firstSec || target > lastSec + stepSec) return null;
    let best = firstSec;
    for (const s of sortedSecs) {
      if (s <= target) best = s;
      else break;
    }
    return best;
  };

  for (const tr of recentTrades) {
    const barSec = snapToBarSec(tr.t);
    if (!barSec) continue;
    if (tr.kind === "entry") {
      const isLong = tr.side === "LONG";
      markers.push({
        time: barSec as UTCTimestamp,
        position: isLong ? "belowBar" : "aboveBar",
        color: "#60a5fa",
        shape: isLong ? "arrowUp" : "arrowDown",
        text: tr.side,
      });
    } else {
      const rTxt =
        typeof tr.rMultiple === "number" && Number.isFinite(tr.rMultiple)
          ? ` ${tr.rMultiple >= 0 ? "+" : ""}${tr.rMultiple.toFixed(1)}R`
          : "";
      markers.push({
        time: barSec as UTCTimestamp,
        position: "aboveBar",
        color: tr.win ? "#4ef2b8" : "#ff5c7c",
        shape: "circle",
        text: `${tr.win ? "WIN" : "EXIT"}${rTxt}`,
      });
    }
  }

  if (openPosition) {
    const barSec = snapToBarSec(openPosition.entryTime);
    if (barSec) {
      const isLong = openPosition.side === "LONG";
      markers.push({
        time: barSec as UTCTimestamp,
        position: isLong ? "belowBar" : "aboveBar",
        color: isLong ? "#4ef2b8" : "#ff5c7c",
        shape: isLong ? "arrowUp" : "arrowDown",
        text: `${openPosition.side} ${openPosition.leverage}x`,
      });
    }
  }

  markers.sort((a, b) => Number(a.time) - Number(b.time));
  markersPlugin?.setMarkers(markers);

  if (mountedKey !== seriesKey) {
    chart!.timeScale().fitContent();
    mountedKey = seriesKey;
  }

  updateReadoutBar(dedup.get(lastSec));
}
