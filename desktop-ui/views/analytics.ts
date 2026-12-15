import { esc, fmtMoney, fmtPct, shortSym } from "../format.ts";
import { t } from "../i18n.ts";
import { state } from "../state.ts";
import type {
  BacktestResponse,
  ClosedTrade,
  CloudSnapshot,
  MonteCarloResult,
  ShadowStrategySnapshot,
} from "../types.ts";

/* ───────────── Daily PnL calendar ───────────── */
interface Day {
  date: string;
  pnl: number;
  trades: number;
}

function collectDays(snap: CloudSnapshot): Map<string, Day> {
  const map = new Map<string, Day>();
  if (snap.dailyPnl && snap.dailyPnl.length) {
    for (const d of snap.dailyPnl) map.set(d.date, { date: d.date, pnl: d.pnl, trades: d.trades });
    return map;
  }
  for (const tr of snap.closedTrades) {
    const date = new Date(tr.exitTime).toISOString().slice(0, 10);
    const cur = map.get(date) ?? { date, pnl: 0, trades: 0 };
    cur.pnl += tr.netPnlUsdt;
    cur.trades += 1;
    map.set(date, cur);
  }
  return map;
}

export function buildPnlCalendarHtml(snap: CloudSnapshot): string {
  const days = collectDays(snap);
  const WEEKS = 13;
  const today = new Date();
  const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const dow = (new Date(todayUtc).getUTCDay() + 6) % 7; // Mon=0
  const start = todayUtc - ((WEEKS - 1) * 7 + dow) * 86400000;
  const maxAbs = Math.max(0.01, ...Array.from(days.values()).map((d) => Math.abs(d.pnl)));
  let total = 0;
  let green = 0;
  let red = 0;
  const cells: string[] = [];
  for (let w = 0; w < WEEKS; w++) {
    for (let d = 0; d < 7; d++) {
      const ts = start + (w * 7 + d) * 86400000;
      if (ts > todayUtc) {
        cells.push(`<div class="cal-cell cal-future"></div>`);
        continue;
      }
      const date = new Date(ts).toISOString().slice(0, 10);
      const rec = days.get(date);
      const pnl = rec?.pnl ?? 0;
      const trades = rec?.trades ?? 0;
      total += pnl;
      let style = "";
      let cls = "cal-cell";
      if (trades > 0) {
        const a = 0.22 + 0.78 * Math.min(1, Math.abs(pnl) / maxAbs);
        if (pnl >= 0) {
          green++;
          style = `background:rgb(46 204 150 / ${a.toFixed(2)})`;
        } else {
          red++;
          style = `background:rgb(240 90 100 / ${a.toFixed(2)})`;
        }
      }
      if (ts === todayUtc) cls += " cal-today";
      const tip = `<b>${date}</b><br>PnL: <b class="${pnl >= 0 ? "text-ok" : "text-bad"}">${fmtMoney(pnl, true)} USDT</b><br>${trades} trade${trades === 1 ? "" : "s"}`;
      cells.push(`<div class="${cls}" style="${style}" data-tip="${esc(tip)}"></div>`);
    }
  }
  return `
    <div class="card" id="pnlCalendarCard" style="margin-bottom:14px;">
      <div class="card-header">
        <div class="card-title">${esc(t("cal.title"))}</div>
        <span class="badge mono money-val">${green}🟢 ${red}🔴 · ${fmtMoney(total, true)} USDT</span>
      </div>
      <div class="cal-grid">${cells.join("")}</div>
      <div class="cal-scale text-muted"><span>${esc(t("cal.loss"))}</span><i class="cal-r"></i><i class="cal-n"></i><i class="cal-g"></i><span>${esc(t("cal.profit"))}</span> ${esc(t("cal.weeks", { weeks: WEEKS }))}</div>
    </div>`;
}

export function patchPnlCalendar(snap: CloudSnapshot): void {
  const el = document.getElementById("pnlCalendarCard");
  if (!el) return;
  const html = buildPnlCalendarHtml(snap);
  const key = String(snap.closedTrades.length) + ":" + (snap.dailyPnl?.length ?? 0) + ":" + new Date().getUTCDate();
  if (el.dataset.key === key) return;
  const tmp = document.createElement("div");
  tmp.innerHTML = html;
  const next = tmp.firstElementChild as HTMLElement;
  next.dataset.key = key;
  el.replaceWith(next);
}

/* ───────────── What-if simulator ───────────── */
interface SimResult {
  actual: number[];
  sim: number[];
  simReturnPct: number;
  projected30Pct: number;
  worstDdPct: number;
  actualDdPct: number;
  trades: number;
  spanDays: number;
}

function ddOf(curve: number[]): number {
  let peak = curve[0] ?? 0;
  let worst = 0;
  for (const v of curve) {
    peak = Math.max(peak, v);
    if (peak > 0) worst = Math.max(worst, ((peak - v) / peak) * 100);
  }
  return worst;
}

