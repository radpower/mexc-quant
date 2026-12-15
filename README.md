<p align="center">
  <img src="./docs/assets/hero-v2.svg" alt="MEXC Quant — Native Rust Futures Terminal & 24/7 Cloud Engine" width="100%" />
</p>

<p align="center">
  <img src="./docs/assets/logo.png" alt="MEXC Quant Logo" width="76" />
</p>

<h1 align="center">MEXC Quant</h1>

<p align="center">
  <strong>Systematic Futures Engine. Native Rust Desktop Terminal. Zero-Cost Cloud Sync.</strong><br />
  A complete quantitative paper-trading stack combining a native <strong>Rust + Tauri v2</strong> Windows desktop app (~4.3 MB), a multi-profile <strong>Node.js 22+ / SQLite</strong> 24/7 cloud engine, plan-aware <strong>Related News</strong>, live historical backtesting, <strong>TradingView</strong> charts, an authentic <strong>Telegram Dark-Mode chat mirror</strong>, and strict programmatic risk guardrails.
</p>

<p align="center">
  <a href="https://github.com/radpower/mexc-quant/releases/latest">
    <img src="https://img.shields.io/github/v/release/radpower/mexc-quant?style=flat-square&labelColor=0a0a0a&color=7fe3c4&label=Latest%20Release" alt="Latest Release" />
  </a>
  <img src="https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011-171717?style=flat-square&labelColor=0a0a0a" alt="Windows 10/11" />
  <img src="https://img.shields.io/badge/Desktop-Rust%20%2B%20Tauri%20v2-171717?style=flat-square&labelColor=0a0a0a&logo=rust&logoColor=7fe3c4" alt="Rust + Tauri v2" />
  <img src="https://img.shields.io/badge/Engine-Node.js%2022%2B%20%C2%B7%20SQLite-171717?style=flat-square&labelColor=0a0a0a&logo=nodedotjs&logoColor=7fe3c4" alt="Node.js 22+ & SQLite" />
  <img src="https://img.shields.io/badge/Languages-EN%20%7C%20PT--PT-0a0a0a?style=flat-square&labelColor=0a0a0a&color=7fe3c4" alt="EN | PT-PT" />
</p>

<p align="center">
  🌐 <strong>English</strong> &nbsp;·&nbsp; <a href="./README.pt.md">Português (PT-PT)</a>
</p>

<p align="center">
  <a href="https://github.com/radpower/mexc-quant/releases/latest"><strong>⬇ Download Windows Installer (.exe)</strong></a>
  &nbsp;•&nbsp;
  <a href="#architecture">Architecture</a>
  &nbsp;•&nbsp;
  <a href="#features">Features</a>
  &nbsp;•&nbsp;
  <a href="#self-hosting-setup">Self-Hosting Setup</a>
  &nbsp;•&nbsp;
  <a href="#risk-guardrails">Risk Guardrails</a>
  &nbsp;•&nbsp;
  <a href="#building-from-source">Build from Source</a>
</p>

---

## Architecture

<p align="center">
  <img src="./docs/assets/architecture-v2.svg" alt="MEXC Quant Architecture Pipeline" width="100%" />
</p>

---

## Features

### 1. Native Rust + Tauri v2 Desktop Terminal (~4.4 MB)
- **5-Workspace Architecture, Real-Time SSE Sync & Pro Terminal (`v3.6.0`):** Clean 5-tab rail (**Overview**, **Terminal**, **Research**, **Telegram Bot**, **Settings**) with segmented sub-tabs inside each workspace — **Overview** pairs with **Positions & History (Edge Attribution by Session/Day/Hour/Tag, MFE/MAE Autopsy, Journal Tags & History Filters)**; **Terminal** features a **TradingView** | **Bot Chart (SL/TP + Pending Orders + R-Multiple Markers)** toggle alongside an interactive **Risk & Position Calculator** (`Market`, `Limit`, `Stop-Entry` pending orders, instant margin/R:R/liquidation/fees preview), **Close 25% / 50%** partial buttons, manual **Trailing Stop** editor, and the **All-6 Quant Desk**; and **Research** houses **Related News + Macro Calendar**, **Simulator + Live Shadow Arena (Parallel Evaluation & 1-Click Promote) + 12-Strategy Comparator + Monte Carlo / Walk-Forward / 6×6 Correlation**, and **Glossary & Strategies**.
- **System Tray, Command Palette (`Ctrl+K`) & Backup/Reports:** Native Windows tray menu (**Open Dashboard**, **Open Positions**, **Pause / Resume Bot**, **Mute Sounds**, live **Equity + uPnL** tooltip, and optional **Minimize to Tray** on close), global **`Ctrl+K` Command Palette**, real-time **SSE (`GET /api/v1/events`)** push stream with automatic fallback polling, `OBSIDIAN`/`GRAPHITE`/`FROST` themes, **English** / **Português (PT-PT)**, Privacy Mode (`H`), and 1-click **JSON Backup / Restore** + **Printable HTML Report**.
- **Account Isolation & Security:** Each user gets an independent account (`scrypt` salted password hashing + Bearer token + isolated SQLite database). **Create Account** is shown on first device setup; subsequent launches remember or prompt according to your preference.
- **SHA-256 Verified Auto-Updater:** Automatically checks GitHub Releases, verifies exact byte length and `SHA256SUMS.txt` checksums, silently installs to your chosen directory (`/D=<path>`), and relaunches the updated app.

