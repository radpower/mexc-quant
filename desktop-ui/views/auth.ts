import { esc, ICONS } from "../format.ts";
import { getLang, t } from "../i18n.ts";
import { state } from "../state.ts";

/**
 * Renders the crisp Obsidian splash animation with orbiting arcs and logo shimmer.
 */
export function renderSplashOverlay(): void {
  if (document.getElementById("splashOverlay")) return;
  const el = document.createElement("div");
  el.id = "splashOverlay";
  el.className = "splash-overlay";
  const ver = state.app?.updater.currentVersion || "2.0.0";
  el.innerHTML = `
    <div class="splash-aura"></div>
    <div class="splash-stage">
      <div class="splash-orb-wrap">
        <svg class="splash-rings" viewBox="0 0 180 180" aria-hidden="true">
          <circle cx="90" cy="90" r="82" fill="none" stroke="rgb(var(--ok-rgb) / 0.14)" stroke-width="1" />
          <circle cx="90" cy="90" r="74" fill="none" stroke="rgb(var(--ok-rgb) / 0.55)" stroke-width="1.6"
                  stroke-dasharray="90 380" stroke-linecap="round" class="splash-arc-outer" />
          <circle cx="90" cy="90" r="64" fill="none" stroke="rgb(var(--tint) / 0.3)" stroke-width="1"
                  stroke-dasharray="45 360" stroke-linecap="round" class="splash-arc-inner" />
        </svg>
        <div class="splash-logo">
          <img src="./logo.png" alt="MEXC Quant" />
        </div>
      </div>
      <div class="splash-brand brand">MEXC QUANT</div>
      <div class="splash-sub mono">${esc(t("splash.sub", { ver }))}</div>
    </div>
  `;
  document.body.appendChild(el);
}

export function dismissSplashOverlay(): void {
  const el = document.getElementById("splashOverlay");
  if (!el) return;
  el.classList.add("leaving");
  window.setTimeout(() => {
    el.remove();
  }, 460);
}

export function mountAuthShell(): void {
  const root = document.getElementById("root");
  if (!root) return;
  state.mountedShell = "auth";

  const sess = state.app?.session;
  const canCreate = sess?.canCreateAccount ?? true;
  if (!canCreate && state.authMode === "register") {
    state.authMode = "login";
  }

  const ver = state.app?.updater.currentVersion || "2.0.0";
  const savedUser = sess?.username || "";
  const rememberDefault = sess?.rememberMe ?? true;
  const serverUrl = sess?.serverUrl || "http://127.0.0.1:8787";

  root.innerHTML = `
    <div class="auth-screen">
      <div class="auth-aura"></div>

      <header class="auth-topbar" data-tauri-drag-region>
        <div class="topbar-left" data-tauri-drag-region>
          <span class="topbar-title" style="opacity:0.9;">MEXC Quant</span>
          <span id="authVersionTag" class="topbar-sub">v${esc(ver)} · Cloud 24/7</span>
        </div>
        <div class="topbar-right">
          <div id="authUpdateSlot"></div>
          <button class="btn btn-sm mono" data-action="toggleLang" title="EN / PT-PT" style="height:26px;padding:0 8px;">${getLang() === "pt" ? "PT-PT" : "EN"}</button>
          <button class="win-btn" data-action="cycleTheme" title="${esc(t("pop.theme", { theme: state.theme.toUpperCase() }))}" aria-label="Theme">${ICONS.theme}</button>
          <div class="win-controls">
            <button class="win-btn" data-win="min" title="${esc(t("win.min"))}" aria-label="${esc(t("win.min"))}">${ICONS.min}</button>
            <button class="win-btn win-max-btn" data-win="max" title="${esc(t("win.max"))}" aria-label="${esc(t("win.max"))}">${ICONS.max}</button>
            <button class="win-btn close" data-win="close" title="${esc(t("win.close"))}" aria-label="${esc(t("win.close"))}">${ICONS.close}</button>
          </div>
        </div>
      </header>

      <div class="auth-card">
        <div class="auth-orb">
          <img src="./logo.png" alt="MEXC Quant" />
        </div>
        <div class="auth-title">MEXC Quant</div>
        <div id="authSubtitle" class="auth-subtitle">
          ${
            canCreate
              ? esc(t("auth.subtitle.register"))
              : esc(t("auth.subtitle.login"))
          }
        </div>

        ${
          canCreate
            ? `<div id="authTabs" class="auth-tabs" role="tablist">
                <div class="auth-tab-slider"></div>
                <button type="button" id="tabLoginBtn" role="tab" class="auth-tab active" data-auth-mode="login">${esc(t("auth.tab.login"))}</button>
                <button type="button" id="tabRegBtn" role="tab" class="auth-tab" data-auth-mode="register">${esc(t("auth.tab.register"))}</button>
              </div>`
            : `<div class="auth-device-pill mono">${esc(t("auth.devicePill"))}</div>`
        }

        <form id="authForm" class="auth-form">
          <div id="authErrorSlot"></div>

          <div class="field">
            <label for="authUsername">${esc(t("auth.username"))}</label>
            <input id="authUsername" class="input mono" value="${esc(savedUser)}" placeholder="${esc(t("auth.usernamePh"))}" autocomplete="username" required />
          </div>

          ${
            canCreate
              ? `<div id="registerFieldsWrap" class="collapse-wrap" inert>
                  <div class="collapse-inner">
                    <div class="field-row">
                      <div class="field">
                        <label for="authName">${esc(t("auth.displayName"))}</label>
                        <input id="authName" class="input" placeholder="${esc(t("auth.displayNamePh"))}" />
                      </div>
                      <div class="field">
                        <label for="authCapital">${esc(t("auth.capital"))}</label>
                        <input id="authCapital" type="number" step="100" min="100" class="input mono" value="1000" />
                      </div>
                    </div>
                  </div>
                </div>`
              : ""
          }

          <div class="field">
            <label id="authPassLabel" for="authPassword">${esc(t("auth.password"))}</label>
            <input id="authPassword" type="password" class="input" placeholder="••••••••" minlength="6" autocomplete="current-password" required />
          </div>

          <label class="remember-row">
            <input id="authRemember" type="checkbox" class="toggle-input" ${rememberDefault ? "checked" : ""} />
            <span class="toggle-track"><span class="toggle-thumb"></span></span>
            <span class="remember-label">${esc(t("auth.remember"))}</span>
          </label>

          <div id="serverFieldWrap" class="collapse-wrap" inert>
            <div class="collapse-inner">
              <div class="field" style="margin-top:8px;">
                <label for="authServerUrl">${esc(t("auth.serverUrl"))}</label>
                <input id="authServerUrl" class="input mono" value="${esc(serverUrl)}" />
              </div>
            </div>
          </div>

          <button id="authSubmitBtn" type="submit" class="btn btn-primary" style="width:100%;height:38px;margin-top:10px;">
            ${esc(t("auth.submit.login"))}
          </button>
        </form>

        <div style="margin-top:12px;width:100%;display:flex;justify-content:center;">
          <button id="toggleServerBtn" type="button" class="link-subtle" data-action="toggleAdvancedServer">
            ${esc(t("auth.serverUrl"))}
          </button>
        </div>
      </div>
    </div>
  `;
  syncAuthShellUi();
}