export function simulate(snap: CloudSnapshot, riskPct: number, lev: number): SimResult | null {
  const trades: ClosedTrade[] = snap.closedTrades.slice().sort((a, b) => a.exitTime - b.exitTime);
  if (trades.length < 2) return null;
  const cap = snap.config.risk.initialCapital;
  const actual = [cap];
  const sim = [cap];
  let a = cap;
  let s = cap;
  for (const tr of trades) {
    a += tr.netPnlUsdt;
    actual.push(a);
    const entry = tr.entryPrice || 1;
    const stopDist = tr.stopLoss > 0 ? Math.max(0.0015, Math.abs(entry - tr.stopLoss) / entry) : 0.01;
    const notionalFrac = Math.min(riskPct / 100 / stopDist, lev);
    s = Math.max(0, s * (1 + notionalFrac * stopDist * tr.rMultiple));
    sim.push(s);
  }
  const spanDays = Math.max(
    1,
    (trades[trades.length - 1]!.exitTime - trades[0]!.exitTime) / 86400000
  );
  const ret = s / cap - 1;
  const proj = Math.pow(Math.max(0.0001, 1 + ret), 30 / Math.max(spanDays, 3)) - 1;
  return {
    actual,
    sim,
    simReturnPct: ret * 100,
    projected30Pct: Math.max(-99, Math.min(proj * 100, 9999)),
    worstDdPct: ddOf(sim),
    actualDdPct: ddOf(actual),
    trades: trades.length,
    spanDays,
  };
}

function curveSvg(r: SimResult): string {
  const W = 640;
  const H = 230;
  const all = [...r.actual, ...r.sim];
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const span = hi - lo || 1;
  const n = r.sim.length;
  const pt = (arr: number[], i: number): string =>
    `${(10 + (i / (n - 1)) * (W - 20)).toFixed(1)},${(12 + (1 - (arr[i]! - lo) / span) * (H - 24)).toFixed(1)}`;
  const path = (arr: number[]): string => arr.map((_, i) => (i ? "L" : "M") + pt(arr, i)).join(" ");
  const base = 12 + (1 - (r.actual[0]! - lo) / span) * (H - 24);
  const area = `${path(r.sim)} L${(W - 10).toFixed(1)},${H - 8} L10,${H - 8} Z`;
  return `<svg viewBox="0 0 ${W} ${H}" class="sim-svg" id="simSvg">
    <defs><linearGradient id="simFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7aa2ff" stop-opacity="0.28"/><stop offset="1" stop-color="#7aa2ff" stop-opacity="0"/></linearGradient></defs>
    <line x1="10" x2="${W - 10}" y1="${base.toFixed(1)}" y2="${base.toFixed(1)}" class="cg-grid" stroke-dasharray="3 4"/>
    <path d="${area}" fill="url(#simFill)"/>
    <path d="${path(r.actual)}" fill="none" stroke="#a3a3a3" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="${path(r.sim)}" fill="none" stroke="#7aa2ff" stroke-width="2.4" stroke-linejoin="round" class="sim-line"/>
    <text x="12" y="12" class="cg-axis">${fmtMoney(hi)}</text>
    <text x="12" y="${H - 1}" class="cg-axis">${fmtMoney(lo)}</text>
  </svg>`;
}

/* ───────────── Live Historical Backtest SVG ───────────── */
function backtestCurveSvg(res: BacktestResponse): string {
  const pts = res.equityCurve;
  if (!pts || pts.length < 2) {
    return `<div class="candle-loading text-muted">${esc(t("bt.idle"))}</div>`;
  }
  const W = 720;
  const H = 220;
  const vals = pts.map((p) => p.equity);
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const span = hi - lo || 1;
  const n = vals.length;
  const xy = (i: number): string =>
    `${(12 + (i / (n - 1)) * (W - 24)).toFixed(1)},${(14 + (1 - (vals[i]! - lo) / span) * (H - 28)).toFixed(1)}`;
  const d = vals.map((_, i) => (i ? "L" : "M") + xy(i)).join(" ");
  const capY = 14 + (1 - (res.metrics.initialCapital - lo) / span) * (H - 28);
  const positive = res.metrics.netReturnPct >= 0;
  const col = positive ? "#7fe3c4" : "#f08a8f";
  const area = `${d} L${(W - 12).toFixed(1)},${H - 10} L12,${H - 10} Z`;
  return `
    <svg viewBox="0 0 ${W} ${H}" class="sim-svg">
      <defs>
        <linearGradient id="btFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="${col}" stop-opacity="0.28"/>
          <stop offset="1" stop-color="${col}" stop-opacity="0"/>
        </linearGradient>
      </defs>
      <line x1="12" x2="${W - 12}" y1="${Math.min(H - 14, Math.max(14, capY)).toFixed(1)}" y2="${Math.min(H - 14, Math.max(14, capY)).toFixed(1)}" class="cg-grid" stroke-dasharray="3 4"/>
      <path d="${area}" fill="url(#btFill)"/>
      <path d="${d}" fill="none" stroke="${col}" stroke-width="2.4" stroke-linejoin="round" class="sim-line"/>
      <text x="14" y="13" class="cg-axis">${fmtMoney(hi)}</text>
      <text x="14" y="${H - 3}" class="cg-axis">${fmtMoney(lo)}</text>
    </svg>`;
}

