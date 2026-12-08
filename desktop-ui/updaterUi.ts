import { esc, fmtBytesMb, ICONS } from "./format.ts";
import { t } from "./i18n.ts";
import { state } from "./state.ts";

export function syncUpdateUi(): void {
  const upd = state.app?.updater;
  if (!upd) return;
  const verText = upd.currentVersion ? `v${upd.currentVersion}` : "v3.0.0";

  const authVer = document.getElementById("authVersionTag");
  if (authVer) authVer.textContent = `${verText} · Cloud 24/7`;

  const updatePillHtml =
    (upd.status === "available" ||
      upd.status === "downloading" ||
      upd.status === "installing") &&
    upd.latestVersion
      ? `<button class="update-pill" data-action="showUpdateBanner" title="${esc(t("notif.newVer"))}">
          <span class="status-dot ok" style="width:6px;height:6px;"></span>
          <span>${esc(
            upd.status === "downloading"
              ? t("upd.downloadingPct", { pct: upd.progressPct })
              : upd.status === "installing"
              ? t("upd.installing")
              : t("upd.updatePill", { ver: upd.latestVersion })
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
  setBtn(settingsCheck, checking ? `${spin}${esc(t("upd.checking"))}` : esc(t("set.checkUpdates")), checking || working);
  const settingsInstall = document.getElementById("settingsInstallBtn") as HTMLButtonElement | null;
  if (settingsInstall) {
    settingsInstall.hidden = !(upd.status === "available" || upd.status === "error" || working) || !upd.latestVersion;
    setBtn(
      settingsInstall,
      working ? `${spin}${esc(t("upd.updating"))}` : esc(t("upd.installVer", { ver: upd.latestVersion || "" })),
      working
    );
  }
  if (popVerBtn) {
    setBtn(
      popVerBtn,
      checking
        ? `${spin}${esc(t("upd.checkFull"))}`
        : upd.status === "available" && upd.latestVersion
        ? esc(t("upd.newAvail", { ver: upd.latestVersion }))
        : esc(t("upd.checkTitle", { ver: verText })),
      checking || working
    );
  }

  const settingsVerBadge = document.getElementById("settingsVersionBadge");
  if (settingsVerBadge) settingsVerBadge.textContent = verText;

  const settingsVer = document.getElementById("settingsUpdateStatus");
  if (settingsVer) {
    settingsVer.textContent =
      upd.status === "available" && upd.latestVersion
        ? t("upd.st.avail", { cur: verText, lat: upd.latestVersion })
        : upd.status === "checking"
        ? t("upd.st.check", { cur: verText })
        : upd.status === "up-to-date"
        ? t("upd.st.latest", { cur: verText })
        : upd.status === "downloading" || upd.status === "installing"
        ? t("upd.st.dl", { cur: verText, lat: upd.latestVersion ?? "" })
        : upd.status === "error"
        ? t("upd.st.err", { cur: verText, err: upd.error ?? "?" })
        : t("upd.st.idle", { cur: verText });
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
        <span class="badge badge-ok">${esc(t("upd.banner.dlBadge", { ver: upd.latestVersion || "" }))}</span>
        <span class="mono text-ok" style="font-size:11.5px;font-weight:600;">${upd.progressPct}%</span>
      </div>
      <div class="update-banner-title">${esc(t("upd.banner.dlTitle"))}</div>
      <div class="update-banner-progress">
        <div class="update-banner-meta mono">
          <span>${esc(upd.assetName || "Installer")}</span>
          <span>${esc(sizeText)}</span>
        </div>
        <div class="meter-track" style="margin-top:4px;">
          <div class="meter-fill" style="width:${Math.max(4, upd.progressPct)}%"></div>
        </div>
      </div>
      <div class="update-banner-actions">
        <button class="btn btn-primary btn-sm" style="flex:1;" disabled>
          <span class="spinner"></span> ${esc(t("upd.banner.dlBtn"))}
        </button>
      </div>
    `;
    return;
  }

  if (upd.status === "installing") {
    banner.innerHTML = `
      <div class="update-banner-head">
        <span class="badge badge-ok">${esc(t("upd.banner.instBadge"))}</span>
      </div>
      <div class="update-banner-title">${esc(t("upd.banner.instTitle", { ver: upd.latestVersion || "" }))}</div>
      <div class="update-banner-desc">${esc(t("upd.banner.instDesc"))}</div>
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
        <span class="badge badge-bad">${esc(t("upd.banner.errBadge"))}</span>
        <button class="win-btn" style="width:24px;height:24px;" data-action="dismissUpdate" title="${esc(t("common.close"))}">${ICONS.close}</button>
      </div>
      <div class="update-banner-title">${esc(t("upd.st.err", { cur: verText, err: "" }))}</div>
      <div class="update-banner-desc">${esc(upd.error || "Unknown error.")}</div>
      <div class="update-banner-actions">
        <button class="btn btn-primary btn-sm" style="flex:1;" data-action="installUpdate">${esc(t("dash.retryNow"))}</button>
        <button class="btn btn-sm" data-action="openReleasePage">GitHub</button>
      </div>
    `;
    return;
  }

  banner.innerHTML = `
    <div class="update-banner-head">
      <span class="badge badge-ok">v${esc(upd.latestVersion || "")}</span>
      <button class="win-btn" style="width:24px;height:24px;" data-action="dismissUpdate" title="${esc(t("common.close"))}">${ICONS.close}</button>
    </div>
    <div class="update-banner-title">${esc(t("upd.newAvail", { ver: upd.latestVersion || "" }))}</div>
    <div class="update-banner-desc">${esc(
      firstNoteLine ||
        t("upd.st.avail", { cur: verText, lat: upd.latestVersion || "" })
    )}</div>
    <div class="update-banner-actions">
      <button class="btn btn-primary btn-sm" style="flex:1;height:33px;" data-action="installUpdate">
        ${esc(t("set.installNow"))}
      </button>
      <button class="btn btn-sm" style="height:33px;" data-action="dismissUpdate">${esc(t("common.close"))}</button>
    </div>
  `;
}
