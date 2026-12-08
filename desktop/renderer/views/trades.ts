import type { DesktopSnapshot } from "../../ipcTypes.ts";
import { esc, fmtDate, fmtFunding, fmtMoney, fmtPrice } from "../format.ts";
import { state } from "../state.ts";

function buildOpenRowsHtml(snap: DesktopSnapshot): string {
  const { openPositionsWithMark } = snap;
  if (openPositionsWithMark.length === 0) {
    return `<tr><td colspan="10" style="text-align:center;color:var(--color-faint);padding:20px;">Sem posições abertas neste momento. O bot avalia fechos de velas 4h automaticamente.</td></tr>`;
  }
  return openPositionsWithMark
    .map(
      (p) => `
      <tr>
        <td class="brand" style="font-weight:600;">${esc(p.symbol)}</td>
        <td><span class="badge ${p.side === "LONG" ? "badge-ok" : "badge-bad"}">${p.side}</span></td>
        <td class="mono">${p.leverage}x</td>
        <td class="mono">${fmtPrice(p.entryPrice)}</td>
        <td class="mono">${fmtPrice(p.markPrice)}</td>
        <td class="mono">${fmtPrice(p.stopLoss)} ${p.trailingDist > 0 ? `<span class="badge" style="margin-left:4px;">Trail</span>` : ""}</td>
        <td class="mono">${p.takeProfit > 0 ? fmtPrice(p.takeProfit) : "Trailing"}</td>
        <td class="mono">${fmtMoney(p.notional)}</td>
        <td class="mono ${p.unrealizedPnl >= 0 ? "text-ok" : "text-bad"}" style="font-weight:600;">${fmtMoney(p.unrealizedPnl, true)}</td>
        <td><button class="btn btn-danger btn-sm" data-close-symbol="${esc(p.symbol)}">Fechar</button></td>
      </tr>`
    )
    .join("");
}

function buildClosedRowsHtml(snap: DesktopSnapshot): string {
  const { closedTrades } = snap;
  if (closedTrades.length === 0) {
    return `<tr><td colspan="9" style="text-align:center;color:var(--color-faint);padding:20px;">Ainda sem trades fechados na conta Paper.</td></tr>`;
  }
  return closedTrades
    .map(
      (t) => `
      <tr>
        <td class="mono text-muted">${fmtDate(t.exitTime)}</td>
        <td class="brand" style="font-weight:600;">${esc(t.symbol)}</td>
        <td><span class="badge ${t.side === "LONG" ? "badge-ok" : "badge-bad"}">${t.side}</span></td>
        <td class="mono">${fmtPrice(t.entryPrice)} → ${fmtPrice(t.exitPrice)}</td>
        <td class="mono">${t.leverage}x</td>
        <td class="mono text-muted">-${t.feesUsdt.toFixed(2)} / ${fmtFunding(t.fundingUsdt)}</td>
        <td class="mono ${t.netPnlUsdt >= 0 ? "text-ok" : "text-bad"}" style="font-weight:600;">${fmtMoney(t.netPnlUsdt, true)}</td>
        <td class="mono ${t.rMultiple >= 0 ? "text-ok" : "text-bad"}">${t.rMultiple >= 0 ? "+" : ""}${t.rMultiple.toFixed(2)}R</td>
        <td><span class="badge">${esc(t.exitReason)}</span></td>
      </tr>`
    )
    .join("");
}

export function renderTradesHtml(snap: DesktopSnapshot, animate = true): string {
  return `
    <div class="${animate ? "view-enter" : ""}">
      <div class="card" style="margin-bottom:14px;">
        <div class="card-header">
          <div>
            <div id="openPosTitle" class="card-title">Posições Abertas (${snap.openPositionsWithMark.length}/${snap.config.risk.maxConcurrentPositions})</div>
            <div class="text-faint" style="font-size:11px;">Monitorização de Stop Loss / Trailing Stop atualizada a cada ${snap.config.heartbeatSeconds}s</div>
          </div>
          <button id="btnTradesRefresh" class="btn btn-sm" data-action="cycleNow" ${state.isRefreshing ? "disabled" : ""}>
            ${state.isRefreshing ? `<span class="spinner"></span>` : "Atualizar Preços"}
          </button>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>Ativo</th><th>Lado</th><th>Lev</th><th>Entrada</th><th>Atual</th><th>Stop Loss</th><th>Take Profit</th><th>Notional</th><th>uPnL (USDT)</th><th>Ação</th></tr>
            </thead>
            <tbody id="openPositionsBody">${buildOpenRowsHtml(snap)}</tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <div id="closedTradesTitle" class="card-title">Histórico de Trades Fechados (${snap.closedTrades.length})</div>
            <div class="text-faint" style="font-size:11px;">Registo persistente em SQLite com taxas API MEXC + funding para auditoria e impostos</div>
          </div>
          <button class="btn btn-primary btn-sm" data-action="exportCsv">Exportar CSV</button>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>Fecho (UTC)</th><th>Ativo</th><th>Lado</th><th>Entrada → Saída</th><th>Lev</th><th>Fees / Funding</th><th>PnL Líquido</th><th>R-Mult</th><th>Motivo</th></tr>
            </thead>
            <tbody id="closedTradesBody">${buildClosedRowsHtml(snap)}</tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

export function patchTradesView(snap: DesktopSnapshot): void {
  const openTitle = document.getElementById("openPosTitle");
  const openBody = document.getElementById("openPositionsBody");
  const closedTitle = document.getElementById("closedTradesTitle");
  const closedBody = document.getElementById("closedTradesBody");
  if (!openTitle || !openBody || !closedTitle || !closedBody) return;

  openTitle.textContent = `Posições Abertas (${snap.openPositionsWithMark.length}/${snap.config.risk.maxConcurrentPositions})`;
  openBody.innerHTML = buildOpenRowsHtml(snap);
  closedTitle.textContent = `Histórico de Trades Fechados (${snap.closedTrades.length})`;
  closedBody.innerHTML = buildClosedRowsHtml(snap);
}