export function syncAuthShellUi(): void {
  const canCreate = state.app?.session.canCreateAccount ?? true;
  const isReg = canCreate && state.authMode === "register";

  document.getElementById("authTabs")?.classList.toggle("is-register", isReg);
  document.getElementById("tabLoginBtn")?.classList.toggle("active", !isReg);
  document.getElementById("tabRegBtn")?.classList.toggle("active", isReg);

  const regWrap = document.getElementById("registerFieldsWrap");
  if (regWrap) {
    regWrap.classList.toggle("open", isReg);
    regWrap.toggleAttribute("inert", !isReg);
  }

  const srvWrap = document.getElementById("serverFieldWrap");
  if (srvWrap) {
    srvWrap.classList.toggle("open", state.showAdvancedServer);
    srvWrap.toggleAttribute("inert", !state.showAdvancedServer);
  }

  const passInput = document.getElementById("authPassword") as HTMLInputElement | null;
  if (passInput) passInput.autocomplete = isReg ? "new-password" : "current-password";

  const sub = document.getElementById("authSubtitle");
  if (sub) {
    sub.textContent = isReg
      ? t("auth.subtitle.register")
      : canCreate
      ? t("auth.subtitle.first")
      : t("auth.subtitle.login");
  }

  const srvBtn = document.getElementById("toggleServerBtn");
  if (srvBtn) srvBtn.textContent = state.showAdvancedServer ? t("auth.serverHide") : t("auth.serverUrl");

  const errSlot = document.getElementById("authErrorSlot");
  if (errSlot) {
    errSlot.innerHTML = state.authError
      ? `<div class="auth-error">${esc(state.authError)}</div>`
      : "";
  }

  const submitBtn = document.getElementById("authSubmitBtn") as HTMLButtonElement | null;
  if (submitBtn) {
    submitBtn.disabled = state.authLoading;
    submitBtn.innerHTML = state.authLoading
      ? `<span class="spinner"></span> ${esc(t("auth.authenticating"))}`
      : isReg
      ? esc(t("auth.submit.register"))
      : esc(t("auth.submit.login"));
  }
}
