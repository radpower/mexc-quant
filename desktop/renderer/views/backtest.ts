import type { DesktopSnapshot } from "../../ipcTypes.ts";
import { buildEquitySvg } from "../chart.ts";
import { esc, fmtMoney, fmtPct } from "../format.ts";
import { state } from "../state.ts";

export function renderBacktestHtml(snap: DesktopSnapshot, animate = true): string {
  const stratOptions = snap.strategies
    .map(
      (s) =>
        `<option value="${esc(s.name)}" ${s.name === state.selectedBtStrategy ? "selected" : ""}>${esc(
          s.name
        )}${s.name === "turtle_4h_trend" ? " (Recomendada)" : ""}</option>`
    )
    .join("");
  const activeDesc =
    snap.strategies.find((s) => s.name === state.selectedBtStrategy)?.description ?? "";
  const cacheBadges = snap.config.symbols
    .map((sym) => {
      const info = snap.cacheInfo[sym];
      return info
        ? `<span class="badge badge-ok mono">${esc(sym)}: ${info.bars}h (${info.from}..${info.to})</span>`
        : `<span class="badge badge-warn mono">${esc(sym)}: sem cache</span>`;
    })
    .join(" ");

  let resultsHtml = `
    <div class="card" style="text-align:center;padding:38px 20px;">
      <div class="brand" style="font-size:16px;font-weight:500;">Pronto para testar nos dados reais da MEXC</div>
      <div class="text-muted" style="margin-top:6px;max-width:520px;margin-inline:auto;">
        Seleciona uma estratégia acima e clica em <strong>Correr Backtest + Walk-Forward</strong> para simular o histórico MEXC Futures com taxas API reais (${(
          snap.config.risk.takerFeeRate * 100
        ).toFixed(2)}%/lado), slippage, funding de 8h e kill-switch de -${snap.config.risk.maxDrawdownKillPct}%.
      </div>
    </div>
  `;

  if (state.backtestResult) {
    const br = state.backtestResult;
    const p = br.portfolioAll;
    const wf = br.walkForward;
    const killLimit = snap.config.risk.maxDrawdownKillPct;

    const foldCards = wf.folds
      .map(
        (f) => `
        <div class="card market-card" style="padding:12px 14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <span class="label-sm">Fold ${f.fold}</span>
            <span class="badge ${f.metrics.killSwitchTriggered ? "badge-bad" : f.metrics.netReturnPct >= 0 ? "badge-ok" : "badge-warn"}">
              ${f.metrics.killSwitchTriggered ? "KILL-SWITCH" : f.metrics.netReturnPct >= 0 ? "POSITIVO" : "NEGATIVO"}
            </span>
          </div>
          <div class="mono text-faint" style="font-size:10.5px;margin-top:4px;">${f.startDate} → ${f.endDate}</div>
          <div class="brand mono ${f.metrics.netReturnPct >= 0 ? "text-ok" : "text-bad"}" style="font-size:20px;font-weight:600;margin-top:8px;">
            ${fmtPct(f.metrics.netReturnPct)}
          </div>
          <div class="mono text-muted" style="font-size:11px;margin-top:6px;">
            DD ${f.metrics.maxDrawdownPct.toFixed(1)}% · PF ${f.metrics.profitFactor.toFixed(2)} · ${f.metrics.tradeCount} trades · Fees -${f.metrics.totalFeesUsdt.toFixed(0)}
          </div>
        </div>`
      )
      .join("");

    const singleRows = br.singleAssets
      .map(
        (m) => `
        <tr>
          <td class="brand" style="font-weight:600;">${esc(m.symbolOrPortfolio)}</td>
          <td class="mono text-muted">${m.startDate}..${m.endDate}</td>
          <td class="mono">${m.tradeCount}</td>
          <td class="mono ${m.netReturnPct >= 0 ? "text-ok" : "text-bad"}" style="font-weight:600;">${fmtPct(m.netReturnPct)}</td>
          <td class="mono">${m.maxDrawdownPct.toFixed(1)}%</td>
          <td class="mono">${m.profitFactor.toFixed(2)}</td>
          <td class="mono">${m.winRatePct.toFixed(1)}%</td>
          <td class="mono">${m.sharpeRatio.toFixed(2)}</td>
          <td><span class="badge ${m.killSwitchTriggered ? "badge-bad" : "badge-ok"}">${m.killSwitchTriggered ? "KILL" : "OK"}</span></td>
          <td class="mono text-muted">${m.buyAndHoldReturnPct !== undefined ? `${fmtPct(m.buyAndHoldReturnPct)} (DD ${m.buyAndHoldMaxDdPct?.toFixed(1)}%)` : "—"}</td>
        </tr>`
      )
      .join("");

    resultsHtml = `
      <div class="grid-kpi ${animate ? "stagger-grid" : ""}">
        <div class="card-tile">
          <div class="label-sm">Retorno Portfólio (${esc(p.startDate)}..${esc(p.endDate)})</div>
          <div class="kpi-value mono ${p.netReturnPct >= 0 ? "text-ok" : "text-bad"}">${fmtPct(p.netReturnPct)}</div>
          <div class="kpi-sub mono">Final ${fmtMoney(p.finalEquity)} USDT · ${p.tradeCount} trades</div>
        </div>
        <div class="card-tile">
          <div class="label-sm">Drawdown Máximo</div>
          <div class="kpi-value mono ${p.killSwitchTriggered ? "text-bad" : "text-ok"}">${p.maxDrawdownPct.toFixed(1)}%</div>
          <div class="kpi-sub">Guard: ${p.killSwitchTriggered ? "KILL-SWITCH ATIVADO" : `Seguro (< ${killLimit}%)`}</div>
        </div>
        <div class="card-tile">
          <div class="label-sm">Profit Factor &amp; Sharpe</div>
          <div class="kpi-value mono">${p.profitFactor.toFixed(2)} <span style="font-size:13px;color:var(--color-muted);">PF</span></div>
          <div class="kpi-sub mono">Sharpe ${p.sharpeRatio.toFixed(2)} · WR ${p.winRatePct.toFixed(1)}%</div>
        </div>
        <div class="card-tile">
          <div class="label-sm">Walk-Forward (${wf.totalFolds} Folds)</div>
          <div class="kpi-value mono ${wf.positiveFolds >= Math.ceil(wf.totalFolds * 0.75) ? "text-ok" : "text-warn"}">${wf.positiveFolds} / ${wf.totalFolds}</div>
          <div class="kpi-sub mono">Pior DD Fold: ${wf.worstFoldDdPct.toFixed(1)}% · Fees -${p.totalFeesUsdt.toFixed(0)}</div>
        </div>
      </div>

      <div class="card" style="margin-bottom:14px;">
        <div class="card-header">
          <div class="card-title">Curva de Equity Histórica — ${esc(br.strategyName)} (Portfólio ${p.initialCapital} USDT)</div>
          <span class="mono text-muted" style="font-size:11px;">${p.startDate} → ${p.endDate}</span>
        </div>
        <div class="chart-box">${buildEquitySvg(br.equityCurve, p.initialCapital)}</div>
      </div>

      <div style="margin-bottom:14px;">
        <div class="label-sm" style="margin-bottom:8px;">Consistência Cronológica (${wf.totalFolds} Folds Out-of-Sample)</div>
        <div class="grid-markets ${animate ? "stagger-grid" : ""}" style="margin-bottom:0;">${foldCards}</div>
      </div>

      <div class="card">
        <div class="card-header"><div class="card-title">Desempenho por Ativo vs. Buy &amp; Hold</div></div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>Ativo</th><th>Período MEXC</th><th>Trades</th><th>Retorno</th><th>Max DD</th><th>PF</th><th>Win Rate</th><th>Sharpe</th><th>Guard</th><th>Buy &amp; Hold</th></tr>
            </thead>
            <tbody>${singleRows}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  return `
    <div class="${animate ? "view-enter" : ""}">
      <div class="card" style="margin-bottom:14px;">
        <div style="display:flex;align-items:flex-end;justify-content:space-between;gap:12px;flex-wrap:wrap;">
          <div style="flex:1;min-width:240px;">
            <label for="btStrategySelect" class="label-sm" style="display:block;margin-bottom:6px;">Estratégia a Testar</label>
            <select id="btStrategySelect" class="select" style="width:100%;max-width:340px;">${stratOptions}</select>
            <div class="text-faint" style="font-size:11.5px;margin-top:6px;">${esc(activeDesc)}</div>
          </div>
          <div class="btn-row">
            <button class="btn" data-action="fetchData" ${state.isFetchingHistory ? "disabled" : ""}>
              ${state.isFetchingHistory ? `<span class="spinner"></span> A descarregar...` : "Atualizar Dados MEXC"}
            </button>
            <button class="btn btn-primary" data-action="runBacktest" ${state.isRunningBacktest ? "disabled" : ""}>
              ${state.isRunningBacktest ? `<span class="spinner"></span> A simular...` : "Correr Backtest + Walk-Forward"}
            </button>
          </div>
        </div>
        <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--color-line);display:flex;gap:6px;flex-wrap:wrap;">
          ${cacheBadges}
        </div>
      </div>
      ${resultsHtml}
    </div>
  `;
}
