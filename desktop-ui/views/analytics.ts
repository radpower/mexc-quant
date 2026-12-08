import { esc, fmtMoney, fmtPct } from "../format.ts";
import type { ClosedTrade, CloudSnapshot } from "../types.ts";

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
  for (const t of snap.closedTrades) {
    const date = new Date(t.exitTime).toISOString().slice(0, 10);
    const cur = map.get(date) ?? { date, pnl: 0, trades: 0 };
    cur.pnl += t.netPnlUsdt;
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
        <div class="card-title">Calendário de PnL Diário</div>
        <span class="badge mono">${green}🟢 ${red}🔴 · ${fmtMoney(total, true)} USDT</span>
      </div>
      <div class="cal-grid">${cells.join("")}</div>
      <div class="cal-scale text-muted"><span>Perda</span><i class="cal-r"></i><i class="cal-n"></i><i class="cal-g"></i><span>Lucro</span> · últimas ${WEEKS} semanas (UTC)</div>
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
  for (const t of trades) {
    a += t.netPnlUsdt;
    actual.push(a);
    const entry = t.entryPrice || 1;
    const stopDist = t.stopLoss > 0 ? Math.max(0.0015, Math.abs(entry - t.stopLoss) / entry) : 0.01;
    const notionalFrac = Math.min(riskPct / 100 / stopDist, lev);
    s = Math.max(0, s * (1 + notionalFrac * stopDist * t.rMultiple));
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

export function renderSimulatorHtml(snap: CloudSnapshot): string {
  const risk = Math.min(3, Math.max(0.2, snap.config.risk.riskPerTradePct));
  const lev = Math.min(5, Math.max(1, snap.config.risk.maxLeverage));
  return `
    <div id="simRoot" class="sim-grid">
      <div class="card">
        <div class="card-header"><div class="card-title">Simulador What-If</div><span class="badge badge-ok">Histórico real</span></div>
        <div class="text-muted" style="font-size:12px;line-height:1.5;margin-bottom:14px;">
          Reaplica os teus trades fechados com outros parâmetros de risco. A alavancagem limita o tamanho da posição quando o stop é curto.
        </div>
        <div class="field">
          <label for="simRisk">Risco / Trade: <b id="simRiskVal" class="mono">${risk.toFixed(1)}%</b></label>
          <input id="simRisk" class="range" type="range" min="0.2" max="3" step="0.1" value="${risk}" />
        </div>
        <div class="field" style="margin-top:12px;">
          <label for="simLev">Alavancagem: <b id="simLevVal" class="mono">${lev}x</b></label>
          <input id="simLev" class="range" type="range" min="1" max="5" step="1" value="${lev}" />
        </div>
        <div class="btn-row" style="margin-top:16px;">
          <button class="btn btn-primary" data-action="applySim">Aplicar estes parâmetros</button>
          <button class="btn" data-action="resetSim">Repor atuais</button>
        </div>
        <div class="text-faint" style="font-size:11px;margin-top:10px;">Atuais: ${snap.config.risk.riskPerTradePct}% · ${snap.config.risk.maxLeverage}x</div>
      </div>
      <div class="card">
        <div class="card-header"><div class="card-title">Equity Simulada vs Real</div>
          <span class="sim-legend"><i style="background:#7aa2ff"></i>Simulada <i style="background:#a3a3a3"></i>Real</span></div>
        <div id="simChart" class="sim-chart"></div>
        <div id="simStats" class="sim-stats"></div>
      </div>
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
    chart.innerHTML = `<div class="candle-loading text-muted">São precisos pelo menos 2 trades fechados para simular.</div>`;
    stats.innerHTML = "";
    return true;
  }
  chart.innerHTML = curveSvg(res);
  const cell = (label: string, val: string, cls = ""): string =>
    `<div class="sim-stat"><div class="label-sm">${label}</div><div class="mono sim-val ${cls}">${val}</div></div>`;
  const dangerDd = res.worstDdPct >= snap.config.risk.maxDrawdownKillPct;
  stats.innerHTML =
    cell("Retorno simulado", fmtPct(res.simReturnPct), res.simReturnPct >= 0 ? "text-ok" : "text-bad") +
    cell(
      `Projeção 30d${res.spanDays < 3 ? " (est.)" : ""}`,
      fmtPct(res.projected30Pct),
      res.projected30Pct >= 0 ? "text-ok" : "text-bad"
    ) +
    cell("Pior Drawdown", `-${res.worstDdPct.toFixed(2)}%`, dangerDd ? "text-bad" : "text-warn") +
    cell("DD Real", `-${res.actualDdPct.toFixed(2)}%`) +
    cell("Trades usados", `${res.trades}`);
  return true;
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
