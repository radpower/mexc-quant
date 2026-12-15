import { fmtMoney, fmtPrice } from "./format.ts";
import { t } from "./i18n.ts";
import { backend, state } from "./state.ts";
import type { CloudSnapshot } from "./types.ts";

/* ───────────── Toast ───────────── */
let toastTimer: number | null = null;

export function showToast(msg: string): void {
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
  toastTimer = window.setTimeout(() => el?.classList.remove("show"), 3600);
}

/* ───────────── Animated counters ───────────── */
const rafMap = new WeakMap<HTMLElement, number>();

export function animateNumber(
  el: HTMLElement,
  to: number,
  fmt: (v: number) => string,
  ms = 650
): void {
  if (!Number.isFinite(to)) {
    el.textContent = fmt(0);
    return;
  }
  const from = el.dataset.val !== undefined ? Number(el.dataset.val) : to;
  el.dataset.val = String(to);
  const prevRaf = rafMap.get(el);
  if (prevRaf) cancelAnimationFrame(prevRaf);
  if (from === to || !Number.isFinite(from)) {
    el.textContent = fmt(to);
    return;
  }
  const t0 = performance.now();
  const step = (now: number): void => {
    const p = Math.min(1, (now - t0) / ms);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = fmt(from + (to - from) * eased);
    if (p < 1) rafMap.set(el, requestAnimationFrame(step));
    else rafMap.delete(el);
  };
  rafMap.set(el, requestAnimationFrame(step));
}

export function flashCard(card: Element | null, dir: "up" | "down"): void {
  if (!card) return;
  card.classList.remove("flash-up", "flash-down");
  void (card as HTMLElement).offsetWidth;
  card.classList.add(dir === "up" ? "flash-up" : "flash-down");
}

/* ───────────── Alerts (sound + native) ───────────── */
const ALERT_KEY = "mexc-quant-alerts";

export function alertsEnabled(): boolean {
  return localStorage.getItem(ALERT_KEY) !== "off";
}
export function setAlertsEnabled(on: boolean): void {
  localStorage.setItem(ALERT_KEY, on ? "on" : "off");
}

let audioCtx: AudioContext | null = null;

export function playChime(kind: "open" | "close-win" | "close-loss" | "update" = "open"): void {
  try {
    audioCtx ??= new AudioContext();
    const ctx = audioCtx;
    if (ctx.state === "suspended") void ctx.resume();
    const seq: Record<string, number[]> = {
      open: [659.25, 880],
      "close-win": [523.25, 659.25, 783.99],
      "close-loss": [440, 329.63],
      update: [783.99, 987.77, 1174.66],
    };
    const notes = seq[kind] ?? seq.open!;
    const t0 = ctx.currentTime + 0.02;
    notes.forEach((f, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = f;
      const s = t0 + i * 0.11;
      gain.gain.setValueAtTime(0.0001, s);
      gain.gain.exponentialRampToValueAtTime(0.16, s + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, s + 0.32);
      osc.connect(gain).connect(ctx.destination);
      osc.start(s);
      osc.stop(s + 0.34);
    });
  } catch {
    // audio unavailable
  }
}

export function fireAlert(
  title: string,
  body: string,
  kind: "open" | "close-win" | "close-loss" | "update"
): void {
  if (!alertsEnabled()) return;
  if (!state.app?.session.soundMuted) {
    playChime(kind);
  }
  backend.notifyNative(title, body).catch(() => {
    // native notification unavailable — in-app toast fallback
    showToast(`${title} — ${body}`);
  });
}

