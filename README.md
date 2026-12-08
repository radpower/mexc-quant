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

### 1. Native Rust + Tauri v2 Desktop Terminal (~4.3 MB)
- **Obsidian OLED Interface, Themes & Languages:** Switch between `OBSIDIAN`, `GRAPHITE`, and `FROST` themes and toggle instantaneously between **English** (default) and **Português (PT-PT)**, with animated numeric counters, directional tab transitions, Privacy Mode (`H` shortcut or eye button to blur balances), and global hotkeys (`1`–`7` tabs, `M` manual order, `R` refresh, `Esc`).
- **Account Isolation & Security:** Each user gets an independent account (`scrypt` salted password hashing + Bearer token + isolated SQLite database). **Create Account** is shown on first device setup; subsequent launches remember or prompt according to your preference.
- **SHA-256 Verified Auto-Updater:** Automatically checks GitHub Releases, verifies exact byte length and `SHA256SUMS.txt` checksums, silently installs to your chosen directory (`/D=<path>`), and relaunches the updated app.

### 2. Plan-Aware Related News & Multi-Asset Strategies
- **Related News Impact Radar:** Fetches live crypto, metals, US indices, and macro headlines from zero-key public RSS feeds and automatically scores/ranks every headline against your active investment plan (`symbols` + currently open positions), tagging `HIGH IMPACT`, `RELEVANT`, and `MARKET` catalysts.
- **6 Live Markets via Public MEXC Futures Data:** `BTC_USDT`, `ETH_USDT`, `SOL_USDT`, `XAU_USDT`, `NAS100_USDT`, and `SPX500_USDT` — no paid data subscriptions or API keys needed during Paper validation.
- **6 Strictly Causal Strategies (Zero Lookahead Bias):**
  - `intraday_15m_momentum` (15m EMA 20/50 + RSI + 8-bar breakout)
  - `trend_pullback` (1h EMA 50/200 + ADX + RSI pullback reclaim)
  - `trend_atr_breakout` (1h 24h Donchian + ATR filter + 2.5R TP)
  - `donchian_trend_wide` (1h 48h Donchian breakout + 3.0R TP)
  - `cta_trailing_trend` (4-day Donchian + Chandelier 3.5x ATR trailing stop)
  - `turtle_4h_trend` (4h resampled 55-bar Turtle breakout + 4h ATR trail)
- **Manual Paper Order Testing & Live Pre-Flight Checklist:** Open risk-sized `LONG` or `SHORT` paper positions directly from the Dashboard, or run a read-only MEXC Futures Live Readiness Checklist from Settings (without persisting live secrets on the server).

### 3. Live Backtester, Analytics, Alerts & Telegram Mirror
- **Live Historical Backtester & What-If Simulator:** Fetch real `30D` / `90D` historical MEXC candles inside the Simulator tab, inspect Return %, Win Rate, Profit Factor, and Max Drawdown curves for any strategy/asset, and apply strategies in 1 click.
- **Per-Asset Analytics, 90-Day Heatmap & Trade Journal:** Breakdown of net PnL per symbol, best UTC trading hour, win/loss streaks, daily calendar heatmap, CSV export, and editable per-trade journal notes stored in SQLite.
- **Custom Price Alerts & Telegram Dark-Mode Mirror:** Set above/below price triggers notified on both Windows native toasts and Telegram, inspect live bot chat history with inline buttons (`Positions`, `Markets`, `Pause`, `Resume`, `CSV`, `Kill-Switch`), and receive automated Sunday weekly summaries.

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
| **Fixed Risk / Trade** | `1.0%` equity (`10 USDT` on `1,000 USDT`) | Positions sized cleanly from exact Stop Loss distance |
| **Drawdown Throttle** | `-15%` from peak equity | Automatically halves position risk (`0.5%`) during drawdowns |
| **Emergency Kill-Switch** | `-20%` from peak equity | Liquidates all open paper positions, halts entries, alerts Telegram |
| **Daily Max Loss Guard** | Configurable `% / UTC day` | Optional daily loss cap pausing new entries until `00:00 UTC` |
| **Leverage & Exposure** | Max `3x` isolated · Max `3` positions · `1`/sector | Prevents correlated crypto/metals/indices overexposure |
| **TradFi Session & Spread** | Weekend lock (`Fri 21:00` → `Sun 23:00 UTC`) · `0.15%` max spread | Blocks illiquid weekend gaps and wide quotes on Gold / Indices |
| **Realistic Cost Model** | `0.06%` taker/side + `0.03%` slippage/side + `8h` funding | Eliminates synthetic zero-fee backtest inflation |

---

## Reference & Commands

<details>
  <summary><strong>Telegram Bot Commands</strong></summary>
  <br />

| Command | Action |
| :--- | :--- |
| `/status` | Account equity, drawdown (`X% / 20%`), open positions, strategy & runtime days |
| `/markets` | Live bids/asks, spreads, and 8h funding rates for tracked markets |
| `/pnl` | Net PnL, ROI %, Win Rate, Profit Factor, fees & funding totals |
| `/positions` | Open positions with live mark price, uPnL, Stop Loss, and Take Profit |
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