### 2. Quant Desk Committee, Macro Calendar & 12 Causal Strategies
- **Quant Desk Committee & Regime Detection:** Classifies every symbol's live market regime (`TRENDING` / `RANGING` / `HIGH_VOL` via ADX14, EMA 50/200, and ATR% vs 100-bar median) and runs a Bull vs Bear + Risk Judge synthesis (`GO`, `GO SMALLER`, `NO-GO`) with confidence %, Entry, Stop Loss, T1, T2, and R:R levels (`GET /api/v1/desk`).
- **FOMC / CPI / NFP Macro Calendar & Blackout Guard:** Tracks high-impact US macro releases (`NFP`, `CPI`, `PPI`, `PCE`, `FOMC`) via deterministic schedule + live feed (`GET /api/v1/macro`), sends a 1h Telegram heads-up, and blocks new entries inside `±30m` (configurable `5–120m`) during macro spikes.
- **Related News Impact Radar:** Fetches live crypto, metals, US indices, and macro headlines from zero-key public RSS feeds and automatically scores/ranks every headline against your active investment plan (`symbols` + currently open positions), tagging `HIGH IMPACT`, `RELEVANT`, and `MARKET` catalysts.
- **6 Live Markets via Public MEXC WebSocket (`wss://contract.mexc.com/edge`) & Futures Data:** `BTC_USDT`, `ETH_USDT`, `SOL_USDT`, `XAU_USDT`, `NAS100_USDT`, and `SPX500_USDT` — zero-cost unauthenticated WebSocket ticker stream with a **2-second SL/TP, T1 breakeven & price-alert evaluation loop** (causal strategy entries remain locked to closed bars), synced with live MEXC per-symbol contract taker fees (`mexc_auto`: `0.00%–0.02%`) and optional **Maker Post-Only (`0.00%` Fee)** simulation for limit entries/T1/TP (with real taker fee + slippage enforced on stops/emergency exits).
- **12 Strictly Causal Strategies (Zero Lookahead Bias):**
  - `auto_regime_router` (1h causal regime router: `trend_atr_breakout` when `ADX >= 22`, RSI mean-reversion when `ADX < 19`, paused during `HIGH_VOL`)
  - `scalp_1m_active` (1m EMA 5/15 + RSI 10 + 3-bar breakout + ADX filter)
  - `scalp_5m_momentum` (5m EMA 9/21 + RSI + 5-bar breakout + ADX filter)
  - `intraday_15m_momentum` (15m EMA 20/50 + RSI + 8-bar breakout)
  - `mean_reversion_rsi` (15m extreme RSI mean reversion in `ADX < 20` ranging markets)
  - `trend_atr_breakout` (1h EMA 50/200 + ADX/ATR filter + 24h Donchian + 2.5R TP)
  - `trend_pullback` (1h EMA 50/200 + ADX + RSI pullback reclaim)
  - `donchian_trend_wide` (1h 48h Donchian breakout + 3.0R TP)
  - `cta_trailing_trend` (4-day Donchian + Chandelier 3.5x ATR trailing stop)
  - `turtle_4h_trend` (4h resampled 55-bar Turtle breakout + 4h ATR trail)
  - `crypto_vol_trend` (1h EMA 20/100 + ADX >= 22 + 24-bar volatility trend breakout)
  - `dual_momentum` (1h 24h ROC + EMA 50 slope + RSI confirmation)
- **T1/T2 Partial Exits, Drag SL/TP, Time-Stop & Per-Symbol Strategy Matrix:** Automatically scales out 50% at `T1` (moving Stop Loss to breakeven + fee buffer), tracks live `MFE`/`MAE` and `Liquidation Price`, enforces optional **Time-Stop** (`timeStopHours`) for stagnant trades, alerts Telegram on **Extreme Funding** (`>= 0.05%`), supports deterministic **Per-Symbol Strategy Overrides** (`symbolStrategies` taking clear precedence over the global strategy or `Inherit Global`), and lets you drag SL/TP lines directly on the chart or configure a **Live Max Order Cap (USDT)** + **JSON Presets** in Settings.

