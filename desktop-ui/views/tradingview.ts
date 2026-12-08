import { esc } from "../format.ts";
import { getLang } from "../i18n.ts";
import { state } from "../state.ts";

export interface TvSymbolSpec {
  botSymbol: string;
  tvSymbol: string;
  label: string;
}

export const TV_SYMBOLS: TvSymbolSpec[] = [
  { botSymbol: "BTC_USDT", tvSymbol: "MEXC:BTCUSDT", label: "BTC / USDT" },
  { botSymbol: "ETH_USDT", tvSymbol: "MEXC:ETHUSDT", label: "ETH / USDT" },
  { botSymbol: "SOL_USDT", tvSymbol: "MEXC:SOLUSDT", label: "SOL / USDT" },
  { botSymbol: "XAU_USDT", tvSymbol: "OANDA:XAUUSD", label: "Gold · XAU" },
  { botSymbol: "NAS100_USDT", tvSymbol: "PEPPERSTONE:NAS100", label: "Nasdaq 100" },
  { botSymbol: "SPX500_USDT", tvSymbol: "OANDA:SPX500USD", label: "S&P 500" },
];

export const TV_INTERVALS: Array<{ value: string; label: string }> = [
  { value: "15", label: "15m" },
  { value: "60", label: "1H" },
  { value: "240", label: "4H" },
  { value: "D", label: "1D" },
];

export function resolveTvSymbol(botSymbol: string): TvSymbolSpec {
  return TV_SYMBOLS.find((s) => s.botSymbol === botSymbol) ?? TV_SYMBOLS[0]!;
}

export function buildTradingViewUrl(botSymbol: string, interval: string): string {
  const spec = resolveTvSymbol(botSymbol);
  const safeInterval = TV_INTERVALS.some((i) => i.value === interval) ? interval : "60";
  const isLight = state.theme === "frost";
  const theme = isLight ? "light" : "dark";
  const toolbarBg = isLight ? "f4f5f7" : "0a0a0c";
  const params = new URLSearchParams({
    symbol: spec.tvSymbol,
    interval: safeInterval,
    hidesidetoolbar: "0",
    symboledit: "1",
    saveimage: "0",
    toolbarbg: toolbarBg,
    theme,
    style: "1",
    timezone: "Etc/UTC",
    withdateranges: "1",
    locale: getLang() === "pt" ? "pt" : "en",
  });
  return `https://s.tradingview.com/widgetembed/?${params.toString()}`;
}

export function renderTradingViewHtml(
  activeSymbol = state.tvSymbol,
  activeInterval = state.tvInterval
): string {
  const symBtns = TV_SYMBOLS.map((s) => {
    const cls = s.botSymbol === activeSymbol ? "btn btn-sm btn-primary" : "btn btn-sm";
    return `<button class="${cls}" data-tv-symbol="${esc(s.botSymbol)}">${esc(s.label)}</button>`;
  }).join("");

  const intBtns = TV_INTERVALS.map((iv) => {
    const cls = iv.value === activeInterval ? "btn btn-sm btn-primary" : "btn btn-sm";
    return `<button class="${cls}" data-tv-interval="${esc(iv.value)}">${esc(iv.label)}</button>`;
  }).join("");

  const spec = resolveTvSymbol(activeSymbol);
  const url = buildTradingViewUrl(activeSymbol, activeInterval);

  return `
    <div id="tvShell" class="card tv-shell">
      <div class="tv-toolbar">
        <div class="tv-group">
          ${symBtns}
        </div>
        <div class="tv-group">
          ${intBtns}
          <span id="tvActiveBadge" class="badge mono">${esc(spec.tvSymbol)}</span>
        </div>
      </div>
      <div class="tv-frame-wrap">
        <iframe
          id="tvFrame"
          class="tv-frame"
          src="${esc(url)}"
          title="TradingView ${esc(spec.label)}"
          allowtransparency="true"
          frameborder="0"
          scrolling="no"
          allowfullscreen
        ></iframe>
      </div>
    </div>
  `;
}

export function patchTradingViewInPlace(): boolean {
  return Boolean(document.getElementById("tvShell"));
}
