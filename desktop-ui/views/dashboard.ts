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
import { state } from "../state.ts";
import type { CloudSnapshot, MarketCardSnapshot, OpenPositionWithMark } from "../types.ts";
import { buildTelegramChatFeedHtml, computeTelegramFeedKey } from "./telegram.ts";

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
        <div class="gauge-title">Drawdown Guard</div>
        <div class="gauge-detail mono">Throttle -${config.risk.drawdownThrottlePct}% · Kill -${killLimit}%</div>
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
        <div class="gauge-title">Validação Paper</div>
        <div class="gauge-detail mono">Posições ${snap.openPositionsWithMark.length}/${config.risk.maxConcurrentPositions} · ${config.risk.maxLeverage}x máx</div>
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
        <div class="gauge-title">Performance</div>
        <div class="gauge-detail mono">${stats.winRatePct.toFixed(0)}% WR · ${stats.closedCount} trades</div>
      </div>
    </div>
  `;
}

function buildMarketPosHtml(hasPos: OpenPositionWithMark | undefined): string {
  if (!hasPos) {
    return `<span class="text-faint" style="font-size:11px;">Sem posição</span>`;
  }
  return `
    <div style="display:flex;align-items:center;justify-content:space-between;width:100%;">
      <span class="badge ${hasPos.side === "LONG" ? "badge-ok" : "badge-bad"}">${hasPos.side} ${hasPos.leverage}x</span>
      <span class="mono ${hasPos.unrealizedPnl >= 0 ? "text-ok" : "text-bad"}" style="font-weight:600;font-size:11.5px;">
        ${fmtMoney(hasPos.unrealizedPnl, true)} USDT
      </span>
    </div>
  `;
}

function getSessionPillMeta(m: MarketCardSnapshot): { cls: string; text: string } {
  if (m.assetClass === "crypto") return { cls: "badge badge-ok", text: "24/7" };
  return m.sessionOpen
    ? { cls: "badge badge-ok", text: "ABERTO" }
    : { cls: "badge badge-warn", text: "FDS" };
}

function buildMarketsHtml(snap: CloudSnapshot): string {
  return snap.markets
    .map((m) => {
      state.lastPrices.set(m.symbol, m.lastPrice);
      const hasPos = snap.openPositionsWithMark.find((p) => p.symbol === m.symbol);
      const spreadWarn = m.spreadPct > snap.config.risk.maxAllowedSpreadPct * 0.7;
      const badge = getSessionPillMeta(m);
      return `
        <div class="card market-card" data-market-symbol="${esc(m.symbol)}" data-chart-symbol="${esc(m.symbol)}" title="Clica para ver o gráfico de velas">
          <div class="market-head">
            <span class="brand market-sym">${esc(shortSym(m.symbol))}</span>
            <span id="liveSession-${esc(m.symbol)}" class="${badge.cls}">${badge.text}</span>
          </div>
          <div id="livePrice-${esc(m.symbol)}" class="mono market-price">${fmtPrice(m.lastPrice)}</div>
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

function buildTelegramMiniHtml(snap: CloudSnapshot): string {
  const bot = snap.telegramBot ?? {
    online: snap.telegramConnected,
    username: "your_trading_bot",
    displayName: "MEXC Quant Bot",
    linked: snap.telegramLinked,
  };
  const onlineDot = bot.online ? "ok" : "bad";
  const stateBadge =
    bot.online && bot.linked
      ? `<span class="badge badge-ok">Ativo &amp; Ligado</span>`
      : bot.online
      ? `<span class="badge badge-warn">Online · Por ligar</span>`
      : `<span class="badge badge-bad">Offline</span>`;

  return `
    <div class="tg-mini-head">
      <div class="tg-mini-id">
        <div class="tg-avatar-wrap">
          <img src="./logo.png" alt="Telegram Bot" />
          <span class="status-dot ${onlineDot} tg-avatar-dot"></span>
        </div>
        <div>
          <div class="brand" style="font-weight:600;font-size:13.5px;">${esc(bot.displayName)}</div>
          <div class="mono text-muted" style="font-size:11px;">@${esc(bot.username)}</div>
        </div>
      </div>
      ${stateBadge}
    </div>

    ${
      bot.linked
        ? `${buildTelegramChatFeedHtml(snap, true)}
          <div class="tg-linked-row">
            <span class="text-muted" style="font-size:12px;">Espelho em direto · @${esc(bot.username)}</span>
            <button class="btn btn-sm" data-action="openTelegram">Abrir Telegram</button>
          </div>`
        : `<div class="tg-link-box">
            <span class="mono" style="font-weight:600;font-size:12.5px;">/link ${esc(snap.telegramLinkCode || "------")}</span>
            <div class="btn-row">
              <button class="btn btn-sm btn-primary" data-copy="/link ${esc(snap.telegramLinkCode || "")}">Copiar</button>
              <button class="btn btn-sm" data-action="openTelegram">Abrir</button>
            </div>
          </div>`
    }
  `;
}

