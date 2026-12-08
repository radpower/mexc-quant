import { esc, fmtMoney } from "./format.ts";

export interface EquityPoint {
  timestamp: number;
  equity: number;
  drawdownPct: number;
}

/**
 * Interactive Hero Equity SVG with hover crosshair & precision gradient fill.
 */
export function buildInteractiveEquitySvg(
  points: EquityPoint[],
  baseline: number
): string {
  const w = 680;
  const h = 205;
  const padX = 10;
  const padY = 18;

  if (!points || points.length < 2) {
    return `<div style="height:205px;display:grid;place-items:center;color:var(--color-faint);font-size:12px;">A aguardar primeiros dados...</div>`;
  }

  const step = Math.max(1, Math.floor(points.length / 180));
  const sampled = points.filter((_, idx) => idx % step === 0 || idx === points.length - 1);
  const vals = sampled.map((p) => p.equity);
  const trueMax = Math.max(...vals, baseline);
  const minVal = Math.min(...vals, baseline) * 0.996;
  const maxVal = trueMax * 1.004;
  const span = Math.max(1, maxVal - minVal);

  const coords = sampled.map((p, i) => ({
    x: padX + (i / Math.max(1, sampled.length - 1)) * (w - padX * 2),
    y: padY + (1 - (p.equity - minVal) / span) * (h - padY * 2),
    eq: p.equity,
    dd: p.drawdownPct,
    date: new Date(p.timestamp).toISOString().slice(0, 10),
  }));

  const linePath = coords
    .map((c, i) => `${i === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`)
    .join(" ");
  const areaPath = `${linePath} L${coords[coords.length - 1]!.x.toFixed(1)},${(h - padY).toFixed(
    1
  )} L${coords[0]!.x.toFixed(1)},${(h - padY).toFixed(1)} Z`;

  const last = coords[coords.length - 1]!;
  const positive = last.eq >= baseline;
  const stroke = positive ? "var(--color-ok)" : "var(--color-bad)";
  const stopRgb = positive ? "var(--ok-rgb)" : "var(--bad-rgb)";
  const gradId = positive ? "heroEqOk" : "heroEqBad";
  const baseY = padY + (1 - (baseline - minVal) / span) * (h - padY * 2);

  // Subtle horizontal gridlines (3 steps)
  const grids = [0.25, 0.5, 0.75].map((r) => {
    const gy = padY + r * (h - padY * 2);
    return `<line x1="${padX}" y1="${gy.toFixed(1)}" x2="${w - padX}" y2="${gy.toFixed(1)}" stroke="var(--color-line)" stroke-width="1" />`;
  });

  // Hidden serialized coordinates for lightweight hover crosshair
  const serialized = coords
    .map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)},${c.eq.toFixed(2)},${c.dd.toFixed(2)},${c.date}`)
    .join(";");

  return `
    <div class="eq-chart-wrap" data-points="${esc(serialized)}">
      <svg viewBox="0 0 ${w} ${h}" class="eq-svg">
        <defs>
          <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="rgb(${stopRgb} / 0.30)" />
            <stop offset="100%" stop-color="rgb(${stopRgb} / 0.0)" />
          </linearGradient>
        </defs>
        ${grids.join("")}
        <line x1="${padX}" y1="${baseY.toFixed(1)}" x2="${w - padX}" y2="${baseY.toFixed(1)}"
              stroke="var(--color-line-strong)" stroke-dasharray="4 4" stroke-width="1" />
        <path d="${areaPath}" fill="url(#${gradId})" />
        <path d="${linePath}" fill="none" stroke="${stroke}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" />
        <line id="eqCrosshairX" x1="0" y1="${padY}" x2="0" y2="${h - padY}" stroke="var(--color-fg)" stroke-opacity="0.28" stroke-dasharray="3 3" style="display:none;" />
        <circle id="eqCrosshairDot" cx="0" cy="0" r="4" fill="${stroke}" stroke="var(--color-canvas)" stroke-width="1.5" style="display:none;" />
        <circle cx="${last.x.toFixed(1)}" cy="${last.y.toFixed(1)}" r="4" fill="${stroke}" />
        <text x="${padX}" y="12" fill="var(--color-faint)" font-size="10" font-family="var(--font-mono)">Pico ${fmtMoney(trueMax)}</text>
        <text x="${w - padX}" y="12" text-anchor="end" fill="${stroke}" font-size="10.5" font-weight="600" font-family="var(--font-mono)">${fmtMoney(last.eq)} USDT</text>
        <text x="${padX}" y="${h - 3}" fill="var(--color-faint)" font-size="10" font-family="var(--font-mono)">${coords[0]!.date}</text>
        <text x="${w - padX}" y="${h - 3}" text-anchor="end" fill="var(--color-faint)" font-size="10" font-family="var(--font-mono)">${last.date}</text>
      </svg>
      <div id="eqTooltip" class="eq-tooltip mono"></div>
    </div>
  `;
}

/**
 * Crisp SVG Radial Ring Gauge for visual-first KPI display.
 */
export function buildRadialGaugeSvg(opts: {
  pct: number;
  centerTop: string;
  centerSub: string;
  colorClass: "ok" | "warn" | "bad" | "neutral";
}): string {
  const r = 34;
  const circ = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(100, opts.pct));
  const offset = circ * (1 - clamped / 100);
  const strokeColor =
    opts.colorClass === "ok"
      ? "var(--color-ok)"
      : opts.colorClass === "warn"
      ? "var(--color-warn)"
      : opts.colorClass === "bad"
      ? "var(--color-bad)"
      : "var(--color-fg)";

  return `
    <div class="gauge-ring-wrap">
      <svg width="88" height="88" viewBox="0 0 88 88" class="gauge-svg">
        <circle cx="44" cy="44" r="${r}" fill="none" stroke="rgb(var(--tint) / 0.08)" stroke-width="6.5" />
        <circle cx="44" cy="44" r="${r}" fill="none" stroke="${strokeColor}" stroke-width="6.5"
                stroke-linecap="round" stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}"
                transform="rotate(-90 44 44)" class="gauge-arc" />
      </svg>
      <div class="gauge-center">
        <div class="gauge-val mono">${esc(opts.centerTop)}</div>
        <div class="gauge-sub">${esc(opts.centerSub)}</div>
      </div>
    </div>
  `;
}

/**
 * Compact 24h price sparkline SVG inside each market card.
 */
export function buildSparklineSvg(prices: number[], symbol: string): string {
  if (!prices || prices.length < 2) {
    return `<svg viewBox="0 0 140 34" class="spark-svg"><line x1="2" y1="17" x2="138" y2="17" stroke="var(--color-line-strong)" stroke-dasharray="3 3" stroke-width="1.2" /></svg>`;
  }
  const w = 140;
  const h = 34;
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const span = Math.max(1e-9, max - min);
  const up = prices[prices.length - 1]! >= prices[0]!;
  const stroke = up ? "var(--color-ok)" : "var(--color-bad)";
  const stopRgb = up ? "var(--ok-rgb)" : "var(--bad-rgb)";
  const gid = `sp-${symbol.replace(/[^a-zA-Z0-9]/g, "")}`;

  const pts = prices.map((p, i) => ({
    x: 2 + (i / Math.max(1, prices.length - 1)) * (w - 4),
    y: 4 + (1 - (p - min) / span) * (h - 8),
  }));
  const line = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const area = `${line} L${pts[pts.length - 1]!.x.toFixed(1)},${h - 2} L${pts[0]!.x.toFixed(1)},${h - 2} Z`;

  return `
    <svg viewBox="0 0 ${w} ${h}" class="spark-svg">
      <defs>
        <linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="rgb(${stopRgb} / 0.28)" />
          <stop offset="100%" stop-color="rgb(${stopRgb} / 0.0)" />
        </linearGradient>
      </defs>
      <path d="${area}" fill="url(#${gid})" />
      <path d="${line}" fill="none" stroke="${stroke}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  `;
}