function buildBacktestCardHtml(snap: CloudSnapshot): string {
  const strategies = snap.strategies ?? [];
  const syms = snap.config.symbols.length
    ? snap.config.symbols
    : ["BTC_USDT", "ETH_USDT", "SOL_USDT", "XAU_USDT", "NAS100_USDT", "SPX500_USDT"];
  const activeStrat = state.btStrategy || snap.config.strategyName;
  const activeSym = syms.includes(state.btSymbol) ? state.btSymbol : syms[0]!;

  const stratOpts = strategies
    .map(
      (s) =>
        `<option value="${esc(s.name)}" ${s.name === activeStrat ? "selected" : ""}>${esc(s.name)}</option>`
    )
    .join("");
  const symOpts = syms
    .map(
      (s) =>
        `<option value="${esc(s)}" ${s === activeSym ? "selected" : ""}>${esc(shortSym(s))}</option>`
    )
    .join("");

  const cell = (label: string, val: string, cls = ""): string =>
    `<div class="sim-stat"><div class="label-sm">${esc(label)}</div><div class="mono sim-val ${cls}">${esc(val)}</div></div>`;

  let outHtml = `<div class="candle-loading text-muted">${esc(t("bt.idle"))}</div>`;
  if (state.btLoading) {
    outHtml = `<div class="candle-loading"><span class="spinner"></span> ${esc(t("bt.running"))}</div>`;
  } else if (state.btError) {
    outHtml = `<div class="candle-loading text-bad">${esc(state.btError)}</div>`;
  } else if (state.btResult) {
    const r = state.btResult;
    const m = r.metrics;
    const bhStr =
      m.buyAndHoldReturnPct !== undefined ? fmtPct(m.buyAndHoldReturnPct) : "—";
    const sortino = m.sortinoRatio ?? 0;
    const sharpe = m.sharpeRatio ?? 0;
    const calmar = m.calmarRatio ?? 0;
    const expR = m.expectancyR ?? 0;
    const checklistHtml =
      m.qualityChecklist && m.qualityChecklist.length
        ? `<div class="bt-quality-box">
            <div class="label-sm" style="margin-bottom:8px;">${esc(t("bt.qualityTitle"))}</div>
            <div class="bt-quality-grid">
              ${m.qualityChecklist
                .map((q) => {
                  const bCls =
                    q.status === "pass"
                      ? "badge-ok"
                      : q.status === "warn"
                      ? "badge-warn"
                      : "badge-bad";
                  const icon = q.status === "pass" ? "✓" : q.status === "warn" ? "!" : "✕";
                  return `
                    <div class="bt-q-item ${esc(q.status)}">
                      <span class="badge ${bCls}">${icon} ${esc(q.status.toUpperCase())}</span>
                      <div style="min-width:0;">
                        <div style="font-size:12px;font-weight:600;">${esc(q.label)}</div>
                        <div class="mono text-muted" style="font-size:11px;">${esc(q.detail)}</div>
                      </div>
                    </div>`;
                })
                .join("")}
            </div>
          </div>`
        : "";

    outHtml = `
      <div class="sim-chart">${backtestCurveSvg(r)}</div>
      <div class="sim-stats">
        ${cell(t("bt.ret"), fmtPct(m.netReturnPct), m.netReturnPct >= 0 ? "text-ok" : "text-bad")}
        ${cell(t("bt.wr"), `${m.winRatePct.toFixed(1)}%`, m.winRatePct >= 45 ? "text-ok" : "")}
        ${cell(t("bt.pf"), m.profitFactor.toFixed(2), m.profitFactor >= 1.2 ? "text-ok" : "")}
        ${cell(t("bt.dd"), `-${m.maxDrawdownPct.toFixed(2)}%`, m.maxDrawdownPct >= snap.config.risk.maxDrawdownKillPct ? "text-bad" : "text-warn")}
        ${cell(t("bt.trades"), `${m.tradeCount}`)}
        ${cell(t("bt.sortino"), sortino.toFixed(2), sortino >= 1.2 ? "text-ok" : sortino < 0 ? "text-bad" : "")}
        ${cell(t("bt.sharpe"), sharpe.toFixed(2), sharpe >= 1.0 ? "text-ok" : sharpe < 0 ? "text-bad" : "")}
        ${cell(t("bt.calmar"), calmar.toFixed(2), calmar >= 1.0 ? "text-ok" : "")}
        ${cell(t("bt.expR"), `${expR >= 0 ? "+" : ""}${expR.toFixed(2)}R`, expR >= 0 ? "text-ok" : "text-bad")}
      </div>
      ${checklistHtml}
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-top:12px;">
        <span class="mono text-muted" style="font-size:11.5px;">${esc(t("bt.bh", { sym: shortSym(r.symbol), ret: bhStr, iv: r.interval }))}</span>
        ${
          r.strategyName !== snap.config.strategyName
            ? `<button class="btn btn-ok btn-sm" data-action="applyBtStrategy">${esc(t("bt.applyStrat"))}</button>`
            : ""
        }
      </div>`;
  }

  return `
    <div class="card" id="btCard" style="margin-top:14px;">
      <div class="card-header">
        <div>
          <div class="card-title">${esc(t("bt.title"))}</div>
          <div class="text-muted" style="font-size:12px;margin-top:2px;">${esc(t("bt.desc"))}</div>
        </div>
        <span class="badge badge-ok">${esc(t("bt.badge"))}</span>
      </div>
      <div class="bt-controls-row">
        <div class="field">
          <label for="btStrategy">${esc(t("bt.strategy"))}</label>
          <select id="btStrategy" class="select mono">${stratOpts}</select>
        </div>
        <div class="field">
          <label for="btSymbol">${esc(t("bt.symbol"))}</label>
          <select id="btSymbol" class="select mono">${symOpts}</select>
        </div>
        <div class="field">
          <label>${esc(t("bt.lookback"))}</label>
          <div class="feed-filters" style="height:36px;align-items:center;">
            <button type="button" class="filter-chip ${state.btDays === 30 ? "active" : ""}" data-bt-days="30">30D</button>
            <button type="button" class="filter-chip ${state.btDays === 90 ? "active" : ""}" data-bt-days="90">90D</button>
          </div>
        </div>
        <button class="btn btn-primary" style="height:36px;" data-action="runBacktest" ${state.btLoading ? "disabled" : ""}>
          ${state.btLoading ? `<span class="spinner"></span> ${esc(t("bt.running"))}` : esc(t("bt.run"))}
        </button>
      </div>
      <div id="btOutput" style="margin-top:14px;">${outHtml}</div>
    </div>
  `;
}

