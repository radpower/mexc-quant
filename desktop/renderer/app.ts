import type { DesktopSnapshot } from "../ipcTypes.ts";
import { buildLogsHtml, esc, fmtMoney, ICONS } from "./format.ts";
import { api, resetSessionState, state, TAB_ORDER, TAB_TITLES, type TabId, type ThemeId } from "./state.ts";
import { syncUpdateUi } from "./updaterUi.ts";
import { mountAuthShell, syncAuthShellUi } from "./views/auth.ts";
import { renderBacktestHtml } from "./views/backtest.ts";
import { patchLiveOverview, renderOverviewHtml } from "./views/overview.ts";
import { collectSettingsPatch, patchSettingsView, renderSettingsHtml } from "./views/settings.ts";
import { patchTradesView, renderTradesHtml } from "./views/trades.ts";

let toastTimer: number | null = null;

function applyTheme(next: ThemeId): void {
  state.theme = next;
  localStorage.setItem("mexc-quant-theme", next);
  if (next === "obsidian") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", next);

  const popThemeBtn = document.getElementById("popThemeLabel");
  if (popThemeBtn) popThemeBtn.textContent = `Tema: ${state.theme.toUpperCase()} (trocar)`;
}

function showToast(msg: string): void {
  let el = document.getElementById("globalToast");
  if (!el) {
    el = document.createElement("div");
    el.id = "globalToast";
    el.className = "toast";
    document.body.appendChild(el);
  }
  el.textContent = msg;
  void el.offsetWidth;
  el.classList.add("show");
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el?.classList.remove("show");
  }, 3400);
}

async function syncMaxButtonIcon(): Promise<void> {
  try {
    const maximized = await api.window.isMaximized();
    document.querySelectorAll<HTMLButtonElement>(".win-max-btn").forEach((btn) => {
      btn.innerHTML = maximized ? ICONS.restore : ICONS.max;
      btn.title = maximized ? "Restaurar" : "Maximizar";
      btn.setAttribute("aria-label", maximized ? "Restaurar" : "Maximizar");
    });
  } catch {
    // Ignore
  }
}

function getStatusMeta(snap: DesktopSnapshot): { label: string; dotClass: string } {
  const { stats } = snap;
  const prefix = snap.source === "cloud" ? `CLOUD · ${(snap.profileName || "").toUpperCase()} · ` : "";
  if (snap.source === "cloud" && !snap.cloudConnected) {
    return { label: "CLOUD OFFLINE", dotClass: "warn" };
  }
  if (stats.killSwitch) return { label: `${prefix}KILL-SWITCH`, dotClass: "bad" };
  if (stats.paused) return { label: `${prefix}PAUSADO`, dotClass: "warn" };
  if (snap.running) {
    return {
      label: stats.throttled ? `${prefix}RISCO -50%` : `${prefix}24/7`,
      dotClass: stats.throttled ? "warn" : "ok",
    };
  }
  return { label: "STANDBY", dotClass: "" };
}