### 3. Monte Carlo, Walk-Forward, Correlation & Executive PNG Telegram
- **12-Strategy Portfolio Comparator, Auto-Optimize, Monte Carlo & 6×6 Correlation:** Rank all 12 strategies across your portfolio (`30D` / `90D`), **Auto-Optimize Per Asset** in 1 click, run **1,000-run Bootstrap Monte Carlo** simulations (`P5`/`Median`/`P95`, `P95 Max DD`, Kill-Switch prob) + **67/33 Walk-Forward** robustness checks, and inspect the live **6×6 Log-Return Correlation Matrix** alongside **MFE/MAE Trade Autopsy** insights.
- **Per-Asset Analytics, 90-Day Heatmap & Trade Journal:** Breakdown of net PnL per symbol, best UTC trading hour, win/loss streaks, daily calendar heatmap, CSV export, and editable per-trade journal notes stored in SQLite.
- **Executive `1080×720` PNG Tearsheets & Telegram Pro (`v3.6.0`):** Generate high-resolution Obsidian OLED performance tearsheets (`/report` on demand, daily `21:00 UTC` brief, and Sunday weekly executive report), **Drawdown Underwater** & **PnL by Asset** PNG charts, multi-timeframe candlestick PNGs (`15m`, `1H`, `4H` with Entry/SL/T1/TP/Pending lines via `/chart`), `/alerts` price alert manager, `/macro` countdown + 15m pre-blackout warnings, `/notify` per-category filters & UTC quiet hours, `/health` VM & WS watchdog telemetry, `/positions` with 50% partial close & SL/TP nudge buttons, `/desk`, `/news`, `/strategy`, `/risk`, `/trade`, and automated GitHub Release notifications (`ReleaseWatcher`).

---

## Self-Hosting Setup

Deploy your own private **24/7 Cloud Engine** on any Ubuntu VPS (compatible with free-tier VMs) or run it locally alongside the Windows desktop app.

### 1. Clone & Configure Environment

Requires **Node.js `>= 22.18`** (uses built-in `node:sqlite`, native `fetch`, TypeScript strip-types, and `node:test`).

```bash
git clone https://github.com/radpower/mexc-quant.git
cd mexc-quant
cp .env.example .env
```

Edit `.env` with your preferences:
- Keep `BOT_MODE=paper` and leave `MEXC_API_KEY` / `MEXC_API_SECRET` blank for Paper Trading (market prices and klines are fetched from public MEXC Futures endpoints).
- Pick your default assets in `SYMBOLS` and strategy in `STRATEGY_NAME`.

### 2. Create Your Own Telegram Bot

