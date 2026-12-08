import type { DesktopSnapshot, MarketCardSnapshot, OpenPositionWithMark } from "../../ipcTypes.ts";
import { buildEquitySvg } from "../chart.ts";
import { buildLogsHtml, esc, fmtMoney, fmtPct, fmtPrice } from "../format.ts";
import { state } from "../state.ts";

function buildCloudErrorHtml(snap: DesktopSnapshot): string {
  if (snap.source !== "cloud" || snap.cloudConnected || !snap.cloudError) return "";
  return `<div class="card card-danger" style="margin-bottom:14px;display:flex;align-items:center;justify-content:space-between;gap:12px;">
    <div>
      <div class="card-title text-warn">Sem ligação à Cloud 24/7 (${esc(snap.cloud.url)})</div>
      <div class="text-muted mono selectable" style="font-size:11.5px;margin-top:3px;">${esc(snap.cloudError)}</div>
    </div>
    <button class="btn btn-sm" data-action="cycleNow" ${state.isRefreshing ? "disabled" : ""}>Tentar Novamente</button>
  </div>`;
}

function buildKillBannerHtml(snap: DesktopSnapshot): string {
  if (!snap.stats.killSwitch) return "";
  return `<div class="card card-danger" style="margin-bottom:14px;display:flex;align-items:center;justify-content:space-between;gap:12px;">
    <div>
      <div class="card-title text-bad">KILL-SWITCH ATIVO — Limite de Drawdown (-${snap.config.risk.maxDrawdownKillPct}%) atingido</div>
      <div class="text-muted" style="font-size:12px;margin-top:3px;">Todas as posições foram fechadas e novas entradas estão bloqueadas por segurança.</div>
    </div>
    <button class="btn btn-primary btn-sm" data-action="resume">Rever &amp; Retomar</button>
  </div>`;
}

function buildBotControlRowHtml(snap: DesktopSnapshot): string {
  const { stats } = snap;
  return `${
    !snap.running
      ? `<button class="btn btn-primary" data-action="start">Iniciar Paper 24/7</button>`
      : stats.paused || stats.killSwitch
      ? `<button class="btn btn-ok" data-action="resume">Retomar Bot</button>`
      : `<button class="btn" data-action="pause">Pausar Entradas</button>`
  }<button class="btn btn-danger" data-action="askKill">Kill-Switch</button>`;
}

function buildMarketPosHtml(hasPos: OpenPositionWithMark | undefined): string {
  if (!hasPos) return `<span class="text-faint">Sem posição aberta</span>`;
  return `<div style="display:flex;justify-content:space-between;"><span class="badge ${
    hasPos.side === "LONG" ? "badge-ok" : "badge-bad"
  }">${hasPos.side} ${hasPos.leverage}x</span><span class="mono ${
    hasPos.unrealizedPnl >= 0 ? "text-ok" : "text-bad"
  }">${fmtMoney(hasPos.unrealizedPnl, true)} USDT</span></div>`;
}

function getSessionBadgeMeta(m: MarketCardSnapshot): { cls: string; text: string } {
  if (m.assetClass === "crypto") return { cls: "badge badge-ok", text: "CRYPTO 24/7" };
  return m.sessionOpen
    ? { cls: "badge badge-ok", text: "TRADFI ATIVO" }
    : { cls: "badge badge-warn", text: "FIM DE SEMANA" };
}