function buildCompareCardHtml(snap: CloudSnapshot): string {
  const days = state.compareDays;
  let bodyHtml = `<div class="candle-loading text-muted" style="min-height:110px;">${esc(t("cmp.idle"))}</div>`;
  if (state.compareLoading) {
    bodyHtml = `<div class="candle-loading" style="min-height:110px;"><span class="spinner"></span> ${esc(t("cmp.running"))}</div>`;
  } else if (state.compareError) {
    bodyHtml = `<div class="candle-loading text-bad" style="min-height:110px;">${esc(state.compareError)}</div>`;
  } else if (state.compareResult) {
    const res = state.compareResult;
    const rowsHtml = res.rows
      .map((row, idx) => {
        const isTop = idx === 0;
        const isCurrent = row.strategyName === snap.config.strategyName;
        const rankBadge = `<span class="badge ${isTop ? "badge-ok" : ""} mono">#${idx + 1}</span>`;
        const applyBtn = isCurrent
          ? `<span class="badge badge-ok">${esc(t("common.apply"))} ✓</span>`
          : `<button class="btn btn-sm btn-primary" data-apply-strategy="${esc(row.strategyName)}">${esc(t("cmp.apply"))}</button>`;
        return `
          <tr>
            <td>${rankBadge}</td>
            <td>
              <div class="mono" style="font-weight:600;">${esc(row.strategyName)}</div>
              <div class="text-faint" style="font-size:10.5px;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(row.description)}">${esc(row.description)}</div>
            </td>
            <td class="mono text-muted">${esc(row.timeframe)}</td>
            <td class="mono ${row.netReturnPct >= 0 ? "text-ok" : "text-bad"}" style="font-weight:600;">${fmtPct(row.netReturnPct)}</td>
            <td class="mono text-warn">-${row.maxDrawdownPct.toFixed(1)}%</td>
            <td class="mono ${row.profitFactor >= 1.2 ? "text-ok" : ""}">${row.profitFactor.toFixed(2)}</td>
            <td class="mono">${row.sharpeRatio.toFixed(2)}</td>
            <td class="mono ${row.sortinoRatio >= 1.2 ? "text-ok" : ""}">${row.sortinoRatio.toFixed(2)}</td>
            <td class="mono ${row.expectancyR >= 0 ? "text-ok" : "text-bad"}">${row.expectancyR >= 0 ? "+" : ""}${row.expectancyR.toFixed(2)}R</td>
            <td class="mono">${row.tradeCount}</td>
            <td>${applyBtn}</td>
          </tr>`;
      })
      .join("");

    bodyHtml = `
      <div class="text-muted mono" style="font-size:11px;margin-bottom:8px;">
        ${esc(t("cmp.meta", { count: res.symbols.length, days: res.days }))} · ${res.symbols.map(shortSym).join(", ")}
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>${esc(t("cmp.rank"))}</th>
              <th>${esc(t("cmp.strategy"))}</th>
              <th>${esc(t("cmp.tf"))}</th>
              <th>${esc(t("cmp.ret"))}</th>
              <th>${esc(t("cmp.dd"))}</th>
              <th>${esc(t("cmp.pf"))}</th>
              <th>${esc(t("cmp.sharpe"))}</th>
              <th>${esc(t("cmp.sortino"))}</th>
              <th>${esc(t("cmp.expR"))}</th>
              <th>${esc(t("cmp.trades"))}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>`;
  }

  return `
    <div class="card" id="compareStrategiesCard" style="margin-top:14px;">
      <div class="card-header" style="margin-bottom:10px;">
        <div>
          <div class="card-title">${esc(t("cmp.title"))}</div>
          <div class="text-muted" style="font-size:12px;margin-top:2px;">${esc(t("cmp.desc"))}</div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <div class="feed-filters">
            <button type="button" class="filter-chip ${days === 30 ? "active" : ""}" data-compare-days="30">30D</button>
            <button type="button" class="filter-chip ${days === 90 ? "active" : ""}" data-compare-days="90">90D</button>
          </div>
          <button class="btn btn-primary btn-sm" data-action="runCompareStrategies" ${state.compareLoading ? "disabled" : ""}>
            ${state.compareLoading ? `<span class="spinner"></span> ${esc(t("cmp.running"))}` : esc(t("cmp.run"))}
          </button>
          <button class="btn btn-sm" data-action="autoOptimizeSymbols" ${state.optLoading ? "disabled" : ""}>
            ${state.optLoading ? `<span class="spinner"></span> ${esc(t("cmp.autoOptRunning"))}` : esc(t("cmp.autoOpt"))}
          </button>
        </div>
      </div>
      ${buildAutoOptimizeBoxHtml()}
      ${bodyHtml}
    </div>`;
}

