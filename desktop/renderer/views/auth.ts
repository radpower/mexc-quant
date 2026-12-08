import type { DesktopSnapshot } from "../../ipcTypes.ts";
import { esc, ICONS } from "../format.ts";
import { state } from "../state.ts";
import { syncUpdateUi } from "../updaterUi.ts";

export function mountAuthShell(snap: DesktopSnapshot): void {
  const root = document.getElementById("root");
  if (!root) return;
  state.mountedShell = "auth";
  const defaultUrl = snap.cloud?.url || "";
  const verText = state.updateState.currentVersion
    ? `v${state.updateState.currentVersion} · Cloud 24/7`
    : "Cloud 24/7";

  root.innerHTML = `
    <div class="auth-screen">
      <div class="auth-aura"></div>

      <header class="auth-topbar drag">
        <div class="topbar-left">
          <span class="topbar-title" style="opacity:0.88;">MEXC Quant</span>
          <span id="authVersionTag" class="topbar-sub">${esc(verText)}</span>
        </div>
        <div class="topbar-right no-drag">
          <div id="authUpdateSlot"></div>
          <button class="win-btn" data-action="cycleTheme" title="Mudar Tema" aria-label="Mudar Tema">${ICONS.theme}</button>
          <div class="win-controls">
            <button class="win-btn" data-win="min" title="Minimizar" aria-label="Minimizar">${ICONS.min}</button>
            <button class="win-btn win-max-btn" data-win="max" title="Maximizar" aria-label="Maximizar">${ICONS.max}</button>
            <button class="win-btn close" data-win="close" title="Fechar" aria-label="Fechar">${ICONS.close}</button>
          </div>
        </div>
      </header>

      <div class="auth-card no-drag">
        <div class="auth-orb">
          <img src="./logo.png" alt="MEXC Quant" />
        </div>
        <div class="auth-title">MEXC Quant</div>
        <div id="authSubtitle" class="auth-subtitle">Entra na tua conta pessoal para ver o teu dashboard 24/7</div>

        <div id="authTabs" class="auth-tabs" role="tablist">
          <div class="auth-tab-slider"></div>
          <button type="button" id="tabLoginBtn" role="tab" aria-selected="true" class="auth-tab active" data-auth-mode="login">Entrar</button>
          <button type="button" id="tabRegBtn" role="tab" aria-selected="false" class="auth-tab" data-auth-mode="register">Criar Conta</button>
        </div>

        <form id="authForm" class="auth-form">
          <div id="authErrorSlot"></div>

          <div class="field">
            <label for="authUsername">Username</label>
            <input id="authUsername" class="input mono" placeholder="ex: afonso ou miguel" autocomplete="username" required />
          </div>

          <div id="registerFieldsWrap" class="collapse-wrap" inert>
            <div class="collapse-inner">
              <div class="field-row">
                <div class="field">
                  <label for="authName">Nome a mostrar</label>
                  <input id="authName" class="input" placeholder="ex: Miguel" />
                </div>
                <div class="field">
                  <label for="authCapital">Capital Paper (USDT)</label>
                  <input id="authCapital" type="number" step="100" min="100" class="input mono" value="1000" />
                </div>
              </div>
            </div>
          </div>

          <div class="field">
            <label id="authPassLabel" for="authPassword">Password</label>
            <input id="authPassword" type="password" class="input" placeholder="••••••••" minlength="6" autocomplete="current-password" required />
          </div>

          <div id="serverFieldWrap" class="collapse-wrap" inert>
            <div class="collapse-inner">
              <div class="field">
                <label for="authServerUrl">Servidor Cloud</label>
                <input id="authServerUrl" class="input mono" placeholder="http://..." value="${esc(defaultUrl)}" />
              </div>
            </div>
          </div>

          <button id="authSubmitBtn" type="submit" class="btn btn-primary" style="width:100%;height:38px;margin-top:4px;">
            Entrar na Conta
          </button>
        </form>

        <div style="margin-top:14px;width:100%;display:flex;align-items:center;justify-content:space-between;font-size:11.5px;">
          <button id="toggleServerBtn" type="button" class="link-subtle" data-action="toggleAdvancedServer">
            Servidor Cloud
          </button>
          <button type="button" class="link-subtle" data-action="useLocalOffline">
            Modo local offline →
          </button>
        </div>
      </div>
    </div>
  `;
  syncAuthShellUi();
  syncUpdateUi();
}

export function syncAuthShellUi(): void {
  const isReg = state.authMode === "register";
  document.getElementById("authTabs")?.classList.toggle("is-register", isReg);

  const loginBtn = document.getElementById("tabLoginBtn");
  const regBtn = document.getElementById("tabRegBtn");
  loginBtn?.classList.toggle("active", !isReg);
  regBtn?.classList.toggle("active", isReg);
  loginBtn?.setAttribute("aria-selected", String(!isReg));
  regBtn?.setAttribute("aria-selected", String(isReg));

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
  if (passInput) {
    passInput.autocomplete = isReg ? "new-password" : "current-password";
  }

  const sub = document.getElementById("authSubtitle");
  if (sub) {
    sub.textContent = isReg
      ? "Cria a tua conta isolada em segundos — zero configuração"
      : "Entra na tua conta pessoal para ver o teu dashboard 24/7";
  }
  const passLbl = document.getElementById("authPassLabel");
  if (passLbl) passLbl.textContent = isReg ? "Password (mín. 6 caracteres)" : "Password";

  const srvBtn = document.getElementById("toggleServerBtn");
  if (srvBtn) srvBtn.textContent = state.showAdvancedServer ? "Ocultar servidor" : "Servidor Cloud";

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
      ? `<span class="spinner"></span> A autenticar...`
      : isReg
      ? "Criar Conta &amp; Ligar 24/7"
      : "Entrar na Conta";
  }
}