1. Message [`@BotFather`](https://t.me/BotFather) on Telegram → run `/newbot`, choose a name/username, and copy the **Bot Token**.
2. Message [`@userinfobot`](https://t.me/userinfobot) → copy your numeric **Chat ID**.
3. Set both in `.env`:

```env
TELEGRAM_BOT_TOKEN=1234567890:AA...your_bot_token...
TELEGRAM_CHAT_ID=123456789
CLOUD_API_PORT=8787
```

*(Other team members can register their own accounts directly from the Windows app and link their own Telegram in seconds by sending `/link <CODE>` to your bot.)*

### 3. Start the 24/7 Server

**Option A — Run Locally (Windows PowerShell):**
```powershell
npm.cmd install
node src/cli/runMultiPaper.ts
```

**Option B — Deploy as a 24/7 `systemd` Service on Ubuntu (`0 EUR/month` Free-Tier Friendly):**
```bash
npm install
node deploy/buildServer.mjs
# Upload dist-server/paper-bot.cjs and your .env to your VPS, then run:
bash deploy/setup-ubuntu.sh
```

Verify your server is healthy:
```bash
curl http://<YOUR-SERVER-IP>:8787/api/v1/health
```

### 4. Connect the Windows Desktop App

1. Download **`MEXC-Quant-Setup-X.Y.Z.exe`** from **[Releases](https://github.com/radpower/mexc-quant/releases/latest)**.
2. Open **MEXC Quant** → click **Cloud Server** → enter `http://<YOUR-SERVER-IP>:8787` (or `http://127.0.0.1:8787` locally).
3. Create your first account (saved encrypted/isolated on your server) and send `/link <CODE>` to your Telegram bot from the **Telegram** tab.

---

## Risk Guardrails

Every Paper profile (and future Live execution gate) enforces strict capital-protection invariants by default:

| Rule | Default Guardrail | Purpose |
| :--- | :--- | :--- |
| **Drawdown Throttle** | `-15%` from peak equity | Automatically halves position risk (`0.5%`) during drawdowns |
| **Emergency Kill-Switch** | `-20%` from peak equity | Liquidates all open paper positions, halts entries, alerts Telegram |
| **Daily Max Loss Guard** | Configurable `% / UTC day` | Optional daily loss cap pausing new entries until `00:00 UTC` |
| **Sizing & Exposure** | `Fixed` (`1.0%`), `Vol-Scaled`, or `Quarter-Kelly` (monotonic `<= 1.0x`) · `3x` default (`1x–50x`), max `3` pos (`1–12`), `1`/cluster (`1–6`) | Sizes from exact SL distance while preventing correlated overexposure |
| **Trading Laws & Macro Guard** | 3-loss cool-off (`45m`), symbol post-SL cooldown (`15m`), Don't Chase (`<= 1 ATR`), Min Stop (`>= 0.5 ATR`), Min R:R (`>= 1.5`), Cost EV Gate (`>= 4x` cost), FOMC/CPI/NFP Blackout (`±30m`), optional Time-Stop & Extreme Funding (`>= 0.05%`) alert | Blocks revenge trading, macro volatility spikes, stagnant positions, and fee-negative setups |
| **TradFi Session & Spread** | Weekend lock (`Fri 21:00` → `Sun 23:00 UTC`) · `0.15%` max spread | Blocks illiquid weekend gaps and wide quotes on Gold / Indices |
| **Real MEXC Cost & Execution** | `mexc_auto` (`0.00%–0.02%` taker + `0.01%` slippage), `Maker Post-Only` (`0.00%` limit fee on entry/T1/TP; taker on SL), or `Stress-Test (0.06%)` · Live cap `50 USDT` | Matches live MEXC contract specs and limits live order exposure |

---

## Reference & Commands

<details>
  <summary><strong>Telegram Bot Commands</strong></summary>
  <br />

| Command | Action |
| :--- | :--- |
| `/status` | Account equity, drawdown (`X% / 20%`), open positions, strategy & runtime days |
| `/report` | Executive `1080×720` Obsidian PNG tearsheet (`daily` / `weekly` / live) |
| `/chart` | Obsidian `#080A0D` PNG equity curve & 1H candlesticks with Entry/SL/T1/TP lines |
| `/desk` | Quant Desk Committee verdict (`GO` / `GO SMALLER` / `NO-GO`) & Bull/Bear analysis |
| `/news` | Plan-aware news impact radar (`HIGH IMPACT` / `RELEVANT` / `MARKET`) |
| `/strategy` / `/risk` | Interactive inline menus to switch strategy, risk %, leverage, fee mode & sizing |
| `/trade` | Quick trade menu to open manual paper positions or close individual positions |
| `/markets` | Live bids/asks, spreads, and 8h funding rates for tracked markets |
| `/pnl` | Net PnL, ROI %, Win Rate, Profit Factor, fees & funding totals |
| `/positions` | Open positions with live mark price, uPnL, SL/TP, and inline close/chart buttons |
| `/history` | Recent closed trades |
| `/export` | Generates and sends full trade history as `.csv` |
| `/pause` / `/resume` | Pause new entries (keeps active SL/TP) or resume trading |
| `/kill` | Emergency close-all with confirmation prompt |
| `/link <CODE>` | Pairs your Telegram user with any account created in the Desktop app |

</details>

<details id="building-from-source">
  <summary><strong>Research, Backtesting & Building from Source</strong></summary>
  <br />

Prerequisites for building the native Windows installer from source:
- **Node.js `>= 22.18`** + **Rust toolchain (`rustc` / `cargo`)** + **Visual Studio C++ Build Tools**

```powershell
# Install workspace dependencies
npm.cmd install

# Fetch historical MEXC 1h klines & funding rates
node src/cli/fetchData.ts

# Run multi-asset backtest + 4-fold Walk-Forward validation
node src/cli/runBacktest.ts

# Run TypeScript checks + Node unit tests + Rust unit tests
npm.cmd run typecheck
npm.cmd test
Push-Location src-tauri; cargo test; Pop-Location

# Bundle frontend UI & compile single NSIS installer (output in release/)
npm.cmd run ui:build
npm.cmd run release
```

</details>

---

<p align="center">
  <samp>mexc-quant · rust + tauri v2 + typescript · <a href="https://github.com/radpower">radpower</a></samp>
</p>