function buildAutoOptimizeBoxHtml(): string {
  if (state.optLoading) {
    return `<div class="candle-loading" style="min-height:60px;margin-bottom:10px;"><span class="spinner"></span> ${esc(t("cmp.autoOptRunning"))}</div>`;
  }
  if (state.optError) {
    return `<div class="text-bad mono" style="font-size:11.5px;margin-bottom:10px;">${esc(state.optError)}</div>`;
  }
  const opt = state.optResult;
  if (!opt || opt.recommendations.length === 0) return "";
  const cards = opt.recommendations
    .map(
      (r) => `
      <div class="opt-chip">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
          <span class="brand" style="font-weight:700;">${esc(shortSym(r.symbol))}</span>
          <span class="mono ${r.netReturnPct >= 0 ? "text-ok" : "text-bad"}" style="font-weight:600;font-size:11.5px;">${fmtPct(r.netReturnPct)}</span>
        </div>
        <div class="mono" style="font-size:11px;color:var(--color-fg);">${esc(r.bestStrategy)}</div>
        <div class="mono text-faint" style="font-size:10px;">Sortino ${r.sortinoRatio.toFixed(2)} · WR ${r.winRatePct.toFixed(0)}%</div>
      </div>`
    )
    .join("");
  return `
    <div class="opt-box">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
        <span class="label-sm">${esc(t("cmp.autoOpt"))} (${opt.days}D)</span>
        <button class="btn btn-ok btn-sm" data-action="applyAutoOptimize" ${state.optLoading ? "disabled" : ""}>
          ${esc(t("cmp.applyAll", { count: opt.recommendations.length }))}
        </button>
      </div>
      <div class="opt-grid">${cards}</div>
    </div>`;
}

function mcFanSvg(mc: MonteCarloResult): string {
  const { p5, median, p95 } = mc.percentileCurves;
  const n = Math.min(p5.length, median.length, p95.length);
  if (n < 2) return "";
  const W = 680;
  const H = 200;
  const all = [...p5, ...p95];
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const span = hi - lo || 1;
  const x = (i: number): number => 12 + (i / (n - 1)) * (W - 24);
  const y = (v: number): number => 12 + (1 - (v - lo) / span) * (H - 24);
  const line = (arr: number[]): string =>
    arr
      .slice(0, n)
      .map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`)
      .join(" ");
  const bandPts =
    p95
      .slice(0, n)
      .map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`)
      .join(" ") +
    " " +
    p5
      .slice(0, n)
      .map((v, i) => `L${x(n - 1 - i).toFixed(1)},${y(p5[n - 1 - i]!).toFixed(1)}`)
      .reverse()
      .join(" ") +
    " Z";
  const capY = y(mc.initialCapital);
  return `
    <svg viewBox="0 0 ${W} ${H}" class="sim-svg">
      <line x1="12" x2="${W - 12}" y1="${Math.min(H - 12, Math.max(12, capY)).toFixed(1)}" y2="${Math.min(H - 12, Math.max(12, capY)).toFixed(1)}" class="cg-grid" stroke-dasharray="3 4"/>
      <path d="${bandPts}" fill="rgba(122, 162, 255, 0.16)"/>
      <path d="${line(p5)}" fill="none" stroke="#f08a8f" stroke-width="1.5" stroke-dasharray="4 3"/>
      <path d="${line(p95)}" fill="none" stroke="#7fe3c4" stroke-width="1.5" stroke-dasharray="4 3"/>
      <path d="${line(median)}" fill="none" stroke="#7aa2ff" stroke-width="2.4" class="sim-line"/>
      <text x="14" y="13" class="cg-axis">${fmtMoney(hi)}</text>
      <text x="14" y="${H - 3}" class="cg-axis">${fmtMoney(lo)}</text>
    </svg>`;
}

