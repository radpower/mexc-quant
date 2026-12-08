import { esc, fmtBytesMb, ICONS } from "./format.ts";
import { state } from "./state.ts";

export function syncUpdateUi(): void {
  const upd = state.app?.updater;
  if (!upd) return;
  const verText = upd.currentVersion ? `v${upd.currentVersion}` : "v2.0.0";

  const authVer = document.getElementById("authVersionTag");
  if (authVer) authVer.textContent = `${verText} · Cloud 24/7`;

  const updatePillHtml =
    (upd.status === "available" ||
      upd.status === "downloading" ||
      upd.status === "installing") &&
    upd.latestVersion
      ? `<button class="update-pill" data-action="showUpdateBanner" title="Nova versão disponível">
          <span class="status-dot ok" style="width:6px;height:6px;"></span>
          <span>${esc(
            upd.status === "downloading"
              ? `A atualizar ${upd.progressPct}%`
              : upd.status === "installing"
              ? "A instalar..."
              : `Atualizar v${upd.latestVersion}`
          )}</span>
        </button>`
      : "";

  for (const slotId of ["topbarUpdateSlot", "authUpdateSlot"]) {
    const slot = document.getElementById(slotId);
    if (slot) slot.innerHTML = updatePillHtml;
  }

  const popVerBtn = document.getElementById("popUpdateBtn");
  const checking = upd.status === "checking" || state.updateBusy === "check";
  const working = upd.status === "downloading" || upd.status === "installing" || state.updateBusy === "install";
  const setBtn = (b: HTMLElement | null, html: string, disabled: boolean): void => {
    if (!b) return;
    if (b.dataset.html !== html) {
      b.dataset.html = html;
      b.innerHTML = html;
    }
    (b as HTMLButtonElement).disabled = disabled;
  };
  const spin = `<span class="spinner"></span> `;
  const settingsCheck = document.getElementById("settingsCheckBtn");
  setBtn(settingsCheck, checking ? `${spin}A verificar…` : "Verificar Atualizações", checking || working);
  const settingsInstall = document.getElementById("settingsInstallBtn") as HTMLButtonElement | null;
  if (settingsInstall) {
    settingsInstall.hidden = !(upd.status === "available" || upd.status === "error" || working) || !upd.latestVersion;
    setBtn(settingsInstall, working ? `${spin}A atualizar…` : `Atualizar Agora (v${esc(upd.latestVersion || "")})`, working);
  }
  if (popVerBtn) {
    setBtn(
      popVerBtn,
      checking
        ? `${spin}A verificar atualizações…`
        : upd.status === "available" && upd.latestVersion
        ? `Nova versão v${esc(upd.latestVersion)} disponível!`
        : `Verificar Atualizações (${esc(verText)})`,
      checking || working
    );
  }

  const settingsVerBadge = document.getElementById("settingsVersionBadge");
  if (settingsVerBadge) settingsVerBadge.textContent = verText;

  const settingsVer = document.getElementById("settingsUpdateStatus");
  if (settingsVer) {
    settingsVer.textContent =
      upd.status === "available" && upd.latestVersion
        ? `Versão atual ${verText} · Nova versão v${upd.latestVersion} disponível`
        : upd.status === "checking"
        ? `Versão atual ${verText} · A verificar GitHub...`
        : upd.status === "up-to-date"
        ? `Versão atual ${verText} · Estás na versão mais recente`
        : upd.status === "downloading" || upd.status === "installing"
        ? `Versão atual ${verText} · A atualizar para v${upd.latestVersion ?? ""}…`
        : upd.status === "error"
        ? `Versão atual ${verText} · Erro: ${upd.error ?? "desconhecido"}`
        : `Versão atual ${verText} · Atualizações automáticas via GitHub`;
  }

  let banner = document.getElementById("updateBanner");
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "updateBanner";
    banner.className = "update-banner";
    banner.setAttribute("role", "status");
    banner.setAttribute("aria-live", "polite");
    document.body.appendChild(banner);
  }

  const shouldShow =
    !state.updateBannerDismissed &&
    (upd.status === "available" ||
      upd.status === "downloading" ||
      upd.status === "installing" ||
      (upd.status === "error" && Boolean(upd.error)));

  banner.classList.toggle("open", shouldShow);
  banner.classList.toggle("is-error", upd.status === "error");
  document.body.classList.toggle("has-update-banner", shouldShow);

  if (!shouldShow) return;

  const firstNoteLine = (upd.releaseNotes || "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^[-*#\s]+/, "").trim())
    .find(Boolean);

  if (upd.status === "downloading") {
    const sizeText =
      upd.totalBytes > 0
        ? `${fmtBytesMb(upd.downloadedBytes)} / ${fmtBytesMb(upd.totalBytes)}`
        : fmtBytesMb(upd.downloadedBytes);
    banner.innerHTML = `
      <div class="update-banner-head">
        <span class="badge badge-ok">A DESCARREGAR v${esc(upd.latestVersion || "")}</span>
        <span class="mono text-ok" style="font-size:11.5px;font-weight:600;">${upd.progressPct}%</span>
      </div>
      <div class="update-banner-title">A preparar a nova versão...</div>
      <div class="update-banner-progress">
        <div class="update-banner-meta mono">
          <span>${esc(upd.assetName || "Instalador")}</span>
          <span>${esc(sizeText)}</span>
        </div>
        <div class="meter-track" style="margin-top:4px;">
          <div class="meter-fill" style="width:${Math.max(4, upd.progressPct)}%"></div>
        </div>
      </div>
      <div class="update-banner-actions">
        <button class="btn btn-primary btn-sm" style="flex:1;" disabled>
          <span class="spinner"></span> A descarregar...
        </button>
      </div>
    `;
    return;
  }

  if (upd.status === "installing") {
    banner.innerHTML = `
      <div class="update-banner-head">
        <span class="badge badge-ok">A INSTALAR · 100%</span>
      </div>
      <div class="update-banner-title">A atualizar para v${esc(upd.latestVersion || "")}</div>
      <div class="update-banner-desc">A app vai fechar, instalar e reabrir automaticamente dentro de segundos.</div>
      <div class="update-banner-progress">
        <div class="meter-track" style="margin-top:6px;">
          <div class="meter-fill" style="width:100%"></div>
        </div>
      </div>
    `;
    return;
  }

  if (upd.status === "error") {
    banner.innerHTML = `
      <div class="update-banner-head">
        <span class="badge badge-bad">ATUALIZAÇÃO</span>
        <button class="win-btn" style="width:24px;height:24px;" data-action="dismissUpdate" title="Fechar">${ICONS.close}</button>
      </div>
      <div class="update-banner-title">Não foi possível atualizar agora</div>
      <div class="update-banner-desc">${esc(upd.error || "Erro desconhecido.")}</div>
      <div class="update-banner-actions">
        <button class="btn btn-primary btn-sm" style="flex:1;" data-action="installUpdate">Tentar Novamente</button>
        <button class="btn btn-sm" data-action="openReleasePage">Abrir GitHub</button>
      </div>
    `;
    return;
  }

  banner.innerHTML = `
    <div class="update-banner-head">
      <span class="badge badge-ok">NOVA VERSÃO · v${esc(upd.latestVersion || "")}</span>
      <button class="win-btn" style="width:24px;height:24px;" data-action="dismissUpdate" title="Mais tarde">${ICONS.close}</button>
    </div>
    <div class="update-banner-title">Atualização pronta a instalar</div>
    <div class="update-banner-desc">${esc(
      firstNoteLine ||
        `Nova versão v${upd.latestVersion} disponível (tens ${verText}). Clica para atualizar automaticamente.`
    )}</div>
    <div class="update-banner-actions">
      <button class="btn btn-primary btn-sm" style="flex:1;height:33px;" data-action="installUpdate">
        Atualizar Agora
      </button>
      <button class="btn btn-sm" style="height:33px;" data-action="dismissUpdate">Mais tarde</button>
    </div>
  `;
}