export function detectTradeAlerts(prev: CloudSnapshot | null, next: CloudSnapshot): void {
  if (!prev || prev.profileId !== next.profileId) return;
  const prevOpen = new Set(prev.openPositionsWithMark.map((p) => p.id));
  const prevClosed = new Set(prev.closedTrades.map((t) => t.id));
  const opened = next.openPositionsWithMark.filter((p) => !prevOpen.has(p.id));
  const closed = next.closedTrades.filter((t) => !prevClosed.has(t.id));

  for (const p of opened.slice(0, 3)) {
    const sym = p.symbol.replace("_USDT", "");
    const invested = `${t("notif.invested")} ${fmtMoney(p.marginUsed)} USDT (${p.leverage}x)`;
    fireAlert(
      t("notif.opened", { sym }),
      `${p.side} @ ${fmtPrice(p.entryPrice)} · ${invested} · SL ${fmtPrice(p.stopLoss)}`,
      "open"
    );
    showToast(`${t("notif.opened", { sym })}: ${p.side} · ${invested}`);
  }
  for (const tClosed of closed.slice(0, 3)) {
    const sym = tClosed.symbol.replace("_USDT", "");
    const win = tClosed.netPnlUsdt >= 0;
    fireAlert(
      t("notif.closed", { sym }),
      `${win ? t("notif.win") : t("notif.loss")} ${fmtMoney(tClosed.netPnlUsdt, true)} USDT (${tClosed.rMultiple.toFixed(2)}R)`,
      win ? "close-win" : "close-loss"
    );
    showToast(`${t("notif.closed", { sym })}: ${fmtMoney(tClosed.netPnlUsdt, true)} USDT`);
  }

  const prevTriggered = new Set(
    (prev.priceAlerts ?? []).filter((a) => Boolean(a.triggeredAt)).map((a) => a.id)
  );
  const newlyTriggered = (next.priceAlerts ?? []).filter(
    (a) => Boolean(a.triggeredAt) && !prevTriggered.has(a.id)
  );
  for (const al of newlyTriggered.slice(0, 3)) {
    const sym = al.symbol.replace("_USDT", "");
    const op = al.direction === "above" ? ">=" : "<=";
    const body = `${op} ${fmtPrice(al.targetPrice)} @ ${fmtPrice(al.triggeredPrice ?? al.targetPrice)}`;
    fireAlert(t("notif.priceAlert", { sym }), body, "update");
    showToast(`${t("notif.priceAlert", { sym })}: ${body}`);
  }
}

/* ───────────── Floating tooltip ───────────── */
export function installTooltips(): void {
  let tip: HTMLDivElement | null = null;
  document.addEventListener("pointermove", (e) => {
    const t = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-tip]");
    if (!t) {
      tip?.classList.remove("show");
      return;
    }
    if (!tip) {
      tip = document.createElement("div");
      tip.className = "float-tip";
      document.body.appendChild(tip);
    }
    const txt = t.dataset.tip ?? "";
    if (tip.dataset.txt !== txt) {
      tip.dataset.txt = txt;
      tip.innerHTML = txt;
    }
    const w = tip.offsetWidth || 140;
    const x = Math.min(window.innerWidth - w - 8, e.clientX + 14);
    const y = Math.max(8, e.clientY - 44);
    tip.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    tip.classList.add("show");
  });
  document.addEventListener("pointerleave", () => tip?.classList.remove("show"));
}

/* ───────────── Scan countdown ───────────── */
export function tickCountdown(): void {
  const el = document.getElementById("topbarScan");
  const snap = state.app?.snapshot;
  if (!el || !snap) return;
  const hb = Math.max(5, snap.cycleSeconds || snap.config.heartbeatSeconds || 60);
  const latestMkt = Math.max(0, ...snap.markets.map((m) => m.updatedAt || 0));
  const base =
    latestMkt > 0 && Date.now() - latestMkt < hb * 3000 ? latestMkt : state.lastSnapshotAt || Date.now();
  const target = snap.nextCycleAt && snap.nextCycleAt > 0 ? snap.nextCycleAt : base + hb * 1000;
  let remain = Math.ceil((target - Date.now()) / 1000);
  const label = document.getElementById("topbarScanLabel");
  const ring = document.getElementById("topbarScanRing");
  const busy = remain <= 0;
  if (busy) remain = 0;
  el.classList.toggle("busy", busy);
  const wsDot = document.getElementById("topbarWsDot");
  if (wsDot) {
    wsDot.style.display = snap.realtimeWs ? "inline-block" : "none";
  }
  el.title = snap.realtimeWs
    ? `${t("topbar.scanTitle")} · ${t("topbar.liveWsTag")}`
    : t("topbar.scanTitle");
  if (label) {
    const baseTxt = busy
      ? t("topbar.scanning")
      : t("topbar.scanCountdown", {
          mm: Math.floor(remain / 60),
          ss: String(remain % 60).padStart(2, "0"),
        });
    const txt = snap.realtimeWs ? `${t("topbar.liveWsTag")} · ${baseTxt}` : baseTxt;
    if (label.textContent !== txt) label.textContent = txt;
  }
  if (ring) {
    const pct = busy ? 1 : 1 - remain / hb;
    ring.setAttribute("stroke-dashoffset", String(((1 - Math.max(0, Math.min(1, pct))) * 50.27).toFixed(2)));
  }
}