function buildMonteCarloCardHtml(snap: CloudSnapshot): string {
  const cell = (label: string, val: string, cls = ""): string =>
    `<div class="sim-stat"><div class="label-sm">${esc(label)}</div><div class="mono sim-val ${cls}">${esc(val)}</div></div>`;
  let bodyHtml = `<div class="candle-loading text-muted" style="min-height:95px;">${esc(t("mc.idle"))}</div>`;
  if (state.mcLoading) {
    bodyHtml = `<div class="candle-loading" style="min-height:95px;"><span class="spinner"></span> ${esc(t("mc.running"))}</div>`;
  } else if (state.mcError) {
    bodyHtml = `<div class="candle-loading text-bad" style="min-height:95px;">${esc(state.mcError)}</div>`;
  } else if (state.mcResult) {
    const { monteCarlo: mc, walkForward: wf, source } = state.mcResult;
    const wfHtml = wf
      ? `<div class="wf-box">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
            <span class="label-sm">${esc(t("mc.wfTitle"))}</span>
            <span class="badge ${wf.verdict === "PASS" ? "badge-ok" : wf.verdict === "WARN" ? "badge-warn" : "badge-bad"}">${wf.verdict} · ${esc(t("mc.wfRatio"))} ${(wf.robustnessRatio * 100).toFixed(0)}%</span>
          </div>
          <div class="sim-stats" style="margin-top:0;">
            ${cell(t("mc.wfIs"), `${fmtPct(wf.inSample.netReturnPct)} · SR ${(wf.inSample.sharpeRatio ?? 0).toFixed(2)}`, wf.inSample.netReturnPct >= 0 ? "text-ok" : "text-bad")}
            ${cell(t("mc.wfOos"), `${fmtPct(wf.outOfSample.netReturnPct)} · SR ${(wf.outOfSample.sharpeRatio ?? 0).toFixed(2)}`, wf.outOfSample.netReturnPct >= 0 ? "text-ok" : "text-bad")}
          </div>
        </div>`
      : "";
    bodyHtml = `
      <div class="sim-chart">${mcFanSvg(mc)}</div>
      <div class="sim-stats">
        ${cell(t("mc.p5"), fmtPct(mc.p5ReturnPct), mc.p5ReturnPct >= 0 ? "text-ok" : "text-bad")}
        ${cell(t("mc.median"), fmtPct(mc.medianReturnPct), mc.medianReturnPct >= 0 ? "text-ok" : "text-bad")}
        ${cell(t("mc.p95"), fmtPct(mc.p95ReturnPct), "text-ok")}
        ${cell(t("mc.p95Dd"), `-${mc.p95MaxDdPct.toFixed(1)}%`, mc.p95MaxDdPct >= snap.config.risk.maxDrawdownKillPct ? "text-bad" : "text-warn")}
        ${cell(t("mc.probWin"), `${mc.probPositivePct.toFixed(1)}%`, mc.probPositivePct >= 55 ? "text-ok" : "")}
        ${cell(t("mc.probKill"), `${mc.probKillSwitchPct.toFixed(1)}%`, mc.probKillSwitchPct >= 10 ? "text-bad" : "text-ok")}
      </div>
      <div class="mono text-faint" style="font-size:10.5px;margin-top:8px;">Source: ${esc(source.toUpperCase())} · ${mc.runs} runs · ${mc.sampleSize} trades</div>
      ${wfHtml}`;
  }

  return `
    <div class="card" id="monteCarloCard" style="margin-top:14px;">
      <div class="card-header" style="margin-bottom:10px;">
        <div class="card-title">${esc(t("mc.title"))}</div>
        <button class="btn btn-primary btn-sm" data-action="runMonteCarlo" ${state.mcLoading ? "disabled" : ""}>
          ${state.mcLoading ? `<span class="spinner"></span> ${esc(t("mc.running"))}` : esc(t("mc.run"))}
        </button>
      </div>
      ${bodyHtml}
    </div>`;
}

function buildCorrelationCardHtml(): string {
  let bodyHtml = `<div class="candle-loading text-muted" style="min-height:95px;">${esc(t("corr.idle"))}</div>`;
  if (state.corrLoading) {
    bodyHtml = `<div class="candle-loading" style="min-height:95px;"><span class="spinner"></span> ${esc(t("corr.idle"))}</div>`;
  } else if (state.corrError) {
    bodyHtml = `<div class="candle-loading text-bad" style="min-height:95px;">${esc(state.corrError)}</div>`;
  } else if (state.corrResult && state.corrResult.symbols.length > 0) {
    const { symbols, matrix, highPairs, barsUsed } = state.corrResult;
    const headCols = symbols.map((s) => `<th>${esc(shortSym(s))}</th>`).join("");
    const rows = symbols
      .map((rowSym, i) => {
        const cells = symbols
          .map((_, j) => {
            const v = matrix[i]?.[j] ?? 0;
            const abs = Math.abs(v);
            const alpha = (0.12 + 0.55 * abs).toFixed(2);
            const bg =
              i === j
                ? "rgb(var(--tint) / 0.1)"
                : v >= 0
                ? `rgb(46 204 150 / ${alpha})`
                : `rgb(240 90 100 / ${alpha})`;
            return `<td class="corr-cell mono" style="background:${bg}">${v.toFixed(2)}</td>`;
          })
          .join("");
        return `<tr><th class="mono" style="text-align:left;">${esc(shortSym(rowSym))}</th>${cells}</tr>`;
      })
      .join("");

    const pairBadges = highPairs.length
      ? highPairs
          .map(
            (p) =>
              `<span class="badge badge-warn mono">${esc(shortSym(p.a))} ↔ ${esc(shortSym(p.b))} (${p.corr.toFixed(2)})</span>`
          )
          .join("")
      : `<span class="text-muted" style="font-size:11.5px;">${esc(t("corr.noHighPairs"))}</span>`;

    bodyHtml = `
      <div class="table-wrap">
        <table class="data-table corr-table">
          <thead><tr><th></th>${headCols}</tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:10px;">
        <span class="label-sm">${esc(t("corr.highPairs"))}</span>
        ${pairBadges}
        <span class="mono text-faint" style="margin-left:auto;font-size:10.5px;">${barsUsed} bars (1h)</span>
      </div>`;
  }

  return `
    <div class="card" id="correlationCard" style="margin-top:14px;">
      <div class="card-header" style="margin-bottom:10px;">
        <div class="card-title">${esc(t("corr.title"))}</div>
        <button class="btn btn-sm" data-action="loadCorrelation" ${state.corrLoading ? "disabled" : ""}>
          ${state.corrLoading ? `<span class="spinner"></span>` : `↻ ${esc(t("corr.refresh"))}`}
        </button>
      </div>
      ${bodyHtml}
    </div>`;
}

