import {
  buildInteractiveEquitySvg,
  buildRadialGaugeSvg,
  buildSparklineSvg,
} from "../charts.ts";
import {
  buildCompactFeedHtml,
  classifyCluster,
  esc,
  fmtMoney,
  fmtPct,
  fmtPrice,
  shortSym,
} from "../format.ts";
import { animateNumber, flashCard } from "../extras.ts";
import { t } from "../i18n.ts";
import { state } from "../state.ts";
import type {
  CloudSnapshot,
  DeskReport,
  MarketCardSnapshot,
  OpenPositionWithMark,
} from "../types.ts";

function buildClusterPillsHtml(snap: CloudSnapshot): string {
  const counts: Record<"CRYPTO" | "METALS" | "INDICES", number> = {
    CRYPTO: 0,
    METALS: 0,
    INDICES: 0,
  };
  for (const p of snap.openPositionsWithMark) {
    const cl = classifyCluster(p.symbol);
    if (cl === "CRYPTO" || cl === "METALS" || cl === "INDICES") counts[cl] += 1;
  }
  const limit = snap.config.risk.maxPositionsPerCluster ?? 1;
  return (["CRYPTO", "METALS", "INDICES"] as const)
    .map((cl) => {
      const active = counts[cl] > 0;
      return `<span class="cluster-pill ${active ? "active" : ""} mono">${cl} ${counts[cl]}/${limit}</span>`;
    })
    .join("");
}

function buildGaugesHtml(snap: CloudSnapshot): string {
  const { stats, config } = snap;
  const killLimit = Math.max(1, config.risk.maxDrawdownKillPct);
  const ddRatio = Math.min(100, (stats.drawdownPct / killLimit) * 100);
  const ddColor: "ok" | "warn" | "bad" =
    stats.drawdownPct >= killLimit
      ? "bad"
      : stats.drawdownPct >= config.risk.drawdownThrottlePct
      ? "warn"
      : "ok";

  const daysPct = Math.min(100, (stats.daysRunning / 90) * 100);
  const wrColor: "ok" | "warn" | "neutral" =
    stats.closedCount === 0 ? "neutral" : stats.winRatePct >= 45 ? "ok" : "warn";

  return `
    <div class="gauge-card">
      ${buildRadialGaugeSvg({
        pct: Math.max(4, ddRatio),
        centerTop: `${stats.drawdownPct.toFixed(1)}%`,
        centerSub: `/${killLimit}%`,
        colorClass: ddColor,
      })}
      <div class="gauge-meta">
        <div class="gauge-title">${esc(t("dash.drawdownGuard"))}</div>
        <div class="gauge-detail mono">${esc(t("dash.ddDetail", { throttle: config.risk.drawdownThrottlePct, kill: killLimit }))}</div>
      </div>
    </div>

    <div class="gauge-card">
      ${buildRadialGaugeSvg({
        pct: Math.max(3, daysPct),
        centerTop: `${Math.floor(stats.daysRunning)}d`,
        centerSub: "/90d",
        colorClass: daysPct >= 100 ? "ok" : "neutral",
      })}
      <div class="gauge-meta">
        <div class="gauge-title">${esc(t("dash.paperValidation"))}</div>
        <div class="gauge-detail mono">${esc(t("dash.posCount", { open: snap.openPositionsWithMark.length, max: config.risk.maxConcurrentPositions, lev: config.risk.maxLeverage }))}</div>
      </div>
    </div>

    <div class="gauge-card">
      ${buildRadialGaugeSvg({
        pct: stats.closedCount > 0 ? Math.max(6, stats.winRatePct) : 0,
        centerTop: `${stats.profitFactor.toFixed(2)}`,
        centerSub: "PF",
        colorClass: wrColor,
      })}
      <div class="gauge-meta">
        <div class="gauge-title">${esc(t("dash.performance"))}</div>
        <div class="gauge-detail mono">${esc(t("dash.perfDetail", { wr: stats.winRatePct.toFixed(0), count: stats.closedCount }))}</div>
      </div>
    </div>
  `;
}