function mountAppShell(snap: DesktopSnapshot): void {
  const root = document.getElementById("root");
  if (!root) return;
  state.mountedShell = "app";

  root.innerHTML = `
    <div class="app-shell">
      <aside class="rail drag">
        <button class="rail-logo no-drag" data-tab="overview" title="MEXC Quant" aria-label="Início MEXC Quant">
          <img src="./logo.png" alt="MEXC Quant" />
        </button>

        <nav class="rail-tray no-drag" role="tablist" aria-label="Navegação principal">
          <div id="railIndicator" class="rail-indicator"></div>
          <button class="rail-btn" data-tab="overview" title="Visão Geral" aria-label="Visão Geral">${ICONS.overview}</button>
          <button class="rail-btn" data-tab="trades" title="Posições & Histórico" aria-label="Posições e Histórico">${ICONS.trades}</button>
          <button class="rail-btn" data-tab="backtest" title="Backtest & Walk-Forward" aria-label="Backtest">${ICONS.backtest}</button>
          <button class="rail-btn" data-tab="settings" title="Definições & API" aria-label="Definições">${ICONS.settings}</button>
        </nav>

        <div class="rail-footer no-drag">
          <button class="rail-btn" data-action="cycleTheme" title="Mudar Tema" aria-label="Mudar Tema">${ICONS.theme}</button>
          <button id="railAvatarBtn" class="avatar-btn" data-action="toggleAccountPopover" aria-expanded="false" title="Conta">A</button>
          <div id="railStatusDot" class="status-dot"></div>
        </div>
      </aside>

      <div class="main-area">
        <div class="ambient-glow"></div>

        <header class="topbar drag">
          <div class="topbar-left">
            <span id="topbarTitle" class="topbar-title">Visão Geral</span>
            <span id="topbarStrategy" class="topbar-sub"></span>
          </div>

          <div class="topbar-right no-drag">
            <div id="topbarUpdateSlot"></div>
            <div class="status-pill">
              <span id="topbarDot" class="status-dot"></span>
              <span id="topbarStatus">STANDBY</span>
            </div>
            <div id="topbarEquity" class="status-pill mono">1,000.00 USDT</div>
            <div class="win-controls">
              <button class="win-btn" data-win="min" title="Minimizar" aria-label="Minimizar">${ICONS.min}</button>
              <button class="win-btn win-max-btn" data-win="max" title="Maximizar" aria-label="Maximizar">${ICONS.max}</button>
              <button class="win-btn close" data-win="close" title="Fechar" aria-label="Fechar">${ICONS.close}</button>
            </div>
          </div>
        </header>

        <main id="viewport" class="viewport scroll-thin"></main>
      </div>
    </div>

    <div id="accountPopover" class="account-popover no-drag">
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
        <button class="btn btn-danger btn-sm" style="justify-content:flex-start;" data-action="logout">Terminar Sessão / Mudar Conta</button>
      </div>
    </div>

    <div id="modalBackdrop" class="modal-backdrop" role="dialog" aria-modal="true">
      <div id="modalCard" class="modal-card"></div>
    </div>
  `;

  syncShellChrome(snap);
  renderActiveTab(snap, true);
  syncUpdateUi();
  void syncMaxButtonIcon();
}

function syncAccountPopover(snap: DesktopSnapshot): void {
  const pop = document.getElementById("accountPopover");
  if (!pop) return;
  const displayName = snap.profileName || snap.config.instanceName || "Utilizador";
  const userHandle = snap.username || snap.config.instanceName || "local";
  const isCloud = snap.source === "cloud";

  const avatar = document.getElementById("popAvatar");
  if (avatar) avatar.textContent = displayName.charAt(0).toUpperCase();
  const nameEl = document.getElementById("popName");
  if (nameEl) nameEl.textContent = displayName;
  const metaEl = document.getElementById("popMeta");
  if (metaEl) metaEl.textContent = `@${userHandle} · ${isCloud ? "Cloud 24/7" : "Local"}`;

  const linkSlot = document.getElementById("popLinkSlot");
  if (linkSlot) {
    const nextCode = isCloud && !snap.telegramLinked && snap.telegramLinkCode ? snap.telegramLinkCode : "";
    if (linkSlot.dataset.linkCode !== nextCode) {
      linkSlot.dataset.linkCode = nextCode;
      linkSlot.innerHTML = nextCode
        ? `<div style="margin-top:10px;padding:8px 10px;border-radius:10px;background:var(--color-panel);border:1px solid var(--color-line);">
            <div class="text-muted" style="font-size:11px;">Ligar Telegram (<span class="mono">@your_trading_bot</span>):</div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:5px;">
              <span class="mono selectable" style="font-size:12px;font-weight:600;">/link ${esc(nextCode)}</span>
              <button class="btn btn-sm" data-copy="/link ${esc(nextCode)}">Copiar</button>
            </div>
          </div>`
        : "";
    }
  }

  pop.classList.toggle("open", state.accountPopoverOpen);
  document.getElementById("railAvatarBtn")?.setAttribute("aria-expanded", String(state.accountPopoverOpen));
}

