import { fmtMoney } from "./format.ts";

export function buildEquitySvg(
  points: Array<{ timestamp: number; equity: number }>,
  baseline: number
): string {
  const width = 640;
  const height = 195;
  const padX = 12;
  const padY = 18;

  if (!points || points.length < 2) {
    return `<div style="height:195px;display:grid;place-items:center;color:var(--color-faint);font-size:12px;">Sem histórico suficiente ainda.</div>`;
  }

  const step = Math.max(1, Math.floor(points.length / 220));
  const sampled = points.filter((_, idx) => idx % step === 0 || idx === points.length - 1);
  const rawVals = sampled.map((p) => p.equity);
  const trueMax = Math.max(...rawVals, baseline);
  const minVal = Math.min(...rawVals, baseline) * 0.995;
  const maxVal = trueMax * 1.005;
  const span = Math.max(1, maxVal - minVal);

  const coords = sampled.map((p, i) => ({
    x: padX + (i / Math.max(1, sampled.length - 1)) * (width - padX * 2),
    y: padY + (1 - (p.equity - minVal) / span) * (height - padY * 2),
    equity: p.equity,
  }));

  const linePath = coords
    .map((c, i) => `${i === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`)
    .join(" ");
  const areaPath = `${linePath} L${coords[coords.length - 1]!.x.toFixed(1)},${(
    height - padY
  ).toFixed(1)} L${coords[0]!.x.toFixed(1)},${(height - padY).toFixed(1)} Z`;

  const lastEq = coords[coords.length - 1]!.equity;
  const positive = lastEq >= baseline;
  const strokeColor = positive ? "var(--color-ok)" : "var(--color-bad)";
  const gradId = positive ? "eqGradOk" : "eqGradBad";
  const stopRgb = positive ? "var(--ok-rgb)" : "var(--bad-rgb)";
  const baseY = padY + (1 - (baseline - minVal) / span) * (height - padY * 2);

  const startLabel = new Date(sampled[0]!.timestamp).toISOString().slice(0, 10);
  const endLabel = new Date(sampled[sampled.length - 1]!.timestamp).toISOString().slice(0, 10);

  return `
    <svg viewBox="0 0 ${width} ${height}" style="width:100%;height:195px;display:block;">
      <defs>
        <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="rgb(${stopRgb} / 0.28)" />
          <stop offset="100%" stop-color="rgb(${stopRgb} / 0.0)" />
        </linearGradient>
      </defs>
      <line x1="${padX}" y1="${baseY.toFixed(1)}" x2="${width - padX}" y2="${baseY.toFixed(1)}"
            stroke="var(--color-line-strong)" stroke-dasharray="4 4" stroke-width="1" />
      <path d="${areaPath}" fill="url(#${gradId})" />
      <path d="${linePath}" fill="none" stroke="${strokeColor}" stroke-width="2" stroke-linejoin="round" />
      <circle cx="${coords[coords.length - 1]!.x.toFixed(1)}" cy="${coords[coords.length - 1]!.y.toFixed(1)}" r="3.5" fill="${strokeColor}" />
      <text x="${padX + 2}" y="13" fill="var(--color-faint)" font-size="10" font-family="var(--font-mono)">Pico ${fmtMoney(trueMax)} USDT</text>
      <text x="${width - padX - 2}" y="13" text-anchor="end" fill="${strokeColor}" font-size="10.5" font-weight="600" font-family="var(--font-mono)">${fmtMoney(lastEq)} USDT</text>
      <text x="${padX + 2}" y="${height - 3}" fill="var(--color-faint)" font-size="10" font-family="var(--font-mono)">${startLabel}</text>
      <text x="${width - padX - 2}" y="${height - 3}" text-anchor="end" fill="var(--color-faint)" font-size="10" font-family="var(--font-mono)">${endLabel}</text>
    </svg>
  `;
}
