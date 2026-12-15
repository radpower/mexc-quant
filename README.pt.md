<p align="center">
  <img src="./docs/assets/hero-v2.svg" alt="MEXC Quant — Terminal Rust Nativo & Motor Cloud 24/7" width="100%" />
</p>

<p align="center">
  <img src="./docs/assets/logo.png" alt="Logótipo MEXC Quant" width="76" />
</p>

<h1 align="center">MEXC Quant</h1>

<p align="center">
  <strong>Motor Quantitativo de Futuros. Terminal Rust Nativo para Windows. Sincronização Cloud 24/7.</strong><br />
  Uma stack completa de paper trading quantitativo que combina uma aplicação Windows nativa em <strong>Rust + Tauri v2</strong> (~4.3 MB), motor Cloud 24/7 em <strong>Node.js 22+ / SQLite</strong> para múltiplos perfis, radar de <strong>Notícias Relevantes</strong> ligado ao teu plano, backtester histórico ao vivo, gráficos <strong>TradingView</strong>, espelho autêntico do <strong>Telegram Dark Mode</strong> e regras rígidas de gestão de risco.
</p>

<p align="center">
  <a href="https://github.com/radpower/mexc-quant/releases/latest">
    <img src="https://img.shields.io/github/v/release/radpower/mexc-quant?style=flat-square&labelColor=0a0a0a&color=7fe3c4&label=Latest%20Release" alt="Última Versão" />
  </a>
  <img src="https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011-171717?style=flat-square&labelColor=0a0a0a" alt="Windows 10/11" />
  <img src="https://img.shields.io/badge/Desktop-Rust%20%2B%20Tauri%20v2-171717?style=flat-square&labelColor=0a0a0a&logo=rust&logoColor=7fe3c4" alt="Rust + Tauri v2" />
  <img src="https://img.shields.io/badge/Engine-Node.js%2022%2B%20%C2%B7%20SQLite-171717?style=flat-square&labelColor=0a0a0a&logo=nodedotjs&logoColor=7fe3c4" alt="Node.js 22+ & SQLite" />
  <img src="https://img.shields.io/badge/Idiomas-EN%20%7C%20PT--PT-0a0a0a?style=flat-square&labelColor=0a0a0a&color=7fe3c4" alt="EN | PT-PT" />
</p>

<p align="center">
  🌐 <a href="./README.md">English</a> &nbsp;·&nbsp; <strong>Português (PT-PT)</strong>
</p>

<p align="center">
  <a href="https://github.com/radpower/mexc-quant/releases/latest"><strong>⬇ Descarregar Instalador Windows (.exe)</strong></a>
  &nbsp;•&nbsp;
  <a href="#arquitetura">Arquitetura</a>
  &nbsp;•&nbsp;
  <a href="#funcionalidades">Funcionalidades</a>
  &nbsp;•&nbsp;
  <a href="#configuração-self-hosting">Configuração Cloud</a>
  &nbsp;•&nbsp;
  <a href="#proteções-de-risco">Proteções de Risco</a>
  &nbsp;•&nbsp;
  <a href="#compilar-de-raiz">Compilar de Raiz</a>
</p>

---

## Arquitetura

<p align="center">
  <img src="./docs/assets/architecture-v2.svg" alt="Arquitetura MEXC Quant" width="100%" />
</p>

---

## Funcionalidades

### 1. Terminal Windows Nativo em Rust + Tauri v2 (~4.4 MB)
- **5 Áreas de Trabalho, Streaming SSE & Terminal Pro (`v3.6.0`):** Barra lateral limpa com 5 áreas (**Visão Geral**, **Terminal**, **Análise & Guia**, **Telegram Bot**, **Definições**) — **Visão Geral** junta-se a **Posições & Histórico (Atribuição de Edge por Sessão/Dia/Hora/Tag, Autópsia MFE/MAE, Tags de Journal & Filtros)**; o **Terminal** alterna entre **TradingView** e **Gráfico Bot (SL/TP + Ordens Pendentes + Marcadores R)** com **Calculadora de Risco & Posição** interativa (`Market`, `Limit`, `Stop-Entry` pendentes, pré-visualização de margem/R:R/liquidação/taxas), botões **Fechar 25% / 50%**, editor manual de **Trailing Stop** e **Quant Desk (6)**; e **Análise & Guia** agrupa **Notícias + Macro**, **Simulador + Shadow Arena Ao Vivo (Comparação Paralela & Promover num Clique) + Comparador 12 Estratégias + Monte Carlo / Walk-Forward / Correlação 6×6** e **Dicionário & Estratégias**.
- **System Tray Dinâmico, Command Palette (`Ctrl+K`) & Backup:** Menu na bandeja do Windows (**Open Dashboard**, **Open Positions**, **Pause / Resume Bot**, **Mute Sounds**, tooltip em direto com **Equity + uPnL** e opção **Minimizar para a Bandeja**), paleta rápida **`Ctrl+K`**, stream **SSE (`GET /api/v1/events`)** com fallback automático, temas `OBSIDIAN`/`GRAPHITE`/`FROST`, **English** / **Português (PT-PT)**, Modo Privacidade (`H`), e **Backup/Restauro JSON** + **Relatório HTML imprimível**.
- **Isolamento de Contas & Segurança:** Cada utilizador tem conta própria (`scrypt` + token Bearer + base de dados SQLite isolada). **Criar Conta** aparece na primeira configuração do dispositivo; nos acessos seguintes entra com as tuas credenciais.
- **Auto-Updater Verificado por SHA-256:** Verifica novas releases no GitHub, valida tamanho e checksum `SHA256SUMS.txt`, instala silenciosamente na tua pasta (`/D=<caminho>`) e reabre a app automaticamente.