function buildMarketCardsHtml(snap: DesktopSnapshot): string {
  return snap.markets
    .map((m) => {
      state.lastPrices.set(m.symbol, m.lastPrice);
      const hasPos = snap.openPositionsWithMark.find((p) => p.symbol === m.symbol);
      const spreadWarn = m.spreadPct > snap.config.risk.maxAllowedSpreadPct * 0.7;
      const badge = getSessionBadgeMeta(m);
      return `
        <div class="card market-card" data-market-symbol="${esc(m.symbol)}">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
            <span class="brand" style="font-weight:600;font-size:13.5px;">${esc(m.symbol)}</span>
            <span id="liveSession-${esc(m.symbol)}" class="${badge.cls}">${badge.text}</span>
          </div>
          <div id="livePrice-${esc(m.symbol)}" class="mono" style="font-size:22px;font-weight:600;margin-top:8px;letter-spacing:-0.02em;">
            ${fmtPrice(m.lastPrice)}
          </div>
          <div class="mono" style="margin-top:8px;display:flex;justify-content:space-between;font-size:11px;color:var(--color-muted);">
            <span id="liveSpread-${esc(m.symbol)}" class="${spreadWarn ? "text-warn" : ""}">Spread ${m.spreadPct.toFixed(3)}%</span>
            <span id="liveFund-${esc(m.symbol)}">Fund ${(m.fundingRate * 100).toFixed(4)}%</span>
          </div>
          <div id="livePos-${esc(m.symbol)}" style="margin-top:9px;padding-top:8px;border-top:1px solid var(--color-line);font-size:11px;">
            ${buildMarketPosHtml(hasPos)}
          </div>
        </div>
      `;
    })
    .join("");
}

export function renderOverviewHtml(snap: DesktopSnapshot, animate: boolean): string {
  const { stats, config, equitySeries, logs } = snap;
  const ddRatio = Math.min(100, (stats.drawdownPct / Math.max(1, config.risk.maxDrawdownKillPct)) * 100);
  const ddClass =
    stats.drawdownPct >= config.risk.maxDrawdownKillPct
      ? "bad"
      : stats.drawdownPct >= config.risk.drawdownThrottlePct
      ? "warn"
      : "";
  const daysPct = Math.min(100, (stats.daysRunning / 90) * 100);
  const stag = animate ? "stagger-grid" : "";
  const tgActive = snap.telegramLinked || snap.telegramConnected;

  return `
    <div class="${animate ? "view-enter" : ""}">
      <div id="liveCloudErrorSlot">${buildCloudErrorHtml(snap)}</div>
      <div id="liveKillBannerSlot">${buildKillBannerHtml(snap)}</div>

      <div class="grid-kpi ${stag}">
        <div class="card-tile">
          <div class="label-sm">Equity Paper</div>
          <div class="kpi-value mono"><span id="liveEquity">${fmtMoney(stats.equity)}</span> <span style="font-size:13px;color:var(--color-muted);">USDT</span></div>
          <div class="kpi-sub">
            <span id="liveProfit" class="mono ${stats.netProfitUsdt >= 0 ? "text-ok" : "text-bad"}">${fmtMoney(stats.netProfitUsdt, true)} (${fmtPct(stats.netReturnPct)})</span>
            <span id="liveCash">· Livre ${fmtMoney(stats.cash)}</span>
          </div>
        </div>

        <div class="card-tile">
          <div class="label-sm">Drawdown vs Kill-Switch</div>
          <div id="liveDd" class="kpi-value mono ${ddClass ? `text-${ddClass}` : ""}">${stats.drawdownPct.toFixed(2)}%</div>
          <div class="meter-track"><div id="liveDdFill" class="meter-fill ${ddClass}" style="width:${ddRatio.toFixed(1)}%"></div></div>
          <div class="kpi-sub">
            <span>Throttle -${config.risk.drawdownThrottlePct}%</span>
            <span>· Kill -${config.risk.maxDrawdownKillPct}%</span>
          </div>
        </div>

        <div class="card-tile">
          <div class="label-sm">Performance &amp; Taxas API</div>
          <div class="kpi-value mono"><span id="livePf">${stats.profitFactor.toFixed(2)}</span> <span style="font-size:13px;color:var(--color-muted);">PF</span></div>
          <div id="livePerfSub" class="kpi-sub mono">
            <span>WR ${stats.winRatePct.toFixed(1)}%</span>
            <span>· ${stats.closedCount} trades</span>
            <span>· Fees -${stats.totalFeesUsdt.toFixed(2)}</span>
          </div>
        </div>

        <div class="card-tile">
          <div class="label-sm">Validação 3 Meses (Paper)</div>
          <div class="kpi-value mono"><span id="liveDays">${stats.daysRunning.toFixed(1)}</span> <span style="font-size:13px;color:var(--color-muted);">/ 90 dias</span></div>
          <div class="meter-track"><div id="liveDaysFill" class="meter-fill" style="width:${daysPct.toFixed(1)}%"></div></div>
          <div id="livePosCount" class="kpi-sub">
            <span>Posições ${stats.openPositions.length}/${config.risk.maxConcurrentPositions}</span>
            <span>· Lev máx ${config.risk.maxLeverage}x</span>
          </div>
        </div>
      </div>

      <div id="liveMarketsGrid" class="grid-markets ${stag}">${buildMarketCardsHtml(snap)}</div>

      <div class="grid-2">
        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">Curva de Equity — Conta Paper (${esc(snap.profileName || config.instanceName)})</div>
              <div class="text-faint" style="font-size:11px;">Inclui taxas API MEXC (${(config.risk.takerFeeRate * 100).toFixed(2)}%/lado), slippage (${(config.risk.slippageRate * 100).toFixed(2)}%) e funding 8h real</div>
            </div>
            <span id="liveTgBadge" class="badge ${tgActive ? "badge-ok" : ""}">
              ${tgActive ? "Telegram Ativo" : "Telegram Offline"}
            </span>
          </div>
          <div id="liveChartBox" class="chart-box">${buildEquitySvg(equitySeries, config.risk.initialCapital)}</div>
        </div>

        <div class="card" style="display:flex;flex-direction:column;">
          <div class="card-header">
            <div class="card-title">Controlo do Bot &amp; Consola Live</div>
            <button id="btnRefreshNow" class="btn btn-sm" data-action="cycleNow" ${state.isRefreshing ? "disabled" : ""}>
              ${state.isRefreshing ? `<span class="spinner"></span>` : "Atualizar"}
            </button>
          </div>

          <div id="botControlRow" class="btn-row" style="margin-bottom:12px;">
            ${buildBotControlRowHtml(snap)}
          </div>

          <div id="liveLogBox" class="log-box scroll-thin">${buildLogsHtml(logs)}</div>
        </div>
      </div>
    </div>
  `;
}