function buildMarketPosHtml(hasPos: OpenPositionWithMark | undefined): string {
  if (!hasPos) {
    return `<span class="text-faint" style="font-size:11px;">${esc(t("dash.noPosition"))}</span>`;
  }
  const t1Badge = hasPos.t1Hit
    ? `<span class="badge badge-ok" style="font-size:10px;padding:1px 6px;">${esc(t("dash.t1Hit"))}</span>`
    : hasPos.t1Price && hasPos.t1Price > 0
    ? `<span class="mono text-muted" style="font-size:10px;">T1 ${fmtPrice(hasPos.t1Price)}</span>`
    : "";
  return `
    <div style="display:flex;align-items:center;justify-content:space-between;width:100%;gap:6px;">
      <div style="display:flex;align-items:center;gap:5px;min-width:0;">
        <span class="badge ${hasPos.side === "LONG" ? "badge-ok" : "badge-bad"}">${hasPos.side} ${hasPos.leverage}x</span>
        ${t1Badge}
      </div>
      <span class="mono money-val ${hasPos.unrealizedPnl >= 0 ? "text-ok" : "text-bad"}" style="font-weight:600;font-size:11.5px;">
        ${fmtMoney(hasPos.unrealizedPnl, true)} USDT
      </span>
    </div>
  `;
}

function buildRegimePillHtml(snap: CloudSnapshot, symbol: string): string {
  const reg = snap.regimes?.[symbol];
  if (!reg) return "";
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
  const adxTxt = Number.isFinite(reg.adx) ? ` · ADX ${Math.round(reg.adx)}` : "";
  return `<span class="${cls} regime-pill mono" title="${esc(reg.summary || "")}">${arrow} ${esc(label)}${adxTxt}</span>`;
}

function buildLawsBannerHtml(snap: CloudSnapshot): string {
  const law = snap.lawsStatus;
  if (!law) return "";
  if (!law.allowed) {
    const reasons = (law.reasons || []).slice(0, 2).join(" · ");
    return `
      <div class="card laws-banner laws-veto">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <span class="badge badge-bad">${esc(law.verdict)}</span>
          <span class="card-title text-bad" style="font-size:12.5px;">${esc(
            t("dash.lawsVeto", { sym: shortSym(law.symbol), verdict: law.verdict })
          )}</span>
        </div>
        <div class="mono text-muted" style="font-size:11.5px;">${esc(reasons)}</div>
      </div>`;
  }
  if (law.sizeMultiplier > 0 && law.sizeMultiplier < 0.99) {
    const reasons = (law.reasons || []).slice(0, 2).join(" · ");
    return `
      <div class="card laws-banner laws-scaled">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <span class="badge badge-warn">${esc(law.verdict)}</span>
          <span class="card-title text-warn" style="font-size:12.5px;">${esc(
            t("dash.lawsScaled", {
              sym: shortSym(law.symbol),
              pct: Math.round(law.sizeMultiplier * 100),
            })
          )}</span>
        </div>
        <div class="mono text-muted" style="font-size:11.5px;">${esc(reasons)}</div>
      </div>`;
  }
  return "";
}

function verdictMeta(v: DeskReport["verdict"]): { cls: string; label: string } {
  if (v === "GO") return { cls: "badge badge-ok", label: "GO" };
  if (v === "GO_SMALLER") return { cls: "badge badge-warn", label: "GO SMALLER" };
  return { cls: "badge badge-bad", label: "NO-GO" };
}