/**
 * Interactive chart crosshair listener (runs cleanly without rebinding per render).
 */
export function installChartCrosshair(): void {
  document.addEventListener("pointermove", (e) => {
    const wrap = (e.target as HTMLElement | null)?.closest<HTMLElement>(".eq-chart-wrap");
    if (!wrap) return;
    const raw = wrap.dataset.points;
    if (!raw) return;
    const svg = wrap.querySelector("svg");
    const line = wrap.querySelector<SVGLineElement>("#eqCrosshairX");
    const dot = wrap.querySelector<SVGCircleElement>("#eqCrosshairDot");
    const tip = wrap.querySelector<HTMLElement>("#eqTooltip");
    if (!svg || !line || !dot || !tip) return;

    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const parsed = raw.split(";").map((item) => {
      const [x, y, eq, dd, date] = item.split(",");
      return { x: Number(x), y: Number(y), eq: Number(eq), dd: Number(dd), date: date || "" };
    });
    const idx = Math.min(parsed.length - 1, Math.round(ratio * (parsed.length - 1)));
    const pt = parsed[idx];
    if (!pt) return;

    line.setAttribute("x1", pt.x.toFixed(1));
    line.setAttribute("x2", pt.x.toFixed(1));
    line.style.display = "block";
    dot.setAttribute("cx", pt.x.toFixed(1));
    dot.setAttribute("cy", pt.y.toFixed(1));
    dot.style.display = "block";

    tip.textContent = `${pt.date} · ${fmtMoney(pt.eq)} USDT · DD ${pt.dd.toFixed(1)}%`;
    const leftPct = (pt.x / 680) * 100;
    tip.style.left = `${Math.min(72, Math.max(6, leftPct - 12))}%`;
    tip.classList.add("show");
  });

  document.addEventListener("pointerout", (e) => {
    const wrap = (e.target as HTMLElement | null)?.closest<HTMLElement>(".eq-chart-wrap");
    if (!wrap || wrap.contains(e.relatedTarget as Node | null)) return;
    const line = wrap.querySelector<SVGLineElement>("#eqCrosshairX");
    const dot = wrap.querySelector<SVGCircleElement>("#eqCrosshairDot");
    const tip = wrap.querySelector<HTMLElement>("#eqTooltip");
    if (line) line.style.display = "none";
    if (dot) dot.style.display = "none";
    if (tip) tip.classList.remove("show");
  });
}