function syncShellChrome(snap: DesktopSnapshot): void {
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
  if (eqEl) eqEl.textContent = `${fmtMoney(snap.stats.equity)} USDT`;

  const displayName = snap.profileName || snap.config.instanceName || "A";
  const avatarBtn = document.getElementById("railAvatarBtn");
  if (avatarBtn) {
    avatarBtn.textContent = displayName.charAt(0).toUpperCase();
    avatarBtn.title = `Conta: ${displayName}`;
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
  card.innerHTML = `
    <div class="brand" style="font-size:15px;font-weight:600;">${esc(state.confirmModal.title)}</div>
    <div class="text-muted" style="margin-top:8px;font-size:12.5px;line-height:1.5;">${esc(state.confirmModal.body)}</div>
    <div class="btn-row" style="justify-content:flex-end;margin-top:18px;">
      <button class="btn" data-action="cancelModal">Cancelar</button>
      <button class="btn ${state.confirmModal.danger ? "btn-danger" : "btn-primary"}" data-action="confirmModal">${esc(state.confirmModal.confirmLabel)}</button>
    </div>
  `;
  backdrop.classList.add("open");
}

function renderActiveTab(snap: DesktopSnapshot, animate = true): void {
  const vp = document.getElementById("viewport");
  if (!vp) return;
  if (state.activeTab === "overview") vp.innerHTML = renderOverviewHtml(snap, animate);
  else if (state.activeTab === "trades") vp.innerHTML = renderTradesHtml(snap, animate);
  else if (state.activeTab === "backtest") vp.innerHTML = renderBacktestHtml(snap, animate);
  else vp.innerHTML = renderSettingsHtml(snap, animate);

  if (state.activeTab === "settings") {
    syncUpdateUi();
  }
}

function renderAll(forceTabRemount = false): void {
  const snap = state.snapshot;
  if (!snap) return;

  if (!snap.authenticated) {
    if (state.mountedShell !== "auth") mountAuthShell(snap);
    else syncAuthShellUi();
    return;
  }

  if (state.mountedShell !== "app") {
    mountAppShell(snap);
    return;
  }

  syncShellChrome(snap);
  syncUpdateUi();

  if (forceTabRemount) {
    renderActiveTab(snap, true);
  } else if (state.activeTab === "overview") {
    patchLiveOverview(snap, () => renderActiveTab(snap, false));
  } else if (state.activeTab === "trades") {
    patchTradesView(snap);
  } else if (state.activeTab === "settings") {
    patchSettingsView(snap);
  }
}

// Mouse-tracking subtle spotlight on compact cards
document.addEventListener("pointermove", (e) => {
  const card = (e.target as HTMLElement | null)?.closest<HTMLElement>(".card-tile, .market-card");
  if (!card) return;
  const r = card.getBoundingClientRect();
  card.style.setProperty("--mx", `${(e.clientX - r.left).toFixed(0)}px`);
  card.style.setProperty("--my", `${(e.clientY - r.top).toFixed(0)}px`);
});

document.addEventListener("input", (e) => {
  const target = e.target as HTMLElement;
  if (state.activeTab === "settings" && target.closest("#viewport")) {
    state.settingsDirty = true;
  }
});

document.addEventListener("change", (e) => {
  const target = e.target as HTMLElement;
  if (target.id === "btStrategySelect") {
    state.selectedBtStrategy = (target as HTMLSelectElement).value;
    if (state.snapshot) renderActiveTab(state.snapshot, false);
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (state.confirmModal) {
    state.confirmModal = null;
    syncModal();
  } else if (state.accountPopoverOpen) {
    state.accountPopoverOpen = false;
    document.getElementById("accountPopover")?.classList.remove("open");
    document.getElementById("railAvatarBtn")?.setAttribute("aria-expanded", "false");
  }
});

document.addEventListener("submit", async (e) => {
  const form = e.target as HTMLFormElement;
  if (form.id !== "authForm") return;
  e.preventDefault();
  if (state.authLoading) return;

  const username = (document.getElementById("authUsername") as HTMLInputElement)?.value.trim() ?? "";
  const password = (document.getElementById("authPassword") as HTMLInputElement)?.value ?? "";
  const serverUrl = (document.getElementById("authServerUrl") as HTMLInputElement)?.value.trim() ?? "";
  const name = (document.getElementById("authName") as HTMLInputElement)?.value.trim() ?? "";
  const capital = Number((document.getElementById("authCapital") as HTMLInputElement)?.value) || 1000;

  state.authLoading = true;
  state.authError = "";
  syncAuthShellUi();

  try {
    const res =
      state.authMode === "login"
        ? await api.authLogin({ username, password, serverUrl })
        : await api.authRegister({ username, password, name, initialCapital: capital, serverUrl });

    if (!res.ok) {
      state.authError = res.message;
      return;
    }
    resetSessionState();
    state.snapshot = res.snapshot;
    showToast(res.message);
    renderAll(true);
  } catch (err) {
    state.authError = String(err);
  } finally {
    state.authLoading = false;
    if (state.mountedShell === "auth") syncAuthShellUi();
  }
});

function switchTab(nextTab: TabId): void {
  if (nextTab === state.activeTab) return;
  state.activeTab = nextTab;
  state.settingsDirty = false;
  renderAll(true);
}

document.addEventListener("click", async (e) => {
  const rawTarget = e.target as HTMLElement;

  // Close modal when clicking outside the dialog card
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
    document.getElementById("railAvatarBtn")?.setAttribute("aria-expanded", "false");
  }

  const el = rawTarget.closest<HTMLElement>(
    "[data-tab],[data-action],[data-win],[data-close-symbol],[data-auth-mode],[data-copy]"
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
      await api.window.minimize();
      return;
    }
    if (winCmd === "max") {
      await api.window.maximize();
      await syncMaxButtonIcon();
      return;
    }
    if (winCmd === "close") {
      await api.window.close();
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
        body: "Esta operação fecha imediatamente a posição ao preço de mercado atual.",
        confirmLabel: `Sim, Fechar ${closeSym}`,
        danger: true,
        onConfirm: async () => {
          state.snapshot = await api.closeSinglePosition(closeSym);
          showToast(`Posição ${closeSym} fechada manualmente.`);
        },
      };
      syncModal();
      return;
    }

    const action = el.dataset.action;
    if (!action) return;

    if (action === "toggleAccountPopover") {
      state.accountPopoverOpen = !state.accountPopoverOpen;
      document.getElementById("accountPopover")?.classList.toggle("open", state.accountPopoverOpen);
      document.getElementById("railAvatarBtn")?.setAttribute("aria-expanded", String(state.accountPopoverOpen));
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

    // Async actions guarded against concurrent double-clicks
    if (state.inFlightAction) return;
    state.inFlightAction = action;

    try {
      if (action === "useLocalOffline") {
        resetSessionState();
        state.snapshot = await api.authUseLocal();
        showToast("Modo local offline ativado.");
        renderAll(true);
      } else if (action === "logout") {
        resetSessionState();
        state.authError = "";
        state.authMode = "login";
        state.snapshot = await api.authLogout();
        showToast("Sessão terminada.");
        renderAll(true);
      } else if (action === "start") {
        state.snapshot = await api.startBot();
        showToast("Paper Trading 24/7 iniciado!");
        renderAll(false);
      } else if (action === "pause") {
        state.snapshot = await api.pauseBot();
        showToast("Entradas pausadas (Stops ativos).");
        renderAll(false);
      } else if (action === "resume") {
        state.snapshot = await api.resumeBot();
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
          state.snapshot = await api.runCycleNow();
          showToast("Preços MEXC atualizados.");
          renderAll(false);
        } finally {
          state.isRefreshing = false;
          btns.forEach((b) => {
            b.disabled = false;
            if (b.dataset.prevHtml) b.innerHTML = b.dataset.prevHtml;
          });
        }
      } else if (action === "askKill") {
        state.confirmModal = {
          title: "Acionar Kill-Switch de Emergência?",
          body: "Isto vai fechar imediatamente todas as posições Paper abertas ao preço atual e bloquear novas entradas até clicares em Retomar.",
          confirmLabel: "Executar Kill-Switch",
          danger: true,
          onConfirm: async () => {
            state.snapshot = await api.killBot();
            showToast("Kill-Switch executado.");
          },
        };
        syncModal();
      } else if (action === "askResetPaper") {
        state.confirmModal = {
          title: "Reiniciar Conta Paper?",
          body: "Todos os trades fechados, posições abertas e curva de equity serão apagados e o saldo volta ao Capital Inicial definido.",
          confirmLabel: "Sim, Reiniciar Conta",
          danger: true,
          onConfirm: async () => {
            state.snapshot = await api.resetPaperAccount();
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
      } else if (action === "connectCloud") {
        const url = (document.getElementById("cfgCloudUrl") as HTMLInputElement)?.value ?? "";
        const token = (document.getElementById("cfgCloudToken") as HTMLInputElement)?.value ?? "";
        const res = await api.configureCloud(true, url, token);
        state.snapshot = res.snapshot;
        state.settingsDirty = false;
        showToast(res.message);
        renderAll(true);
      } else if (action === "disconnectCloud") {
        const url = (document.getElementById("cfgCloudUrl") as HTMLInputElement)?.value ?? "";
        const token = (document.getElementById("cfgCloudToken") as HTMLInputElement)?.value ?? "";
        const res = await api.configureCloud(false, url, token);
        state.snapshot = res.snapshot;
        state.settingsDirty = false;
        showToast(res.message);
        renderAll(true);
      } else if (action === "saveSettings") {
        const collected = collectSettingsPatch();
        if (!collected.ok || !collected.patch) {
          showToast(collected.error || "Verifica os campos antes de guardar.");
          return;
        }
        state.snapshot = await api.saveSettings(collected.patch);
        state.settingsDirty = false;
        showToast("Definições guardadas!");
        renderAll(false);
      } else if (action === "testTelegram") {
        const token = (document.getElementById("cfgTgToken") as HTMLInputElement)?.value ?? "";
        const chatId = (document.getElementById("cfgTgChat") as HTMLInputElement)?.value ?? "";
        const res = await api.testTelegram(token, chatId);
        showToast(res.message);
      } else if (action === "checkMexcApi") {
        const key = (document.getElementById("cfgMexcKey") as HTMLInputElement)?.value ?? "";
        const sec = (document.getElementById("cfgMexcSecret") as HTMLInputElement)?.value ?? "";
        const res = await api.checkMexcApi(key, sec);
        state.apiCheckResultHtml = `
          <div style="margin-top:12px;padding:10px 12px;border-radius:10px;background:var(--color-panel);border:1px solid ${
            res.authenticated ? "rgb(var(--ok-rgb)/0.4)" : "rgb(var(--warn-rgb)/0.4)"
          };font-size:11.5px;">
            <div class="${res.authenticated ? "text-ok" : "text-warn"}" style="font-weight:600;">
              ${res.authenticated ? "Autenticação MEXC OK" : "Não autenticado"}
            </div>
            <div class="mono text-muted" style="margin-top:4px;">USDT livre: ${res.usdtAvailable.toFixed(2)} · USDC livre: ${res.usdcAvailable.toFixed(2)}</div>
            <div class="text-faint" style="margin-top:4px;">${esc(res.futuresFeeTierMessage)}</div>
            <div class="text-faint" style="margin-top:2px;">${esc(res.orderEndpointNote)}</div>
            ${res.errors.length ? `<div class="text-bad" style="margin-top:4px;">${esc(res.errors.join(" | "))}</div>` : ""}
          </div>`;
        const slot = document.getElementById("apiCheckResultSlot");
        if (slot) slot.innerHTML = state.apiCheckResultHtml;
      } else if (action === "fetchData") {
        state.isFetchingHistory = true;
        if (state.snapshot) renderActiveTab(state.snapshot, false);
        try {
          const res = await api.fetchHistoricalData();
          state.snapshot = await api.getSnapshot();
          showToast(res.message);
        } finally {
          state.isFetchingHistory = false;
          if (state.snapshot) renderActiveTab(state.snapshot, false);
        }
      } else if (action === "runBacktest") {
        state.isRunningBacktest = true;
        if (state.snapshot) renderActiveTab(state.snapshot, false);
        try {
          state.backtestResult = await api.runBacktest(state.selectedBtStrategy);
          state.snapshot = await api.getSnapshot();
          showToast(`Backtest [${state.selectedBtStrategy}] concluído!`);
        } finally {
          state.isRunningBacktest = false;
          if (state.snapshot) renderActiveTab(state.snapshot, true);
        }
      } else if (action === "exportCsv") {
        const res = await api.exportCsv();
        showToast(res.message);
      } else if (action === "openDataFolder") {
        await api.openDataFolder();
      } else if (action === "checkUpdates") {
        state.accountPopoverOpen = false;
        document.getElementById("accountPopover")?.classList.remove("open");
        state.updateBannerDismissed = false;
        showToast("A verificar atualizações no GitHub...");
        state.updateState = await api.checkForUpdates();
        syncUpdateUi();
        if (state.updateState.status === "available" && state.updateState.latestVersion) {
          showToast(`Nova versão v${state.updateState.latestVersion} encontrada!`);
        } else if (state.updateState.status === "up-to-date") {
          showToast(`Já tens a versão mais recente (v${state.updateState.currentVersion}).`);
        } else if (state.updateState.status === "error" && state.updateState.error) {
          showToast(state.updateState.error);
        }
      } else if (action === "installUpdate") {
        state.updateBannerDismissed = false;
        syncUpdateUi();
        const res = await api.installUpdate();
        if (!res.ok) showToast(res.message);
      } else if (action === "openReleasePage") {
        await api.openReleasePage();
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
  const [snap, initialUpd] = await Promise.all([api.getSnapshot(), api.getUpdateState()]);
  state.snapshot = snap;
  state.updateState = initialUpd;
  state.selectedBtStrategy = snap.config.strategyName || "turtle_4h_trend";
  renderAll(true);
  syncUpdateUi();

  api.onUpdate((nextSnap) => {
    const prevAuth = state.snapshot?.authenticated ?? false;
    state.snapshot = nextSnap;
    if (!nextSnap.authenticated) {
      if (prevAuth) {
        resetSessionState();
        showToast("Sessão encerrada. Entra novamente.");
      }
      renderAll(true);
      return;
    }
    renderAll(false);
  });

  api.onUpdateState((nextUpd) => {
    const becameAvailable =
      nextUpd.status === "available" && state.updateState.status !== "available";
    state.updateState = nextUpd;
    if (becameAvailable) state.updateBannerDismissed = false;
    syncUpdateUi();
  });

  api.onLog((entry) => {
    if (state.snapshot) {
      state.snapshot.logs = [entry, ...state.snapshot.logs].slice(0, 60);
    }
    if (state.activeTab === "overview" && state.snapshot && state.mountedShell === "app") {
      const logBox = document.getElementById("liveLogBox");
      if (logBox) logBox.innerHTML = buildLogsHtml(state.snapshot.logs);
    }
  });
}

void bootstrap();