function buildControlsRowHtml(snap: CloudSnapshot): string {
  const { stats } = snap;
  return `
    ${
      stats.paused || stats.killSwitch
        ? `<button class="btn btn-ok" data-action="resume">Retomar Bot</button>`
        : `<button class="btn" data-action="pause">Pausar Entradas</button>`
    }
    <button class="btn btn-primary" data-action="openManualModal">Ordem Manual</button>
    <button id="btnRefreshNow" class="btn" data-action="cycleNow" ${state.isRefreshing ? "disabled" : ""}>
      ${state.isRefreshing ? `<span class="spinner"></span>` : "Atualizar"}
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
            <div class="card-title text-warn">A reconectar ao servidor Cloud...</div>
            <div class="text-muted mono" style="font-size:11px;">${esc(cloudErr)}</div>
          </div>
          <button class="btn btn-sm" data-action="cycleNow">Tentar agora</button>
        </div>`
      : `<div id="liveCloudErrorSlot"></div>`;

  const killBanner = stats.killSwitch
    ? `<div id="liveKillBannerSlot" class="card card-danger" style="margin-bottom:14px;display:flex;align-items:center;justify-content:space-between;gap:12px;">
        <div class="card-title text-bad">KILL-SWITCH (-${config.risk.maxDrawdownKillPct}%) — Entradas bloqueadas</div>
        <button class="btn btn-primary btn-sm" data-action="resume">Rever &amp; Retomar</button>
      </div>`
    : `<div id="liveKillBannerSlot"></div>`;

  return `
    ${errBanner}
    ${killBanner}

    <div class="hero-grid">
      <div class="card hero-chart-card">
        <div class="hero-top">
          <div>
            <div class="label-sm">Equity Paper · ${esc(snap.profileName)}</div>
            <div class="hero-equity mono">
              <span id="liveEquity">${fmtMoney(stats.equity)}</span>
              <span class="hero-unit">USDT</span>
            </div>
            <div class="hero-sub mono">
              <span id="liveProfit" class="${stats.netProfitUsdt >= 0 ? "text-ok" : "text-bad"}">
                ${fmtMoney(stats.netProfitUsdt, true)} (${fmtPct(stats.netReturnPct)})
              </span>
              <span id="liveCash" class="text-muted">· Livre ${fmtMoney(stats.cash)}</span>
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

    <div class="bottom-grid">
      <div class="card">
        <div class="card-header" style="margin-bottom:10px;">
          <div class="card-title">Controlo &amp; Atividade</div>
          <span class="badge mono">${esc(config.strategyName)}</span>
        </div>
        <div id="botControlRow" class="btn-row" style="margin-bottom:12px;">
          ${buildControlsRowHtml(snap)}
        </div>
        <div id="liveFeedBox" class="feed-list">
          ${buildCompactFeedHtml(snap.logs)}
        </div>
      </div>

      <div id="liveTelegramMiniCard" class="card tg-mini-card" data-tg-key="${esc(computeTelegramFeedKey(snap))}">
        ${buildTelegramMiniHtml(snap)}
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
      errSlot.innerHTML = `<div><div class="card-title text-warn">A reconectar ao servidor Cloud...</div><div class="text-muted mono" style="font-size:11px;">${esc(cloudErr)}</div></div><button class="btn btn-sm" data-action="cycleNow">Tentar agora</button>`;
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
      killSlot.innerHTML = `<div class="card-title text-bad">KILL-SWITCH (-${snap.config.risk.maxDrawdownKillPct}%) — Entradas bloqueadas</div><button class="btn btn-primary btn-sm" data-action="resume">Rever &amp; Retomar</button>`;
    } else {
      killSlot.className = "";
      killSlot.style.cssText = "";
      killSlot.innerHTML = "";
    }
  }

  const { stats, config, markets, openPositionsWithMark } = snap;
  animateNumber(eq, stats.equity, (v) => fmtMoney(v));

  const prof = document.getElementById("liveProfit");
  if (prof) {
    prof.className = stats.netProfitUsdt >= 0 ? "text-ok" : "text-bad";
    {
    const base = stats.netProfitUsdt || 0;
    animateNumber(prof, base, (v) => `${fmtMoney(v, true)} (${fmtPct(base !== 0 ? stats.netReturnPct * (v / base) : stats.netReturnPct)})`);
    }
  }
  const cash = document.getElementById("liveCash");
  if (cash) cash.textContent = `· Livre ${fmtMoney(stats.cash)}`;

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
  if (feed) feed.innerHTML = buildCompactFeedHtml(snap.logs);

  const tgCard = document.getElementById("liveTelegramMiniCard");
  if (tgCard) {
    const nextTgKey = computeTelegramFeedKey(snap);
    if (tgCard.dataset.tgKey !== nextTgKey) {
      tgCard.dataset.tgKey = nextTgKey;
      tgCard.innerHTML = buildTelegramMiniHtml(snap);
      const canvas = tgCard.querySelector<HTMLElement>(".tg-chat-canvas");
      if (canvas) canvas.scrollTop = canvas.scrollHeight;
    }
  }

  return true;
}