function buildDeskCardInnerHtml(): string {
  const updatedStr = state.deskUpdatedAt
    ? new Date(state.deskUpdatedAt).toISOString().slice(11, 16) + " UTC"
    : "";

  let bodyHtml = `<div class="text-muted" style="font-size:12.5px;padding:10px 0;">${esc(t("dash.deskEmpty"))}</div>`;
  if (state.deskLoading) {
    bodyHtml = `<div class="candle-loading" style="min-height:110px;"><span class="spinner"></span> ${esc(t("dash.deskRefreshing"))}</div>`;
  } else if (state.deskError) {
    bodyHtml = `<div class="text-bad mono" style="font-size:12px;padding:10px 0;">${esc(state.deskError)}</div>`;
  } else if (state.deskReports.length > 0) {
    bodyHtml = `
      <div class="desk-grid">
        ${state.deskReports
          .map((r) => {
            const vm = verdictMeta(r.verdict);
            const arrow = r.trendDir === "UP" ? "↑" : r.trendDir === "DOWN" ? "↓" : "→";
            const bulls = r.bullPoints
              .slice(0, 3)
              .map((p) => `<li>${esc(p)}</li>`)
              .join("");
            const bears = r.bearPoints
              .slice(0, 3)
              .map((p) => `<li>${esc(p)}</li>`)
              .join("");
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
    <div class="card-header" style="margin-bottom:10px;">
      <div>
        <div class="card-title">${esc(t("dash.deskTitle"))}</div>
        <div class="text-muted" style="font-size:11.5px;margin-top:2px;">${esc(t("dash.deskSubtitle"))}${updatedStr ? ` · ${esc(updatedStr)}` : ""}</div>
      </div>
      <button class="btn btn-sm btn-primary" data-action="refreshDesk" ${state.deskLoading ? "disabled" : ""}>
        ${state.deskLoading ? `<span class="spinner"></span> ${esc(t("dash.deskRefreshing"))}` : esc(t("dash.deskRefresh"))}
      </button>
    </div>
    ${bodyHtml}
  `;
}

export function patchDeskCard(): void {
  const el = document.getElementById("liveDeskCard");
  if (!el) return;
  el.innerHTML = buildDeskCardInnerHtml();
}

function getSessionPillMeta(m: MarketCardSnapshot): { cls: string; text: string } {
  if (m.assetClass === "crypto") return { cls: "badge badge-ok", text: "24/7" };
  return m.sessionOpen
    ? { cls: "badge badge-ok", text: t("dash.sessionOpen") }
    : { cls: "badge badge-warn", text: t("dash.sessionWeekend") };
}

function buildMarketsHtml(snap: CloudSnapshot): string {
  return snap.markets
    .map((m) => {
      state.lastPrices.set(m.symbol, m.lastPrice);
      const hasPos = snap.openPositionsWithMark.find((p) => p.symbol === m.symbol);
      const spreadWarn = m.spreadPct > snap.config.risk.maxAllowedSpreadPct * 0.7;
      const badge = getSessionPillMeta(m);
      return `
        <div class="card market-card" data-market-symbol="${esc(m.symbol)}" data-chart-symbol="${esc(m.symbol)}" title="${esc(t("dash.marketTip"))}">
          <div class="market-head">
            <span class="brand market-sym">${esc(shortSym(m.symbol))}</span>
            <span id="liveSession-${esc(m.symbol)}" class="${badge.cls}">${badge.text}</span>
          </div>
          <div id="livePrice-${esc(m.symbol)}" class="mono market-price">${fmtPrice(m.lastPrice)}</div>
          <div id="liveRegime-${esc(m.symbol)}" class="market-regime-row">${buildRegimePillHtml(snap, m.symbol)}</div>
          <div id="liveSpark-${esc(m.symbol)}" class="market-spark">
            ${buildSparklineSvg(m.sparkline ?? [], m.symbol)}
          </div>
          <div class="mono market-metrics">
            <span id="liveSpread-${esc(m.symbol)}" class="${spreadWarn ? "text-warn" : ""}">Sp ${m.spreadPct.toFixed(3)}%</span>
            <span id="liveFund-${esc(m.symbol)}">Fd ${(m.fundingRate * 100).toFixed(4)}%</span>
          </div>
          <div id="livePos-${esc(m.symbol)}" class="market-pos-row">
            ${buildMarketPosHtml(hasPos)}
          </div>
        </div>
      `;
    })
    .join("");
}

function buildControlsRowHtml(snap: CloudSnapshot): string {
  const { stats } = snap;
  return `
    ${
      stats.paused || stats.killSwitch
        ? `<button class="btn btn-ok" data-action="resume">${esc(t("dash.resumeBot"))}</button>`
        : `<button class="btn" data-action="pause">${esc(t("dash.pauseEntries"))}</button>`
    }
    <button class="btn btn-primary" data-action="openManualModal">${esc(t("dash.manualOrder"))}</button>
    <button id="btnRefreshNow" class="btn" data-action="cycleNow" ${state.isRefreshing ? "disabled" : ""}>
      ${state.isRefreshing ? `<span class="spinner"></span>` : esc(t("common.refresh"))}
    </button>
    <button class="btn btn-danger" data-action="askKill">Kill-Switch</button>
  `;
}

export function renderDashboardHtml(snap: CloudSnapshot, cloudErr: string): string {
  const { stats, config } = snap;
  const errBanner =
    cloudErr && !state.app?.cloudConnected
      ? `<div id="liveCloudErrorSlot" class="card card-danger" style="margin-bottom:14px;display:flex;align-items:center;justify-content:space-between;gap:12px;">
          <div>
            <div class="card-title text-warn">${esc(t("dash.cloudReconnectTitle"))}</div>
            <div class="text-muted mono" style="font-size:11px;">${esc(cloudErr)}</div>
          </div>
          <button class="btn btn-sm" data-action="cycleNow">${esc(t("dash.retryNow"))}</button>
        </div>`
      : `<div id="liveCloudErrorSlot"></div>`;

  const killBanner = stats.killSwitch
    ? `<div id="liveKillBannerSlot" class="card card-danger" style="margin-bottom:14px;display:flex;align-items:center;justify-content:space-between;gap:12px;">
        <div class="card-title text-bad">${esc(t("dash.killBanner", { kill: config.risk.maxDrawdownKillPct }))}</div>
        <button class="btn btn-primary btn-sm" data-action="resume">${esc(t("dash.reviewResume"))}</button>
      </div>`
    : `<div id="liveKillBannerSlot"></div>`;

  return `
    ${errBanner}
    ${killBanner}
    <div id="liveLawsSlot">${buildLawsBannerHtml(snap)}</div>

    <div class="hero-grid">
      <div class="card hero-chart-card">
        <div class="hero-top">
          <div>
            <div class="label-sm">${esc(t("dash.paperEquity"))} · ${esc(snap.profileName)}</div>
            <div class="hero-equity mono">
              <span id="liveEquity" class="money-val">${fmtMoney(stats.equity)}</span>
              <span class="hero-unit">USDT</span>
            </div>
            <div class="hero-sub mono">
              <span id="liveProfit" class="money-val ${stats.netProfitUsdt >= 0 ? "text-ok" : "text-bad"}">
                ${fmtMoney(stats.netProfitUsdt, true)} (${fmtPct(stats.netReturnPct)})
              </span>
              <span id="liveCash" class="text-muted money-val">${esc(t("dash.freeCash", { amount: fmtMoney(stats.cash) }))}</span>
            </div>
          </div>
          <div id="liveClusters" class="cluster-row">${buildClusterPillsHtml(snap)}</div>
        </div>
        <div id="liveChartBox" class="hero-chart-box">
          ${buildInteractiveEquitySvg(snap.equitySeries, config.risk.initialCapital)}
        </div>
      </div>

      <div id="liveGaugesCol" class="gauges-col">
        ${buildGaugesHtml(snap)}
      </div>
    </div>

    <div id="liveMarketsGrid" class="grid-markets">
      ${buildMarketsHtml(snap)}
    </div>

    <div id="liveDeskCard" class="card" style="margin-bottom:14px;">
      ${buildDeskCardInnerHtml()}
    </div>

    <div class="card activity-card">
      <div class="activity-head">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <div class="card-title">${esc(t("dash.controlsTitle"))}</div>
          <span class="badge mono">${esc(config.strategyName)}</span>
        </div>
        <div class="activity-right">
          <div class="feed-filters" role="tablist" aria-label="Filter logs">
            <button class="filter-chip ${state.feedFilter === "all" ? "active" : ""}" data-feed-filter="all">${esc(t("dash.filter.all"))}</button>
            <button class="filter-chip ${state.feedFilter === "trades" ? "active" : ""}" data-feed-filter="trades">${esc(t("dash.filter.trades"))}</button>
            <button class="filter-chip ${state.feedFilter === "system" ? "active" : ""}" data-feed-filter="system">${esc(t("dash.filter.system"))}</button>
          </div>
          <div id="botControlRow" class="btn-row">
            ${buildControlsRowHtml(snap)}
          </div>
        </div>
      </div>
      <div id="liveFeedBox" class="tl-list scroll-thin">
        ${buildCompactFeedHtml(snap.logs, state.feedFilter)}
      </div>
    </div>
  `;
}

export function patchDashboardInPlace(snap: CloudSnapshot, cloudErr: string): boolean {
  const eq = document.getElementById("liveEquity");
  if (!eq) return false;

  const errSlot = document.getElementById("liveCloudErrorSlot");
  if (errSlot) {
    if (cloudErr && !state.app?.cloudConnected) {
      errSlot.className = "card card-danger";
      errSlot.style.cssText =
        "margin-bottom:14px;display:flex;align-items:center;justify-content:space-between;gap:12px;";
      errSlot.innerHTML = `<div><div class="card-title text-warn">${esc(t("dash.cloudReconnectTitle"))}</div><div class="text-muted mono" style="font-size:11px;">${esc(cloudErr)}</div></div><button class="btn btn-sm" data-action="cycleNow">${esc(t("dash.retryNow"))}</button>`;
    } else {
      errSlot.className = "";
      errSlot.style.cssText = "";
      errSlot.innerHTML = "";
    }
  }

  const killSlot = document.getElementById("liveKillBannerSlot");
  if (killSlot) {
    if (snap.stats.killSwitch) {
      killSlot.className = "card card-danger";
      killSlot.style.cssText =
        "margin-bottom:14px;display:flex;align-items:center;justify-content:space-between;gap:12px;";
      killSlot.innerHTML = `<div class="card-title text-bad">${esc(t("dash.killBanner", { kill: snap.config.risk.maxDrawdownKillPct }))}</div><button class="btn btn-primary btn-sm" data-action="resume">${esc(t("dash.reviewResume"))}</button>`;
    } else {
      killSlot.className = "";
      killSlot.style.cssText = "";
      killSlot.innerHTML = "";
    }
  }

  const lawsSlot = document.getElementById("liveLawsSlot");
  if (lawsSlot) lawsSlot.innerHTML = buildLawsBannerHtml(snap);

  const { stats, config, markets, openPositionsWithMark } = snap;
  animateNumber(eq, stats.equity, (v) => fmtMoney(v));

  const prof = document.getElementById("liveProfit");
  if (prof) {
    prof.className = `money-val ${stats.netProfitUsdt >= 0 ? "text-ok" : "text-bad"}`;
    {
    const base = stats.netProfitUsdt || 0;
    animateNumber(prof, base, (v) => `${fmtMoney(v, true)} (${fmtPct(base !== 0 ? stats.netReturnPct * (v / base) : stats.netReturnPct)})`);
    }
  }
  const cash = document.getElementById("liveCash");
  if (cash) cash.textContent = t("dash.freeCash", { amount: fmtMoney(stats.cash) });

  const clusters = document.getElementById("liveClusters");
  if (clusters) clusters.innerHTML = buildClusterPillsHtml(snap);

  const chartBox = document.getElementById("liveChartBox");
  if (chartBox) chartBox.innerHTML = buildInteractiveEquitySvg(snap.equitySeries, config.risk.initialCapital);

  const gauges = document.getElementById("liveGaugesCol");
  if (gauges) gauges.innerHTML = buildGaugesHtml(snap);

  const mktGrid = document.getElementById("liveMarketsGrid");
  if (mktGrid) {
    const existingKeys = Array.from(mktGrid.querySelectorAll<HTMLElement>("[data-market-symbol]"))
      .map((n) => n.dataset.marketSymbol || "")
      .join(",");
    const nextKeys = markets.map((m) => m.symbol).join(",");
    if (existingKeys !== nextKeys) {
      mktGrid.innerHTML = buildMarketsHtml(snap);
    } else {
      for (const m of markets) {
        const pEl = document.getElementById(`livePrice-${m.symbol}`);
        if (pEl) {
          const prev = state.lastPrices.get(m.symbol) ?? m.lastPrice;
          animateNumber(pEl, m.lastPrice, fmtPrice, 450);
          if (prev > 0 && m.lastPrice !== prev) {
            pEl.classList.remove("tick-up", "tick-down");
            void pEl.offsetWidth;
            pEl.classList.add(m.lastPrice > prev ? "tick-up" : "tick-down");
            flashCard(pEl.closest(".market-card"), m.lastPrice > prev ? "up" : "down");
          }
          state.lastPrices.set(m.symbol, m.lastPrice);
        }
        const sessEl = document.getElementById(`liveSession-${m.symbol}`);
        if (sessEl) {
          const b = getSessionPillMeta(m);
          sessEl.className = b.cls;
          sessEl.textContent = b.text;
        }
        const regEl = document.getElementById(`liveRegime-${m.symbol}`);
        if (regEl) regEl.innerHTML = buildRegimePillHtml(snap, m.symbol);
        const sparkEl = document.getElementById(`liveSpark-${m.symbol}`);
        if (sparkEl) sparkEl.innerHTML = buildSparklineSvg(m.sparkline ?? [], m.symbol);

        const spEl = document.getElementById(`liveSpread-${m.symbol}`);
        if (spEl) {
          spEl.className = m.spreadPct > config.risk.maxAllowedSpreadPct * 0.7 ? "text-warn" : "";
          spEl.textContent = `Sp ${m.spreadPct.toFixed(3)}%`;
        }
        const fnEl = document.getElementById(`liveFund-${m.symbol}`);
        if (fnEl) fnEl.textContent = `Fd ${(m.fundingRate * 100).toFixed(4)}%`;

        const posSlot = document.getElementById(`livePos-${m.symbol}`);
        if (posSlot) {
          posSlot.innerHTML = buildMarketPosHtml(
            openPositionsWithMark.find((p) => p.symbol === m.symbol)
          );
        }
      }
    }
  }

  const ctrl = document.getElementById("botControlRow");
  if (ctrl) ctrl.innerHTML = buildControlsRowHtml(snap);

  const feed = document.getElementById("liveFeedBox");
  if (feed) feed.innerHTML = buildCompactFeedHtml(snap.logs, state.feedFilter);

  return true;
}
