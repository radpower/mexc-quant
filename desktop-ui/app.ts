import { installChartCrosshair } from "./charts.ts";
import { closeCandleModal, isCandleModalOpen, openCandleModal } from "./chartModal.ts";
import {
  animateNumber,
  detectTradeAlerts,
  fireAlert,
  installTooltips,
  playChime,
  setAlertsEnabled,
  showToast,
  tickCountdown,
} from "./extras.ts";
import { buildCompactFeedHtml, esc, fmtMoney, ICONS } from "./format.ts";
import {
  backend,
  fallbackSession,
  resetSessionState,
  state,
  TAB_ORDER,
  TAB_TITLES,
  type TabId,
  type ThemeId,
} from "./state.ts";
import type { CloudSnapshot } from "./types.ts";
import { syncUpdateUi } from "./updaterUi.ts";
import {
  dismissSplashOverlay,
  mountAuthShell,
  renderSplashOverlay,
  syncAuthShellUi,
} from "./views/auth.ts";
import { patchDashboardInPlace, renderDashboardHtml } from "./views/dashboard.ts";
import { patchPositionsInPlace, renderPositionsHtml } from "./views/positions.ts";
import {
  patchSimulator,
  renderSimulatorHtml,
  resetSimSliders,
  simParams,
} from "./views/analytics.ts";
import { collectSettingsPatch, renderSettingsHtml } from "./views/settings.ts";
import { patchTelegramInPlace, renderTelegramHtml } from "./views/telegram.ts";
import {
  buildTradingViewUrl,
  patchTradingViewInPlace,
  renderTradingViewHtml,
  resolveTvSymbol,
} from "./views/tradingview.ts";

function applyTheme(next: ThemeId): void {
  state.theme = next;
  localStorage.setItem("mexc-quant-theme", next);
  if (next === "obsidian") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", next);

  const popThemeBtn = document.getElementById("popThemeLabel");
  if (popThemeBtn) popThemeBtn.textContent = `Tema: ${state.theme.toUpperCase()} (trocar)`;
}

async function syncMaxButtonIcon(): Promise<void> {
  try {
    const maximized = await backend.window.isMaximized();
    document.querySelectorAll<HTMLButtonElement>(".win-max-btn").forEach((btn) => {
      btn.innerHTML = maximized ? ICONS.restore : ICONS.max;
      btn.title = maximized ? "Restaurar" : "Maximizar";
    });
  } catch {
    // Ignore
  }
}

function getStatusMeta(snap: CloudSnapshot): { label: string; dotClass: string } {
  const { stats } = snap;
  if (!state.app?.cloudConnected) return { label: "CLOUD OFFLINE", dotClass: "warn" };
  if (stats.killSwitch) return { label: `${snap.profileName.toUpperCase()} · KILL`, dotClass: "bad" };
  if (stats.paused) return { label: `${snap.profileName.toUpperCase()} · PAUSADO`, dotClass: "warn" };
  if (stats.throttled) return { label: `${snap.profileName.toUpperCase()} · -50%`, dotClass: "warn" };
  return { label: `${snap.profileName.toUpperCase()} · 24/7`, dotClass: "ok" };
}