### 2. Comité Quant Desk, Calendário Macro & 12 Estratégias Causais
- **Comité Quant Desk & Deteção de Regime:** Classifica o regime em direto de cada ativo (`TRENDING` / `RANGING` / `HIGH_VOL` via ADX14, EMA 50/200 e ATR% vs mediana de 100 velas) e sintetiza argumentos Bull vs Bear + Juiz de Risco (`GO`, `GO SMALLER`, `NO-GO`) com confiança %, Entrada, Stop Loss, T1, T2 e R:R (`GET /api/v1/desk`).
- **Calendário Macro Económico (FOMC / CPI / NFP) & Blackout Guard:** Acompanha eventos macro dos EUA de alto impacto (`NFP`, `CPI`, `PPI`, `PCE`, `FOMC`) via calendário determinístico + feed ao vivo (`GET /api/v1/macro`), envia pré-aviso 1h no Telegram e bloqueia novas entradas durante `±30m` (configurável `5–120m`).
- **Notícias Relevantes ao Plano:** Recolhe notícias de cripto, metais, índices dos EUA e catalisadores macro em tempo real via RSS públicos (sem chaves pagas) e classifica cada notícia consoante os ativos e posições abertas do teu plano (`ALTO IMPACTO`, `RELEVANTE`, `MERCADO`).
- **6 Mercados em Tempo Real (WebSocket Público MEXC `wss://contract.mexc.com/edge` & Futures):** `BTC_USDT`, `ETH_USDT`, `SOL_USDT`, `XAU_USDT`, `NAS100_USDT` e `SPX500_USDT` — feed WebSocket gratuito sem API key paga com **motor de risco, SL/TP, Breakeven T1 e alertas de preço de 2 em 2 segundos** (as entradas das estratégias continuam estritamente causais no fecho de vela), sincronizado com as taxas reais por contrato (`mexc_auto`: `0.00%–0.02%`) e modo opcional **Maker Post-Only (`0.00%` Taxa)** em entradas limit/T1/TP (aplicando taxa taker + slippage em stops e fechos de emergência).
- **12 Estratégias Estritamente Causais (Zero Lookahead Bias):**
  - `auto_regime_router` (Router causal de regime 1h: `trend_atr_breakout` com `ADX >= 22`, reversão à média RSI com `ADX < 19`, pausa em `HIGH_VOL`)
  - `scalp_1m_active` (1m EMA 5/15 + RSI 10 + breakout 3 velas + filtro ADX)
  - `scalp_5m_momentum` (5m EMA 9/21 + RSI + breakout 5 velas + filtro ADX)
  - `intraday_15m_momentum` (15m EMA 20/50 + RSI + breakout de 8 velas)
  - `mean_reversion_rsi` (15m reversão à média por RSI extremo em mercado lateral `ADX < 20`)
  - `trend_atr_breakout` (1h EMA 50/200 + filtro ADX/ATR + Donchian 24h + TP 2.5R)
  - `trend_pullback` (1h EMA 50/200 + ADX + pullback RSI)
  - `donchian_trend_wide` (1h breakout Donchian 48h + TP 3.0R)
  - `cta_trailing_trend` (Donchian 4 dias + trailing stop Chandelier 3.5x ATR)
  - `turtle_4h_trend` (Breakout Turtle 55 velas 4h + trailing stop 4h)
  - `crypto_vol_trend` (1h EMA 20/100 + ADX >= 22 + breakout de tendência 24 velas)
  - `dual_momentum` (1h ROC 24h + inclinação EMA 50 + confirmação RSI)