export function patchMonteCarloCard(snap: CloudSnapshot): void {
  const card = document.getElementById("monteCarloCard");
  if (!card) return;
  const tmp = document.createElement("div");
  tmp.innerHTML = buildMonteCarloCardHtml(snap);
  if (tmp.firstElementChild) card.replaceWith(tmp.firstElementChild);
}

export function patchCorrelationCard(): void {
  const card = document.getElementById("correlationCard");
  if (!card) return;
  const tmp = document.createElement("div");
  tmp.innerHTML = buildCorrelationCardHtml();
  if (tmp.firstElementChild) card.replaceWith(tmp.firstElementChild);
}

export function patchCompareCard(snap: CloudSnapshot): void {
  const card = document.getElementById("compareStrategiesCard");
  if (!card) return;
  const tmp = document.createElement("div");
  tmp.innerHTML = buildCompareCardHtml(snap);
  if (tmp.firstElementChild) card.replaceWith(tmp.firstElementChild);
}

export function renderSimulatorHtml(snap: CloudSnapshot): string {
  const risk = Math.min(3, Math.max(0.2, snap.config.risk.riskPerTradePct));
  const lev = Math.min(5, Math.max(1, snap.config.risk.maxLeverage));
  return `
    <div id="simRoot" class="sim-grid">
      <div class="card">
        <div class="card-header"><div class="card-title">${esc(t("sim.title"))}</div><span class="badge badge-ok">${esc(t("sim.badge"))}</span></div>
        <div class="text-muted" style="font-size:12px;line-height:1.5;margin-bottom:14px;">
          ${esc(t("sim.desc"))}
        </div>
        <div class="field">
          <label for="simRisk">${esc(t("sim.riskLabel"))} <b id="simRiskVal" class="mono">${risk.toFixed(1)}%</b></label>
          <input id="simRisk" class="range" type="range" min="0.2" max="3" step="0.1" value="${risk}" />
        </div>
        <div class="field" style="margin-top:12px;">
          <label for="simLev">${esc(t("sim.levLabel"))} <b id="simLevVal" class="mono">${lev}x</b></label>
          <input id="simLev" class="range" type="range" min="1" max="5" step="1" value="${lev}" />
        </div>
        <div class="btn-row" style="margin-top:16px;">
          <button class="btn btn-primary" data-action="applySim">${esc(t("sim.apply"))}</button>
          <button class="btn" data-action="resetSim">${esc(t("sim.reset"))}</button>
        </div>
        <div class="text-faint" style="font-size:11px;margin-top:10px;">${esc(t("sim.current", { risk: snap.config.risk.riskPerTradePct, lev: snap.config.risk.maxLeverage }))}</div>
      </div>
      <div class="card">
        <div class="card-header"><div class="card-title">${esc(t("sim.chartTitle"))}</div>
          <span class="sim-legend"><i style="background:#7aa2ff"></i>${esc(t("sim.legendSim"))} <i style="background:#a3a3a3"></i>${esc(t("sim.legendReal"))}</span></div>
        <div id="simChart" class="sim-chart"></div>
        <div id="simStats" class="sim-stats"></div>
      </div>
    </div>
    ${buildBacktestCardHtml(snap)}
    ${buildShadowArenaCardHtml(snap)}
    ${buildCompareCardHtml(snap)}
    ${buildMonteCarloCardHtml(snap)}
    ${buildCorrelationCardHtml()}`;
}