function mountAppShell(snap: CloudSnapshot): void {
  const root = document.getElementById("root");
  if (!root) return;
  state.mountedShell = "app";

  root.innerHTML = `
    <div class="app-shell">
      <aside class="rail" data-tauri-drag-region>
        <button class="rail-logo" data-tab="dashboard" title="MEXC Quant" aria-label="Dashboard">
          <img src="./logo.png" alt="MEXC Quant" />
        </button>

        <nav class="rail-tray" role="tablist" aria-label="Navegação">
          <div id="railIndicator" class="rail-indicator"></div>
          <button class="rail-btn" data-tab="dashboard" title="Dashboard">${ICONS.dashboard}</button>
          <button class="rail-btn" data-tab="positions" title="Posições &amp; Histórico">${ICONS.positions}</button>
          <button class="rail-btn" data-tab="simulator" title="Simulador de Risco">${SIM_ICON}</button>
          <button class="rail-btn" data-tab="tradingview" title="TradingView">${TV_ICON}</button>
          <button class="rail-btn" data-tab="telegram" title="Telegram Bot">${ICONS.telegram}</button>
          <button class="rail-btn" data-tab="settings" title="Definições">${ICONS.settings}</button>
        </nav>

        <div class="rail-footer">
          <button class="rail-btn" data-action="cycleTheme" title="Mudar Tema">${ICONS.theme}</button>
          <button id="railAvatarBtn" class="avatar-btn" data-action="toggleAccountPopover" title="Conta">A</button>
          <div id="railStatusDot" class="status-dot"></div>
        </div>
      </aside>

      <div class="main-area">
        <div class="ambient-glow"></div>

        <header class="topbar" data-tauri-drag-region>
          <div class="topbar-left" data-tauri-drag-region>
            <span id="topbarTitle" class="topbar-title">Dashboard</span>
            <span id="topbarStrategy" class="topbar-sub"></span>
          </div>

          <div class="topbar-right">
            <div id="topbarUpdateSlot"></div>
            <div id="topbarScan" class="scan-pill" title="Tempo até ao próximo ciclo do bot na Cloud">
              <svg width="18" height="18" viewBox="0 0 20 20"><circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" stroke-opacity=".18" stroke-width="2"/><circle id="topbarScanRing" cx="10" cy="10" r="8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-dasharray="50.27" stroke-dashoffset="50.27" transform="rotate(-90 10 10)"/></svg>
              <span id="topbarScanLabel" class="mono">Scan --:--</span>
            </div>
            <div class="status-pill">
              <span id="topbarDot" class="status-dot"></span>
              <span id="topbarStatus">24/7</span>
            </div>
            <div id="topbarEquity" class="status-pill mono">1,000.00 USDT</div>
            <div class="win-controls">
              <button class="win-btn" data-win="min" title="Minimizar">${ICONS.min}</button>
              <button class="win-btn win-max-btn" data-win="max" title="Maximizar">${ICONS.max}</button>
              <button class="win-btn close" data-win="close" title="Fechar">${ICONS.close}</button>
            </div>
          </div>
        </header>

        <main id="viewport" class="viewport scroll-thin"></main>
      </div>
    </div>

    <div id="accountPopover" class="account-popover">
      <div style="display:flex;align-items:center;gap:10px;padding-bottom:10px;border-bottom:1px solid var(--color-line);">
        <div id="popAvatar" class="avatar-btn" style="width:34px;height:34px;pointer-events:none;">A</div>
        <div style="min-width:0;">
          <div id="popName" class="brand" style="font-weight:600;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;"></div>
          <div id="popMeta" class="mono text-faint" style="font-size:11px;"></div>
        </div>
      </div>
      <div id="popLinkSlot"></div>
      <div style="display:flex;flex-direction:column;gap:6px;margin-top:10px;">
        <button id="popUpdateBtn" class="btn btn-sm" style="justify-content:flex-start;" data-action="checkUpdates"></button>
        <button id="popThemeLabel" class="btn btn-sm" style="justify-content:flex-start;" data-action="cycleTheme">Tema: ${state.theme.toUpperCase()} (trocar)</button>
        <button class="btn btn-danger btn-sm" style="justify-content:flex-start;" data-action="logout">Terminar Sessão</button>
      </div>
    </div>

    <div id="modalBackdrop" class="modal-backdrop" role="dialog" aria-modal="true">
      <div id="modalCard" class="modal-card"></div>
    </div>
  `;

  syncShellChrome(snap);
  renderActiveTab(snap, "enter");
  syncUpdateUi();
  void syncMaxButtonIcon();
}

function syncAccountPopover(snap: CloudSnapshot): void {
  const pop = document.getElementById("accountPopover");
  if (!pop) return;
  const displayName = snap.profileName || snap.username || "A";

  const avatar = document.getElementById("popAvatar");
  if (avatar) avatar.textContent = displayName.charAt(0).toUpperCase();
  const nameEl = document.getElementById("popName");
  if (nameEl) nameEl.textContent = displayName;
  const metaEl = document.getElementById("popMeta");
  if (metaEl) metaEl.textContent = `@${snap.username} · Cloud 24/7`;

  const linkSlot = document.getElementById("popLinkSlot");
  if (linkSlot) {
    const code = !snap.telegramLinked && snap.telegramLinkCode ? snap.telegramLinkCode : "";
    if (linkSlot.dataset.linkCode !== code) {
      linkSlot.dataset.linkCode = code;
      linkSlot.innerHTML = code
        ? `<div style="margin-top:10px;padding:8px 10px;border-radius:10px;background:var(--color-panel);border:1px solid var(--color-line);">
            <div class="text-muted" style="font-size:11px;">Ligar Telegram:</div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:5px;">
              <span class="mono selectable" style="font-size:12px;font-weight:600;">/link ${esc(code)}</span>
              <button class="btn btn-sm" data-copy="/link ${esc(code)}">Copiar</button>
            </div>
          </div>`
        : "";
    }
  }

  pop.classList.toggle("open", state.accountPopoverOpen);
}