- **Saídas Parciais T1/T2, Arrasto SL/TP, Time-Stop & Matriz por Símbolo:** Realiza automaticamente 50% em `T1` (movendo o SL para breakeven + taxas), regista `MFE`/`MAE` e `Preço de Liquidação`, aplica **Time-Stop** opcional (`timeStopHours`) para posições estagnadas, envia alerta Telegram de **Funding Extremo** (`>= 0.05%`), suporta **Estratégias por Símbolo** (`symbolStrategies` com precedência clara sobre a estratégia global ou `Herdar Global`), permite arrastar linhas SL/TP no gráfico e inclui **Limite Máx Live (USDT)** + **Presets JSON** nas Definições.

### 3. Monte Carlo, Walk-Forward, Correlação & Telegram Executivo PNG
- **Comparador de 12 Estratégias, Auto-Otimização, Monte Carlo & Correlação 6×6:** Classifica todas as 12 estratégias (`30D` / `90D`), faz **Auto-Otimização por Ativo** num clique, corre simulações **Bootstrap Monte Carlo (1.000 runs)** (`P5`/`Mediana`/`P95`, `P95 Max DD`, prob. Kill-Switch) + validação **Walk-Forward (67/33)**, e mostra a **Matriz de Correlação 6×6** ao vivo e a **Autópsia MFE/MAE**.
- **Análise por Ativo, Calendário 90D & Diário de Trades:** PnL desagregado por símbolo, melhor hora UTC, sequências máximas de ganhos/perdas, mapa de calor diário, exportação CSV e notas editáveis por trade em SQLite.
- **Relatórios PNG Executivos (`1080×720`) & Telegram Pro (`v3.6.0`):** Gera relatórios Obsidian OLED de alta resolução (`/report` sob pedido, resumo diário às `21:00 UTC` e executivo ao domingo), gráficos PNG de **Drawdown Underwater** e **PnL por Ativo**, velas multi-timeframe (`15m`, `1H`, `4H` com Entrada/SL/T1/TP/Ordens Pendentes via `/chart`), `/alerts` para gerir alertas de preço, `/macro` com contagem decrescente e aviso pré-blackout de 15m, `/notify` com filtros por categoria e horas de silêncio UTC, `/health` com telemetria e watchdog WS, `/positions` com fecho parcial 50% e ajuste rápido de SL/TP, `/desk`, `/news`, `/strategy`, `/risk`, `/trade` e alertas automáticos de novas releases (`ReleaseWatcher`).

---

## Configuração Self-Hosting

Podes correr o teu **Motor Cloud 24/7** gratuitamente numa VPS Ubuntu ou localmente no teu PC Windows.

### 1. Clonar & Configurar Ambiente

Requer **Node.js `>= 22.18`** (usa `node:sqlite`, `fetch` nativo, TypeScript nativo e `node:test`).

```bash
git clone https://github.com/radpower/mexc-quant.git
cd mexc-quant
cp .env.example .env
```

Edita o `.env` com as tuas preferências:
- Mantém `BOT_MODE=paper` e deixa `MEXC_API_KEY` / `MEXC_API_SECRET` vazios em Paper Trading.
- Define os ativos em `SYMBOLS` e a estratégia inicial em `STRATEGY_NAME`.

### 2. Criar o Teu Próprio Bot Telegram

