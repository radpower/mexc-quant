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

### 1. Terminal Windows Nativo em Rust + Tauri v2 (~4.3 MB)
- **Interface Obsidian OLED, Temas & Idiomas:** Alterna entre os temas `OBSIDIAN`, `GRAPHITE` e `FROST`, muda instantaneamente entre **English** (por defeito) e **Português (PT-PT)**, usa o Modo Privacidade (tecla `H` ou ícone de olho para desfocar saldos) e atalhos rápidos (`1`–`7` separadores, `M` ordem manual, `R` atualizar, `Esc`).
- **Isolamento de Contas & Segurança:** Cada utilizador tem conta própria (`scrypt` + token Bearer + base de dados SQLite isolada). **Criar Conta** aparece na primeira configuração do dispositivo; nos acessos seguintes entra com as tuas credenciais.
- **Auto-Updater Verificado por SHA-256:** Verifica novas releases no GitHub, valida tamanho e checksum `SHA256SUMS.txt`, instala silenciosamente na tua pasta (`/D=<caminho>`) e reabre a app automaticamente.

### 2. Radar de Notícias Relevantes & Estratégias Multi-Ativo
- **Notícias Relevantes ao Plano:** Recolhe notícias de cripto, metais, índices dos EUA e catalisadores macro em tempo real via RSS públicos (sem chaves pagas) e classifica cada notícia consoante os ativos e posições abertas do teu plano (`ALTO IMPACTO`, `RELEVANTE`, `MERCADO`).
- **6 Mercados em Direto (Dados Públicos MEXC Futures):** `BTC_USDT`, `ETH_USDT`, `SOL_USDT`, `XAU_USDT`, `NAS100_USDT` e `SPX500_USDT` — sem assinaturas pagas nem chaves obrigatórias em Paper Trading.
- **6 Estratégias Estritamente Causais (Zero Lookahead Bias):**
  - `intraday_15m_momentum` (EMA 20/50 15m + RSI + breakout de 8 velas)
  - `trend_pullback` (EMA 50/200 1h + ADX + pullback RSI)
  - `trend_atr_breakout` (Donchian 24h 1h + filtro ATR + TP 2.5R)
  - `donchian_trend_wide` (Breakout Donchian 48h 1h + TP 3.0R)
  - `cta_trailing_trend` (Donchian 4 dias + trailing stop Chandelier 3.5x ATR)
  - `turtle_4h_trend` (Breakout Turtle 55 velas 4h + trailing stop 4h)
- **Ordens Manuais & Checklist Pre-Flight Live:** Abre ordens manuais `LONG` ou `SHORT` dimensionadas pelo risco diretamente no Dashboard e testa a prontidão Live das tuas chaves MEXC nas Definições (em modo só de leitura, sem gravar segredos no servidor Cloud).

### 3. Backtester ao Vivo, Análise, Alertas & Espelho Telegram
- **Backtest Histórico na App & Simulador What-If:** Descarrega velas reais da MEXC (`30D` / `90D`), analisa retorno, win rate, profit factor e drawdown para qualquer estratégia/ativo e aplica-a na Cloud num clique.
- **Análise por Ativo, Calendário 90D & Diário de Trades:** PnL desagregado por símbolo, melhor hora UTC, sequências máximas de ganhos/perdas, mapa de calor diário, exportação CSV e notas editáveis por trade em SQLite.
- **Alertas de Preço & Espelho Telegram Dark Mode:** Cria alertas de preço acima/abaixo com notificação no Windows e no Telegram, consulta o histórico exato de mensagens do bot com botões interativos e recebe relatórios automáticos ao domingo.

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
| **Risco Fixo / Trade** | `1.0%` do capital (`10 USDT` em `1,000 USDT`) | Tamanho calculado pela distância exata até ao Stop Loss |
| **Throttle de Drawdown** | `-15%` desde o pico | Reduz automaticamente o risco por trade para metade (`0.5%`) |
| **Kill-Switch de Emergência** | `-20%` desde o pico | Fecha todas as posições ao mercado, pausa entradas e avisa no Telegram |
| **Limite de Perda Diária** | Configurável (`% / dia UTC`) | Bloqueia novas entradas até às `00:00 UTC` caso o limite seja atingido |
| **Alavancagem & Exposição** | Máx `3x` isolada · Máx `3` posições · `1`/cluster | Evita duplicar risco em pares correlacionados |
| **Sessão TradFi & Spread** | Bloqueio ao fim de semana (`Sex 21:00` → `Dom 23:00 UTC`) · Spread máx `0.15%` | Evita gaps ilíquidos e spreads largos em Ouro e Índices |
| **Custos Realistas** | `0.06%` taxa taker/lado + `0.03%` slippage/lado + funding `8h` | Elimina inflação artificial nos testes históricos |

---

## Referência & Comandos

<details>
  <summary><strong>Comandos do Bot Telegram</strong></summary>
  <br />

| Comando | Ação |
| :--- | :--- |
| `/status` | Equity atual, drawdown (`X% / 20%`), posições abertas, estratégia e dias ativos |
| `/markets` | Preços bid/ask, spread e funding rates de 8h dos ativos seguidos |
| `/pnl` | Lucro líquido, ROI %, Win Rate, Profit Factor, taxas e funding |
| `/positions` | Posições abertas com mark price atual, uPnL, Stop Loss e Take Profit |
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