function buildShadowArenaCardHtml(snap: CloudSnapshot): string {
  const shadows: ShadowStrategySnapshot[] = snap.shadowArena ?? [];
  const activeStrat = snap.config.strategyName;

  const cardsHtml =
    shadows.length === 0
      ? `<div class="feed-empty" style="padding:14px 8px;">${esc(t("shadow.desc"))}</div>`
      : `<div class="shadow-grid">
          ${shadows
            .map((s) => {
              const isCurrent = s.strategyName === activeStrat;
              return `
                <div class="shadow-card ${isCurrent ? "is-active" : ""}">
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;">
                    <span class="mono" style="font-weight:700;font-size:12.5px;">${esc(s.strategyName)}</span>
                    <span class="badge mono">${esc(t("shadow.openPos", { n: s.openPositionsCount }))}</span>
                  </div>
                  <div class="terminal-kv-grid mono">
                    <div><span>Return</span><b class="${s.netReturnPct >= 0 ? "text-ok" : "text-bad"}">${fmtPct(s.netReturnPct)}</b></div>
                    <div><span>Win Rate</span><b>${s.winRatePct.toFixed(0)}% (${s.tradeCount})</b></div>
                    <div><span>Equity</span><b>${fmtMoney(s.equity)}</b></div>
                    <div><span>Max DD</span><b class="text-bad">-${s.maxDrawdownPct.toFixed(2)}%</b></div>
                  </div>
                  <button type="button" class="btn btn-sm ${isCurrent ? "" : "btn-primary"}" style="width:100%;margin-top:8px;" data-promote-shadow="${esc(s.strategyName)}" ${isCurrent ? "disabled" : ""}>
                    ${isCurrent ? "ACTIVE" : esc(t("shadow.promote"))}
                  </button>
                </div>`;
            })
            .join("")}
        </div>`;

  return `
    <div class="card" id="shadowArenaCard" style="margin-top:14px;">
      <div class="card-header">
        <div>
          <div class="card-title">${esc(t("shadow.title"))}</div>
          <div class="text-muted" style="font-size:11.5px;margin-top:2px;">${esc(t("shadow.desc"))}</div>
        </div>
        <span class="badge badge-ok mono">${shadows.length} live</span>
      </div>
      ${cardsHtml}
    </div>`;
}

export function patchSimulator(snap: CloudSnapshot): boolean {
  const riskEl = document.getElementById("simRisk") as HTMLInputElement | null;
  const levEl = document.getElementById("simLev") as HTMLInputElement | null;
  const chart = document.getElementById("simChart");
  const stats = document.getElementById("simStats");
  if (!riskEl || !levEl || !chart || !stats) return false;
  const risk = Number(riskEl.value);
  const lev = Number(levEl.value);
  const rv = document.getElementById("simRiskVal");
  const lv = document.getElementById("simLevVal");
  if (rv) rv.textContent = `${risk.toFixed(1)}%`;
  if (lv) lv.textContent = `${lev}x`;
  const res = simulate(snap, risk, lev);
  if (!res) {
    chart.innerHTML = `<div class="candle-loading text-muted">${esc(t("sim.needTrades"))}</div>`;
    stats.innerHTML = "";
    return true;
  }
  chart.innerHTML = curveSvg(res);
  const cell = (label: string, val: string, cls = ""): string =>
    `<div class="sim-stat"><div class="label-sm">${esc(label)}</div><div class="mono sim-val money-val ${cls}">${esc(val)}</div></div>`;
  const dangerDd = res.worstDdPct >= snap.config.risk.maxDrawdownKillPct;
  stats.innerHTML =
    cell(t("sim.ret"), fmtPct(res.simReturnPct), res.simReturnPct >= 0 ? "text-ok" : "text-bad") +
    cell(
      t("sim.proj", { est: res.spanDays < 3 ? " (est.)" : "" }),
      fmtPct(res.projected30Pct),
      res.projected30Pct >= 0 ? "text-ok" : "text-bad"
    ) +
    cell(t("sim.worstDd"), `-${res.worstDdPct.toFixed(2)}%`, dangerDd ? "text-bad" : "text-warn") +
    cell(t("sim.actualDd"), `-${res.actualDdPct.toFixed(2)}%`) +
    cell(t("sim.tradesUsed"), `${res.trades}`);
  return true;
}

export function patchBacktestCard(snap: CloudSnapshot): void {
  const card = document.getElementById("btCard");
  if (!card) return;
  const tmp = document.createElement("div");
  tmp.innerHTML = buildBacktestCardHtml(snap);
  if (tmp.firstElementChild) card.replaceWith(tmp.firstElementChild);
}

export function simParams(): { riskPerTradePct: number; maxLeverage: number } | null {
  const riskEl = document.getElementById("simRisk") as HTMLInputElement | null;
  const levEl = document.getElementById("simLev") as HTMLInputElement | null;
  if (!riskEl || !levEl) return null;
  return { riskPerTradePct: Number(riskEl.value), maxLeverage: Number(levEl.value) };
}

export function resetSimSliders(snap: CloudSnapshot): void {
  const riskEl = document.getElementById("simRisk") as HTMLInputElement | null;
  const levEl = document.getElementById("simLev") as HTMLInputElement | null;
  if (riskEl) riskEl.value = String(Math.min(3, Math.max(0.2, snap.config.risk.riskPerTradePct)));
  if (levEl) levEl.value = String(Math.min(5, Math.max(1, snap.config.risk.maxLeverage)));
  patchSimulator(snap);
}