1. Envia mensagem ao [`@BotFather`](https://t.me/BotFather) → `/newbot`, escolhe nome/username e copia o **Bot Token**.
2. Envia mensagem ao [`@userinfobot`](https://t.me/userinfobot) → copia o teu **Chat ID** numérico.
3. Coloca ambos no `.env`:

```env
TELEGRAM_BOT_TOKEN=1234567890:AA...o_teu_token...
TELEGRAM_CHAT_ID=123456789
CLOUD_API_PORT=8787
```

*(Qualquer outro utilizador pode criar conta própria na app Windows e associar o Telegram em segundos com `/link <CÓDIGO>`.)*

### 3. Iniciar o Servidor 24/7

**Opção A — Localmente (Windows PowerShell):**
```powershell
npm.cmd install
node src/cli/runMultiPaper.ts
```

**Opção B — Serviço `systemd` 24/7 em Ubuntu (`0 EUR/mês` compatível com VMs gratuitas):**
```bash
npm install
node deploy/buildServer.mjs
# Envia dist-server/paper-bot.cjs e .env para a VPS e executa:
bash deploy/setup-ubuntu.sh
```

Verifica a saúde da API:
```bash
curl http://<IP-DO-SERVIDOR>:8787/api/v1/health
```

### 4. Ligar a Aplicação Desktop Windows

1. Descarrega **`MEXC-Quant-Setup-X.Y.Z.exe`** em **[Releases](https://github.com/radpower/mexc-quant/releases/latest)**.
2. Abre o **MEXC Quant** → clica em **Cloud Server** → insere `http://<IP-DO-SERVIDOR>:8787` (ou `http://127.0.0.1:8787` localmente).
3. Cria a tua conta pessoal e envia `/link <CÓDIGO>` ao bot através do separador **Telegram**.

---

## Proteções de Risco

| Regra | Valor por Defeito | Objetivo |
| :--- | :--- | :--- |
| **Throttle de Drawdown** | `-15%` desde o pico | Reduz automaticamente o risco por trade para metade (`0.5%`) |
| **Kill-Switch de Emergência** | `-20%` desde o pico | Fecha todas as posições ao mercado, pausa entradas e avisa no Telegram |
| **Limite de Perda Diária** | Configurável (`% / dia UTC`) | Bloqueia novas entradas até às `00:00 UTC` caso o limite seja atingido |
| **Dimensionamento & Exposição** | `Fixed` (`1.0%`), `Vol-Scaled` ou `Quarter-Kelly` (`<= 1.0x`) · `3x` defeito (`1x–50x`), máx `3` pos (`1–12`), `1`/cluster (`1–6`) | Calcula tamanho pela distância ao SL evitando sobre-exposição |
| **Leis de Trading & Macro Guard** | Cool-off 3 perdas (`45m`), cooldown pós-SL (`15m`), Don't Chase (`<= 1 ATR`), Stop mín (`>= 0.5 ATR`), R:R mín (`>= 1.5`), Gate EV (`>= 4x` custos), Blackout FOMC/CPI/NFP (`±30m`), Time-Stop opcional & Alerta Funding Extremo (`>= 0.05%`) | Bloqueia revenge trading, picos macro, posições estagnadas e setups com expectativa negativa |
| **Sessão TradFi & Spread** | Bloqueio ao fim de semana (`Sex 21:00` → `Dom 23:00 UTC`) · Spread máx `0.15%` | Evita gaps ilíquidos e spreads largos em Ouro e Índices |
| **Custos Reais & Execução** | `mexc_auto` (`0.00%–0.02%` taker + `0.01%` slippage), `Maker Post-Only` (`0.00%` em entrada/T1/TP; taker em SL) ou `Stress-Test (0.06%)` · Cap Live `50 USDT` | Reflete taxas reais da MEXC e limita exposição em ordens Live |

---

## Referência & Comandos

<details>
  <summary><strong>Comandos do Bot Telegram</strong></summary>
  <br />

| Comando | Ação |
| :--- | :--- |
| `/status` | Equity atual, drawdown (`X% / 20%`), posições abertas, estratégia e dias ativos |
| `/report` | Relatório executivo PNG Obsidian `1080×720` (`daily` / `weekly` / live) |
| `/chart` | Gráficos PNG Obsidian `#080A0D` da curva de equity e velas 1H com Entry/SL/T1/TP |
| `/desk` | Parecer do Comité Quant Desk (`GO` / `GO SMALLER` / `NO-GO`) e análise Bull/Bear |
| `/news` | Radar de notícias ligado ao plano (`ALTO IMPACTO` / `RELEVANTE` / `MERCADO`) |
| `/strategy` / `/risk` | Menus interativos para alterar estratégia, risco %, alavancagem, taxas e sizing |
| `/trade` | Menu rápido de trading para abrir ordens manuais ou fechar posições |
| `/markets` | Preços bid/ask, spread e funding rates de 8h dos ativos seguidos |
| `/pnl` | Lucro líquido, ROI %, Win Rate, Profit Factor, taxas e funding |
| `/positions` | Posições abertas com mark price, uPnL, SL/TP e botões de fecho/gráfico |
| `/history` | Trades fechados recentemente |
| `/export` | Gera e envia o histórico completo em `.csv` |
| `/pause` / `/resume` | Pausa novas entradas (mantém SL/TP ativos) ou retoma o bot |
| `/kill` | Fecho de emergência com confirmação |
| `/link <CÓDIGO>` | Liga a tua conta do Telegram ao teu perfil na App PC |

</details>

<details id="compilar-de-raiz">
  <summary><strong>Investigação, Backtesting & Compilar de Raiz</strong></summary>
  <br />

Pré-requisitos no Windows:
- **Node.js `>= 22.18`** + **Rust (`rustc` / `cargo`)** + **Visual Studio C++ Build Tools**

```powershell
npm.cmd install
node src/cli/fetchData.ts
node src/cli/runBacktest.ts

npm.cmd run typecheck
npm.cmd test
Push-Location src-tauri; cargo test; Pop-Location

npm.cmd run ui:build
npm.cmd run release
```

</details>

---

<p align="center">
  <samp>mexc-quant · rust + tauri v2 + typescript · <a href="https://github.com/radpower">radpower</a></samp>
</p>