function syncShellChrome(snap: CloudSnapshot): void {
  const tabIdx = Math.max(0, TAB_ORDER.indexOf(state.activeTab));
  const indicator = document.getElementById("railIndicator");
  if (indicator) {
    indicator.style.transform = `translate3d(0, ${tabIdx * 43}px, 0)`;
  }

  document.querySelectorAll<HTMLElement>(".rail-tray .rail-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === state.activeTab);
  });

  const titleEl = document.getElementById("topbarTitle");
  if (titleEl) titleEl.textContent = TAB_TITLES[state.activeTab];

  const stratEl = document.getElementById("topbarStrategy");
  if (stratEl) stratEl.textContent = `${snap.config.strategyName} · 1h/4h`;

  const { label, dotClass } = getStatusMeta(snap);
  const statusEl = document.getElementById("topbarStatus");
  if (statusEl) statusEl.textContent = label;

  for (const dotId of ["topbarDot", "railStatusDot"]) {
    const d = document.getElementById(dotId);
    if (d) d.className = `status-dot ${dotClass}`;
  }

  const eqEl = document.getElementById("topbarEquity");
  if (eqEl) animateNumber(eqEl, snap.stats.equity, (v) => `${fmtMoney(v)} USDT`);

  const avatarBtn = document.getElementById("railAvatarBtn");
  if (avatarBtn) {
    avatarBtn.textContent = (snap.profileName || "A").charAt(0).toUpperCase();
  }

  syncAccountPopover(snap);
}

function syncModal(): void {
  const backdrop = document.getElementById("modalBackdrop");
  const card = document.getElementById("modalCard");
  if (!backdrop || !card) return;
  if (!state.confirmModal) {
    backdrop.classList.remove("open");
    return;
  }
  const m = state.confirmModal;
  const bodyHtml = m.bodyHtml
    ? m.bodyHtml
    : `<div class="text-muted" style="margin-top:8px;font-size:12.5px;line-height:1.5;">${esc(m.body)}</div>`;
  const actionsHtml = m.hideActions
    ? ""
    : `<div class="btn-row" style="justify-content:flex-end;margin-top:18px;">
        <button class="btn" data-action="cancelModal">Cancelar</button>
        <button class="btn ${m.danger ? "btn-danger" : "btn-primary"}" data-action="confirmModal">${esc(m.confirmLabel)}</button>
      </div>`;
  card.innerHTML = `
    <div class="brand" style="font-size:15px;font-weight:600;">${esc(m.title)}</div>
    ${bodyHtml}
    ${actionsHtml}
  `;
  backdrop.classList.add("open");
}

function renderActiveTab(
  snap: CloudSnapshot,
  transition: "none" | "enter" | "from-right" | "from-left" = "enter"
): void {
  const vp = document.getElementById("viewport");
  if (!vp) return;
  const err = state.app?.cloudError || "";
  let inner = "";
  if (state.activeTab === "dashboard") inner = renderDashboardHtml(snap, err);
  else if (state.activeTab === "positions") inner = renderPositionsHtml(snap);
  else if (state.activeTab === "simulator") inner = renderSimulatorHtml(snap);
  else if (state.activeTab === "tradingview") inner = renderTradingViewHtml(state.tvSymbol, state.tvInterval);
  else if (state.activeTab === "telegram") inner = renderTelegramHtml(snap);
  else inner = renderSettingsHtml(snap);

  const animCls =
    transition === "from-right"
      ? "tab-from-right"
      : transition === "from-left"
      ? "tab-from-left"
      : transition === "enter"
      ? "view-enter"
      : "";

  vp.innerHTML = `<div class="${animCls}">${inner}</div>`;
  vp.scrollTop = 0;

  if (state.activeTab === "settings") {
    syncUpdateUi();
  }
  if (state.activeTab === "simulator") patchSimulator(snap);
  if (state.activeTab === "telegram" || state.activeTab === "dashboard") {
    requestAnimationFrame(() => {
      vp.querySelectorAll<HTMLElement>(".tg-chat-canvas").forEach((c) => {
        c.scrollTop = c.scrollHeight;
      });
    });
  }
}

