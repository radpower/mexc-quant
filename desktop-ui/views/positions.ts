import { esc, exitLabel, fmtDate, fmtMoney, fmtPrice } from "../format.ts";
import { state } from "../state.ts";
import { buildPnlCalendarHtml, patchPnlCalendar } from "./analytics.ts";
import type { CloudSnapshot } from "../types.ts";

function fmtFunding(v: number): string {
  const val = Math.abs(v) < 0.005 ? 0 : -v;
  return `${val > 0 ? "+" : ""}${val.toFixed(2)}`;
}

function buildOpenRows(snap: CloudSnapshot): string {
  const list = snap.openPositionsWithMark;
  if (list.length === 0) {
    return `<tr><td colspan="9" style="text-align:center;color:var(--color-faint);padding:24px;">Sem posições abertas de momento.</td></tr>`;
  }
  return list
    .map(
      (p) => `
      <tr>
        <td class="brand" style="font-weight:600;">${esc(p.symbol)}</td>
        <td><span class="badge ${p.side === "LONG" ? "badge-ok" : "badge-bad"}">${p.side} ${p.leverage}x</span></td>
        <td class="mono">${fmtPrice(p.entryPrice)}</td>
        <td class="mono">${fmtPrice(p.markPrice)}</td>
        <td class="mono">${fmtPrice(p.stopLoss)}</td>
        <td class="mono">${p.takeProfit > 0 ? fmtPrice(p.takeProfit) : "Trailing"}</td>
        <td class="mono">${fmtMoney(p.notional)}</td>
        <td class="mono ${p.unrealizedPnl >= 0 ? "text-ok" : "text-bad"}" style="font-weight:600;">${fmtMoney(p.unrealizedPnl, true)}</td>
        <td><button class="btn btn-danger btn-sm" data-close-symbol="${esc(p.symbol)}">Fechar</button></td>
      </tr>`
    )
    .join("");
}

function buildClosedRows(snap: CloudSnapshot): string {
  const list = snap.closedTrades;
  if (list.length === 0) {
    return `<tr><td colspan="8" style="text-align:center;color:var(--color-faint);padding:24px;">Sem histórico de trades ainda.</td></tr>`;
  }
  return list
    .map(
      (t) => `
      <tr>
        <td class="mono text-muted">${fmtDate(t.exitTime)}</td>
        <td class="brand" style="font-weight:600;">${esc(t.symbol)}</td>
        <td><span class="badge ${t.side === "LONG" ? "badge-ok" : "badge-bad"}">${t.side} ${t.leverage}x</span></td>
        <td class="mono">${fmtPrice(t.entryPrice)} → ${fmtPrice(t.exitPrice)}</td>
        <td class="mono text-muted">-${t.feesUsdt.toFixed(2)} / ${fmtFunding(t.fundingUsdt)}</td>
        <td class="mono ${t.netPnlUsdt >= 0 ? "text-ok" : "text-bad"}" style="font-weight:600;">${fmtMoney(t.netPnlUsdt, true)}</td>
        <td class="mono ${t.rMultiple >= 0 ? "text-ok" : "text-bad"}">${t.rMultiple >= 0 ? "+" : ""}${t.rMultiple.toFixed(2)}R</td>
        <td><span class="badge">${esc(exitLabel(t.exitReason))}</span></td>
      </tr>`
    )
    .join("");
}

function renderPositionsInner(snap: CloudSnapshot): string {
  return `
    <div class="card" style="margin-bottom:14px;">
      <div class="card-header">
        <div id="openPosTitle" class="card-title">Posições Abertas (${snap.openPositionsWithMark.length}/${snap.config.risk.maxConcurrentPositions})</div>
        <button class="btn btn-sm" data-action="cycleNow" ${state.isRefreshing ? "disabled" : ""}>Atualizar Preços</button>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>Ativo</th><th>Lado</th><th>Entrada</th><th>Atual</th><th>Stop Loss</th><th>Take Profit</th><th>Notional</th><th>uPnL</th><th>Ação</th></tr>
          </thead>
          <tbody id="openPositionsBody">${buildOpenRows(snap)}</tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div id="closedTradesTitle" class="card-title">Histórico (${snap.closedTrades.length})</div>
        <button class="btn btn-primary btn-sm" data-action="exportCsv">Exportar CSV</button>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>Fecho (UTC)</th><th>Ativo</th><th>Lado</th><th>Entrada → Saída</th><th>Taxas / Fund</th><th>PnL Líquido</th><th>R-Mult</th><th>Motivo</th></tr>
          </thead>
          <tbody id="closedTradesBody">${buildClosedRows(snap)}</tbody>
        </table>
      </div>
    </div>
  `;
}

export function patchPositionsInPlace(snap: CloudSnapshot): boolean {
  const openTitle = document.getElementById("openPosTitle");
  const openBody = document.getElementById("openPositionsBody");
  const closedTitle = document.getElementById("closedTradesTitle");
  const closedBody = document.getElementById("closedTradesBody");
  if (!openTitle || !openBody || !closedTitle || !closedBody) return false;

  openTitle.textContent = `Posições Abertas (${snap.openPositionsWithMark.length}/${snap.config.risk.maxConcurrentPositions})`;
  openBody.innerHTML = buildOpenRows(snap);
  closedTitle.textContent = `Histórico (${snap.closedTrades.length})`;
  closedBody.innerHTML = buildClosedRows(snap);
  patchPnlCalendar(snap);
  return true;
}

export function renderPositionsHtml(snap: CloudSnapshot): string {
  return buildPnlCalendarHtml(snap) + renderPositionsInner(snap);
}