export function patchLiveOverview(snap: DesktopSnapshot, onNeedFullRender: () => void): void {
  const { stats, config, markets, openPositionsWithMark, equitySeries, logs } = snap;
  const eq = document.getElementById("liveEquity");
  if (!eq) {
    onNeedFullRender();
    return;
  }

  const cloudSlot = document.getElementById("liveCloudErrorSlot");
  if (cloudSlot) cloudSlot.innerHTML = buildCloudErrorHtml(snap);
  const killSlot = document.getElementById("liveKillBannerSlot");
  if (killSlot) killSlot.innerHTML = buildKillBannerHtml(snap);

  eq.textContent = fmtMoney(stats.equity);

  const prof = document.getElementById("liveProfit");
  if (prof) {
    prof.className = `mono ${stats.netProfitUsdt >= 0 ? "text-ok" : "text-bad"}`;
    prof.textContent = `${fmtMoney(stats.netProfitUsdt, true)} (${fmtPct(stats.netReturnPct)})`;
  }
  const cash = document.getElementById("liveCash");
  if (cash) cash.textContent = `· Livre ${fmtMoney(stats.cash)}`;

  const ddRatio = Math.min(100, (stats.drawdownPct / Math.max(1, config.risk.maxDrawdownKillPct)) * 100);
  const ddClass =
    stats.drawdownPct >= config.risk.maxDrawdownKillPct
      ? "bad"
      : stats.drawdownPct >= config.risk.drawdownThrottlePct
      ? "warn"
      : "";
  const ddEl = document.getElementById("liveDd");
  if (ddEl) {
    ddEl.className = `kpi-value mono ${ddClass ? `text-${ddClass}` : ""}`;
    ddEl.textContent = `${stats.drawdownPct.toFixed(2)}%`;
  }
  const ddFill = document.getElementById("liveDdFill");
  if (ddFill) {
    ddFill.className = `meter-fill ${ddClass}`;
    ddFill.style.width = `${ddRatio.toFixed(1)}%`;
  }

  const pfEl = document.getElementById("livePf");
  if (pfEl) pfEl.textContent = stats.profitFactor.toFixed(2);
  const perfSub = document.getElementById("livePerfSub");
  if (perfSub) {
    perfSub.innerHTML = `<span>WR ${stats.winRatePct.toFixed(1)}%</span><span>· ${stats.closedCount} trades</span><span>· Fees -${stats.totalFeesUsdt.toFixed(2)}</span>`;
  }

  const daysEl = document.getElementById("liveDays");
  if (daysEl) daysEl.textContent = stats.daysRunning.toFixed(1);
  const daysFill = document.getElementById("liveDaysFill");
  if (daysFill) daysFill.style.width = `${Math.min(100, (stats.daysRunning / 90) * 100).toFixed(1)}%`;
  const posCnt = document.getElementById("livePosCount");
  if (posCnt) {
    posCnt.innerHTML = `<span>Posições ${stats.openPositions.length}/${config.risk.maxConcurrentPositions}</span><span>· Lev máx ${config.risk.maxLeverage}x</span>`;
  }

  const mktGrid = document.getElementById("liveMarketsGrid");
  if (mktGrid) {
    const existingKeys = Array.from(mktGrid.querySelectorAll<HTMLElement>("[data-market-symbol]"))
      .map((n) => n.dataset.marketSymbol || "")
      .join(",");
    const nextKeys = markets.map((m) => m.symbol).join(",");
    if (existingKeys !== nextKeys) {
      mktGrid.innerHTML = buildMarketCardsHtml(snap);
    } else {
      for (const m of markets) {
        const pEl = document.getElementById(`livePrice-${m.symbol}`);
        if (pEl) {
          const prev = state.lastPrices.get(m.symbol) ?? m.lastPrice;
          pEl.textContent = fmtPrice(m.lastPrice);
          if (prev > 0 && m.lastPrice !== prev) {
            pEl.classList.remove("tick-up", "tick-down");
            void pEl.offsetWidth;
            pEl.classList.add(m.lastPrice > prev ? "tick-up" : "tick-down");
          }
          state.lastPrices.set(m.symbol, m.lastPrice);
        }
        const sessEl = document.getElementById(`liveSession-${m.symbol}`);
        if (sessEl) {
          const badge = getSessionBadgeMeta(m);
          sessEl.className = badge.cls;
          sessEl.textContent = badge.text;
        }
        const spEl = document.getElementById(`liveSpread-${m.symbol}`);
        if (spEl) {
          const spreadWarn = m.spreadPct > config.risk.maxAllowedSpreadPct * 0.7;
          spEl.className = spreadWarn ? "text-warn" : "";
          spEl.textContent = `Spread ${m.spreadPct.toFixed(3)}%`;
        }
        const fnEl = document.getElementById(`liveFund-${m.symbol}`);
        if (fnEl) fnEl.textContent = `Fund ${(m.fundingRate * 100).toFixed(4)}%`;

        const posSlot = document.getElementById(`livePos-${m.symbol}`);
        if (posSlot) {
          const hasPos = openPositionsWithMark.find((p) => p.symbol === m.symbol);
          posSlot.innerHTML = buildMarketPosHtml(hasPos);
        }
      }
    }
  }

  const tgBadge = document.getElementById("liveTgBadge");
  if (tgBadge) {
    const tgActive = snap.telegramLinked || snap.telegramConnected;
    tgBadge.className = `badge ${tgActive ? "badge-ok" : ""}`;
    tgBadge.textContent = tgActive ? "Telegram Ativo" : "Telegram Offline";
  }

  const chartBox = document.getElementById("liveChartBox");
  if (chartBox) chartBox.innerHTML = buildEquitySvg(equitySeries, config.risk.initialCapital);

  const logBox = document.getElementById("liveLogBox");
  if (logBox) logBox.innerHTML = buildLogsHtml(logs);

  const ctrl = document.getElementById("botControlRow");
  if (ctrl) ctrl.innerHTML = buildBotControlRowHtml(snap);
}