function renderAll(forceTabRemount = false): void {
  const appState = state.app;
  if (!appState) return;

  if (!appState.authenticated || !appState.snapshot) {
    if (state.mountedShell !== "auth") mountAuthShell();
    else syncAuthShellUi();
    syncUpdateUi();
    return;
  }

  const snap = appState.snapshot;
  if (state.mountedShell !== "app") {
    mountAppShell(snap);
    return;
  }

  syncShellChrome(snap);
  syncUpdateUi();

  if (forceTabRemount) {
    const curIdx = TAB_ORDER.indexOf(state.activeTab);
    const dir =
      curIdx > state.prevTabIdx ? "from-right" : curIdx < state.prevTabIdx ? "from-left" : "enter";
    state.prevTabIdx = curIdx;
    renderActiveTab(snap, dir);
  } else if (state.activeTab === "dashboard") {
    if (!patchDashboardInPlace(snap, appState.cloudError)) renderActiveTab(snap, "none");
  } else if (state.activeTab === "positions") {
    if (!patchPositionsInPlace(snap)) renderActiveTab(snap, "none");
  } else if (state.activeTab === "simulator") {
    if (!patchSimulator(snap)) renderActiveTab(snap, "none");
  } else if (state.activeTab === "tradingview") {
    if (!patchTradingViewInPlace()) renderActiveTab(snap, "none");
  } else if (state.activeTab === "telegram") {
    if (!patchTelegramInPlace(snap)) renderActiveTab(snap, "none");
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = window.setTimeout(() => reject(new Error(msg)), ms);
    p.then(
      (v) => {
        window.clearTimeout(t);
        resolve(v);
      },
      (e) => {
        window.clearTimeout(t);
        reject(e);
      }
    );
  });
}

async function runUpdateCheck(): Promise<void> {
  if (state.updateBusy) return;
  state.accountPopoverOpen = false;
  document.getElementById("accountPopover")?.classList.remove("open");
  state.updateBannerDismissed = false;
  state.updateBusy = "check";
  if (state.app) state.app.updater = { ...state.app.updater, status: "checking", error: null };
  syncUpdateUi();
  showToast("A verificar atualizações no GitHub…");
  try {
    const nextUpd = await withTimeout(
      backend.checkForUpdates(),
      30000,
      "Tempo esgotado ao contactar o GitHub. Tenta novamente."
    );
    if (state.app) state.app.updater = nextUpd;
    state.updateBusy = null;
    syncUpdateUi();
    if (nextUpd.status === "available" && nextUpd.latestVersion) {
      showToast(`Nova versão v${nextUpd.latestVersion} disponível!`);
    } else if (nextUpd.status === "error") {
      showToast(nextUpd.error || "Não foi possível verificar atualizações.");
    } else {
      showToast("Já estás na versão mais recente" + (nextUpd.currentVersion ? ` (v${nextUpd.currentVersion})` : "") + ".");
    }
  } catch (err) {
    if (state.app) {
      state.app.updater = {
        ...state.app.updater,
        status: "error",
        error: err instanceof Error ? err.message : String(err),
      };
    }
    showToast(`Erro ao verificar: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    state.updateBusy = null;
    syncUpdateUi();
  }
}

async function runUpdateInstall(): Promise<void> {
  if (state.updateBusy === "install") return;
  state.updateBannerDismissed = false;
  state.updateBusy = "install";
  syncUpdateUi();
  showToast("A iniciar a atualização… a app vai reiniciar.");
  try {
    const res = await backend.installUpdate();
    if (!res.ok) showToast(res.message || "Falha ao instalar a atualização.");
  } catch (err) {
    showToast(`Erro ao atualizar: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    state.updateBusy = null;
    syncUpdateUi();
  }
}

function switchTab(nextTab: TabId): void {
  if (nextTab === state.activeTab) return;
  state.activeTab = nextTab;
  state.settingsDirty = false;
  renderAll(true);
}

installChartCrosshair();
installTooltips();
window.setInterval(tickCountdown, 1000);

const SIM_ICON = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3"/><path d="M1.5 14h5M9.5 8h5M17.5 16h5"/></svg>`;
const TV_ICON = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 17l6-6 4 4 8-8"/><path d="M17 7h4v4"/></svg>`;

document.addEventListener("pointermove", (e) => {
  const card = (e.target as HTMLElement | null)?.closest<HTMLElement>(".gauge-card, .market-card, .hero-chart-card");
  if (!card) return;
  const r = card.getBoundingClientRect();
  card.style.setProperty("--mx", `${(e.clientX - r.left).toFixed(0)}px`);
  card.style.setProperty("--my", `${(e.clientY - r.top).toFixed(0)}px`);
});

document.addEventListener("input", (e) => {
  const target = e.target as HTMLElement;
  if (target.id === "simRisk" || target.id === "simLev") {
    if (state.app?.snapshot) patchSimulator(state.app.snapshot);
    return;
  }
  if (target.id === "cfgAlerts") {
    const on = (target as HTMLInputElement).checked;
    setAlertsEnabled(on);
    if (on) playChime("open");
    showToast(on ? "Alertas sonoros & notificações ativados." : "Alertas desativados.");
    return;
  }
  if (state.activeTab === "settings" && target.closest("#viewport")) {
    state.settingsDirty = true;
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (isCandleModalOpen()) {
    closeCandleModal();
  } else if (state.confirmModal) {
    state.confirmModal = null;
    syncModal();
  } else if (state.accountPopoverOpen) {
    state.accountPopoverOpen = false;
    document.getElementById("accountPopover")?.classList.remove("open");
  }
});

document.addEventListener("submit", async (e) => {
  const form = e.target as HTMLFormElement;
  if (form.id !== "authForm") return;
  e.preventDefault();
  if (state.authLoading) return;

  const username = (document.getElementById("authUsername") as HTMLInputElement)?.value.trim() ?? "";
  const password = (document.getElementById("authPassword") as HTMLInputElement)?.value ?? "";
  const rememberMe = (document.getElementById("authRemember") as HTMLInputElement)?.checked ?? true;
  const serverUrl = (document.getElementById("authServerUrl") as HTMLInputElement)?.value.trim() ?? "";
  const name = (document.getElementById("authName") as HTMLInputElement)?.value.trim() ?? "";
  const capital = Number((document.getElementById("authCapital") as HTMLInputElement)?.value) || 1000;

  state.authLoading = true;
  state.authError = "";
  syncAuthShellUi();

  try {
    const canCreate = state.app?.session.canCreateAccount ?? true;
    const res =
      canCreate && state.authMode === "register"
        ? await backend.register({
            username,
            password,
            name: name || undefined,
            initialCapital: capital,
            rememberMe,
            serverUrl: serverUrl || undefined,
          })
        : await backend.login({
            username,
            password,
            rememberMe,
            serverUrl: serverUrl || undefined,
          });

    resetSessionState();
    state.app = res;
    showToast(`Bem-vindo, ${res.snapshot?.profileName || username}!`);
    renderAll(true);
  } catch (err) {
    state.authError = String(err);
  } finally {
    state.authLoading = false;
    if (state.mountedShell === "auth") syncAuthShellUi();
  }
});

document.addEventListener("click", async (e) => {
  const rawTarget = e.target as HTMLElement;

  if (state.confirmModal && rawTarget.id === "modalBackdrop") {
    state.confirmModal = null;
    syncModal();
    return;
  }

  if (
    state.accountPopoverOpen &&
    !rawTarget.closest("#accountPopover") &&
    !rawTarget.closest('[data-action="toggleAccountPopover"]')
  ) {
    state.accountPopoverOpen = false;
    document.getElementById("accountPopover")?.classList.remove("open");
  }

  const el = rawTarget.closest<HTMLElement>(
    "[data-tab],[data-action],[data-win],[data-close-symbol],[data-auth-mode],[data-copy],[data-chart-symbol],[data-tv-symbol],[data-tv-interval],[data-tg-cb],[data-feed-filter]"
  );
  if (!el) return;

  try {
    const copyText = el.dataset.copy;
    if (copyText) {
      await navigator.clipboard.writeText(copyText);
      showToast(`Copiado: ${copyText}`);
      return;
    }

    const modeSwitch = el.dataset.authMode as "login" | "register" | undefined;
    if (modeSwitch) {
      state.authMode = modeSwitch;
      state.authError = "";
      syncAuthShellUi();
      return;
    }

    const winCmd = el.dataset.win;
    if (winCmd === "min") {
      await backend.window.minimize();
      return;
    }
    if (winCmd === "max") {
      await backend.window.toggleMaximize();
      await syncMaxButtonIcon();
      return;
    }
    if (winCmd === "close") {
      await backend.window.close();
      return;
    }

    const tab = el.dataset.tab as TabId | undefined;
    if (tab && tab !== state.activeTab) {
      if (state.activeTab === "settings" && state.settingsDirty) {
        state.confirmModal = {
          title: "Descartar alterações não guardadas?",
          body: "Tens alterações nas Definições que ainda não foram guardadas.",
          confirmLabel: "Descartar e Mudar",
          danger: true,
          onConfirm: async () => {
            switchTab(tab);
          },
        };
        syncModal();
        return;
      }
      switchTab(tab);
      return;
    }

    const closeSym = el.dataset.closeSymbol;
    if (closeSym) {
      state.confirmModal = {
        title: `Fechar posição ${closeSym}?`,
        body: "Fecha imediatamente esta posição ao preço de mercado atual.",
        confirmLabel: `Fechar ${closeSym}`,
        danger: true,
        onConfirm: async () => {
          state.app = await backend.botAction("close-position", { symbol: closeSym });
          showToast(`Posição ${closeSym} fechada.`);
        },
      };
      syncModal();
      return;
    }

    const chartSym = el.dataset.chartSymbol;
    if (chartSym && !el.dataset.action) {
      void openCandleModal(chartSym);
      return;
    }

    const tvSym = el.dataset.tvSymbol;
    const tvInt = el.dataset.tvInterval;
    if (tvSym || tvInt) {
      if (tvSym) state.tvSymbol = tvSym;
      if (tvInt) state.tvInterval = tvInt;
      document.querySelectorAll<HTMLElement>("[data-tv-symbol]").forEach((btn) => {
        btn.classList.toggle("btn-primary", btn.dataset.tvSymbol === state.tvSymbol);
      });
      document.querySelectorAll<HTMLElement>("[data-tv-interval]").forEach((btn) => {
        btn.classList.toggle("btn-primary", btn.dataset.tvInterval === state.tvInterval);
      });
      const badge = document.getElementById("tvActiveBadge");
      if (badge) badge.textContent = resolveTvSymbol(state.tvSymbol).tvSymbol;
      const frame = document.getElementById("tvFrame") as HTMLIFrameElement | null;
      if (frame) frame.src = buildTradingViewUrl(state.tvSymbol, state.tvInterval);
      return;
    }

    const feedFilter = el.dataset.feedFilter as "all" | "trades" | "system" | undefined;
    if (feedFilter) {
      state.feedFilter = feedFilter;
      document.querySelectorAll<HTMLElement>("[data-feed-filter]").forEach((b) => {
        b.classList.toggle("active", b.dataset.feedFilter === feedFilter);
      });
      const feed = document.getElementById("liveFeedBox");
      if (feed && state.app?.snapshot) {
        feed.innerHTML = buildCompactFeedHtml(state.app.snapshot.logs, feedFilter);
      }
      return;
    }

    const tgCb = el.dataset.tgCb;
    if (tgCb) {
      if (tgCb === "positions" || tgCb === "pnl" || tgCb === "history") {
        switchTab("positions");
      } else if (tgCb === "markets") {
        switchTab("tradingview");
      } else if (tgCb === "desktop_key") {
        switchTab("settings");
      } else if (tgCb === "status") {
        state.app = await backend.botAction("cycle");
        showToast("Estado atualizado.");
        renderAll(false);
      } else if (tgCb === "pause") {
        state.app = await backend.botAction("pause");
        showToast("Entradas pausadas (Stops ativos).");
        renderAll(false);
      } else if (tgCb === "resume") {
        state.app = await backend.botAction("resume");
        showToast("Bot retomado com sucesso.");
        renderAll(false);
      } else if (tgCb === "export") {
        const res = await backend.exportCsv();
        showToast(res.message);
      } else if (tgCb === "kill_ask" || tgCb === "kill_confirm") {
        state.confirmModal = {
          title: "Acionar Kill-Switch de Emergência?",
          body: "Fecha todas as posições abertas ao mercado e pausa o bot até retomares manualmente.",
          confirmLabel: "Executar Kill-Switch",
          danger: true,
          onConfirm: async () => {
            state.app = await backend.botAction("kill");
            showToast("Kill-Switch executado.");
          },
        };
        syncModal();
      } else {
        showToast("Comando sincronizado com o Telegram.");
      }
      return;
    }

    const action = el.dataset.action;
    if (!action) return;

    if (action === "checkUpdates") {
      await runUpdateCheck();
      return;
    }
    if (action === "installUpdate") {
      await runUpdateInstall();
      return;
    }
    if (action === "applySim") {
      const p = simParams();
      const cur = state.app?.snapshot;
      if (!p || !cur) return;
      state.confirmModal = {
        title: "Aplicar parâmetros simulados?",
        body: `Risco/Trade ${p.riskPerTradePct.toFixed(1)}% · Alavancagem máx ${p.maxLeverage}x serão guardados na Cloud.`,
        confirmLabel: "Aplicar",
        onConfirm: async () => {
          state.app = await backend.botAction("settings", {
            instanceName: cur.profileName,
            strategyName: cur.config.strategyName,
            symbols: cur.config.symbols,
            risk: { ...cur.config.risk, ...p },
          });
          showToast("Parâmetros aplicados com sucesso!");
        },
      };
      syncModal();
      return;
    }
    if (action === "resetSim") {
      if (state.app?.snapshot) resetSimSliders(state.app.snapshot);
      return;
    }

    if (action === "toggleAccountPopover") {
      state.accountPopoverOpen = !state.accountPopoverOpen;
      document.getElementById("accountPopover")?.classList.toggle("open", state.accountPopoverOpen);
      return;
    }
    if (action === "toggleAdvancedServer") {
      state.showAdvancedServer = !state.showAdvancedServer;
      syncAuthShellUi();
      return;
    }
    if (action === "cycleTheme") {
      const order: ThemeId[] = ["obsidian", "graphite", "frost"];
      const next = order[(order.indexOf(state.theme) + 1) % order.length]!;
      applyTheme(next);
      showToast(`Tema: ${next.toUpperCase()}`);
      return;
    }
    if (action === "dismissUpdate") {
      state.updateBannerDismissed = true;
      syncUpdateUi();
      return;
    }
    if (action === "showUpdateBanner") {
      state.updateBannerDismissed = false;
      syncUpdateUi();
      return;
    }
    if (action === "cancelModal") {
      state.confirmModal = null;
      syncModal();
      return;
    }

    if (state.inFlightAction) return;
    state.inFlightAction = action;

    try {
      if (action === "openTelegram") {
        const user = state.app?.snapshot?.telegramBot?.username || "your_trading_bot";
        await backend.openExternalUrl(`https://t.me/${user}`);
      } else if (action === "logout") {
        resetSessionState();
        state.authError = "";
        state.authMode = "login";
        state.app = await backend.logout();
        showToast("Sessão terminada.");
        renderAll(true);
      } else if (action === "pause") {
        state.app = await backend.botAction("pause");
        showToast("Entradas pausadas (Stops ativos).");
        renderAll(false);
      } else if (action === "resume") {
        state.app = await backend.botAction("resume");
        showToast("Bot retomado com sucesso.");
        renderAll(false);
      } else if (action === "cycleNow") {
        state.isRefreshing = true;
        const btns = document.querySelectorAll<HTMLButtonElement>('[data-action="cycleNow"]');
        btns.forEach((b) => {
          b.disabled = true;
          b.dataset.prevHtml = b.innerHTML;
          b.innerHTML = `<span class="spinner"></span>`;
        });
        try {
          state.app = await backend.botAction("cycle");
          showToast("Preços MEXC atualizados.");
          renderAll(false);
        } finally {
          state.isRefreshing = false;
          btns.forEach((b) => {
            b.disabled = false;
            if (b.dataset.prevHtml) b.innerHTML = b.dataset.prevHtml;
          });
        }
      } else if (action === "openManualModal") {
        const syms = state.app?.snapshot?.config.symbols?.length
          ? state.app.snapshot.config.symbols
          : ["BTC_USDT", "ETH_USDT", "SOL_USDT", "XAU_USDT", "NAS100_USDT", "SPX500_USDT"];
        const opts = syms.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
        state.confirmModal = {
          title: "Abrir Ordem Manual (Paper)",
          body: "",
          hideActions: true,
          confirmLabel: "",
          bodyHtml: `
            <div class="text-muted" style="margin-top:8px;font-size:12.5px;line-height:1.5;">
              Testa uma entrada instantânea com o risco configurado na conta (Stop Loss 1.2% · Take Profit 2.4%).
            </div>
            <div class="field" style="margin-top:12px;">
              <label for="manualSym">Ativo</label>
              <select id="manualSym" class="select mono">${opts}</select>
            </div>
            <div class="btn-row" style="justify-content:flex-end;margin-top:18px;gap:8px;">
              <button class="btn" data-action="cancelModal">Cancelar</button>
              <button class="btn btn-ok" data-action="submitManualLong">Comprar (LONG)</button>
              <button class="btn btn-danger" data-action="submitManualShort">Vender (SHORT)</button>
            </div>
          `,
          onConfirm: async () => {},
        };
        syncModal();
      } else if (action === "submitManualLong" || action === "submitManualShort") {
        const side = action === "submitManualLong" ? "LONG" : "SHORT";
        const symbol = (document.getElementById("manualSym") as HTMLSelectElement | null)?.value || "BTC_USDT";
        state.confirmModal = null;
        syncModal();
        state.app = await backend.botAction("open-manual", { symbol, side });
        showToast(`Ordem Paper ${side} em ${symbol} aberta!`);
        renderAll(false);
      } else if (action === "askKill") {
        state.confirmModal = {
          title: "Acionar Kill-Switch de Emergência?",
          body: "Fecha todas as posições abertas ao mercado e pausa o bot até retomares manualmente.",
          confirmLabel: "Executar Kill-Switch",
          danger: true,
          onConfirm: async () => {
            state.app = await backend.botAction("kill");
            showToast("Kill-Switch executado.");
          },
        };
        syncModal();
      } else if (action === "askResetPaper") {
        state.confirmModal = {
          title: "Reiniciar Conta Paper?",
          body: "Apaga histórico e posições atuais e repõe o Capital Inicial definido.",
          confirmLabel: "Sim, Reiniciar",
          danger: true,
          onConfirm: async () => {
            state.app = await backend.botAction("reset");
            showToast("Conta Paper reiniciada.");
          },
        };
        syncModal();
      } else if (action === "confirmModal" && state.confirmModal) {
        const fn = state.confirmModal.onConfirm;
        state.confirmModal = null;
        syncModal();
        await fn();
        renderAll(false);
      } else if (action === "saveSettings") {
        const collected = collectSettingsPatch();
        if (!collected.ok || !collected.patch) {
          showToast(collected.error || "Verifica os campos.");
          return;
        }
        state.app = await backend.botAction("settings", collected.patch);
        state.settingsDirty = false;
        showToast("Definições guardadas na Cloud!");
        renderAll(false);
      } else if (action === "saveLocalApis") {
        const keyVal = (document.getElementById("cfgMexcKey") as HTMLInputElement | null)?.value.trim() ?? "";
        const secVal = (document.getElementById("cfgMexcSecret") as HTMLInputElement | null)?.value.trim() ?? "";
        if (keyVal) localStorage.setItem("mexc-quant-mexc-api-key", keyVal);
        else localStorage.removeItem("mexc-quant-mexc-api-key");
        if (secVal) localStorage.setItem("mexc-quant-mexc-api-secret", secVal);
        else localStorage.removeItem("mexc-quant-mexc-api-secret");
        state.settingsDirty = false;
        showToast("Chaves API guardadas localmente.");
      } else if (action === "exportCsv") {
        const res = await backend.exportCsv();
        showToast(res.message);
      } else if (action === "openReleasePage") {
        const url = state.app?.updater.releaseUrl || "https://github.com/radpower/mexc-quant/releases";
        await backend.openExternalUrl(url);
      }
    } finally {
      state.inFlightAction = null;
    }
  } catch (err) {
    showToast(`Erro: ${err instanceof Error ? err.message : String(err)}`);
  }
});

window.addEventListener("resize", () => {
  void syncMaxButtonIcon();
});

async function bootstrap(): Promise<void> {
  applyTheme(state.theme);
  renderSplashOverlay();
  const minSplashDelay = new Promise((r) => setTimeout(r, 1350));

  try {
    state.app = await backend.getAppState();
  } catch {
    state.app = {
      authenticated: false,
      session: fallbackSession(),
      cloudConnected: false,
      cloudError: "",
      snapshot: null,
      updater: {
        status: "idle",
        currentVersion: "2.0.0",
        latestVersion: null,
        releaseTitle: null,
        releaseNotes: null,
        releaseUrl: null,
        assetName: null,
        downloadUrl: null,
        checksumUrl: null,
        assetSizeBytes: 0,
        progressPct: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        error: null,
        checkedAt: null,
      },
    };
  }

  renderAll(true);
  syncUpdateUi();
  state.prevSnap = state.app?.snapshot ?? null;
  state.lastSnapshotAt = Date.now();

  await backend.onBotUpdate((next) => {
    const wasAuth = state.app?.authenticated ?? false;
    const prevSnap = state.prevSnap;
    state.app = next;
    state.lastSnapshotAt = Date.now();
    if (next.snapshot) {
      detectTradeAlerts(prevSnap, next.snapshot);
      state.prevSnap = next.snapshot;
    }
    if (!next.authenticated) {
      if (wasAuth) {
        resetSessionState();
        showToast("Sessão expirada. Entra novamente.");
      }
      renderAll(true);
      return;
    }
    renderAll(false);
  });

  await backend.onUpdateState((nextUpd) => {
    if (state.app) {
      const becameAvailable =
        nextUpd.status === "available" && state.app.updater.status !== "available";
      state.app.updater = nextUpd;
      if (becameAvailable) {
        state.updateBannerDismissed = false;
        fireAlert("Nova versão disponível", `MEXC Quant v${nextUpd.latestVersion ?? ""} está pronta a instalar.`, "update");
      }
      syncUpdateUi();
    }
  });

  await minSplashDelay;
  state.splashDone = true;
  dismissSplashOverlay();
}

void bootstrap();
