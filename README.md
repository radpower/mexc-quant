# MEXC Quant Bot — Research, Walk-Forward & 24/7 Paper Trading

Sistema sistemático de trading algorítmico desenhado para **MEXC Futures** (`BTC_USDT`, `ETH_USDT`, `XAU_USDT`, `NAS100_USDT`), com **custo zero de licenças** (sem TradingView pago), backtesting/walk-forward rigoroso com taxas reais de API da MEXC, **Paper Trading de 3 meses** em SQLite e **controlo 100% via Telegram** (zero código no dia a dia).

---

## Regras de Risco Incorporadas (Perfil `1.000 €` / Max DD `20%`)

- **Risco fixo por operação:** `1.0%` do capital (`~10 USDT` no Stop Loss).
- **Redução automática (Throttle):** se o drawdown atingir `-15%`, o risco por trade cai automaticamente para metade (`0.5%`).
- **Kill-Switch absoluto (`-20%`):** se a equity cair `-20%` face ao pico, o bot fecha imediatamente todas as posições abertas, bloqueia novas entradas e envia alerta crítico no Telegram.
- **Alavancagem Isolada:** teto rígido de **`3x`** (configurável em `.env`), máximo **`3`** posições simultâneas.
- **Filtro TradFi (`XAU_USDT` e `NAS100_USDT`):** bloqueia novas entradas no período ilíquido de fim de semana (`Sexta 21:00 UTC` → `Domingo 23:00 UTC`) e bloqueia entradas se o *spread* bid/ask em tempo real exceder `0.15%`.
- **Custos realistas simulados (Backtest e Paper):** taxa Taker API MEXC `0.06%`/lado (`0.12%` round-trip) + *slippage* `0.03%`/lado (`0.06%` round-trip) + *funding rate* de 8h real da MEXC.

---

## Aplicação Desktop Windows (`.exe` com Auto-Update — Zero Código)

A versão mais recente do instalador está sempre disponível na aba **[Releases](https://github.com/radpower/mexc-quant/releases/latest)** (`MEXC-Quant-Setup-X.Y.Z.exe`).

**Como usar no PC:**
1. Instalar `MEXC-Quant-Setup-X.Y.Z.exe` (cria atalho no Ambiente de Trabalho e Menu Iniciar).
2. Abrir **MEXC Quant** → criar conta ou iniciar sessão para ver o teu dashboard pessoal 24/7.
3. **Atualizações automáticas com 1 clique:** sempre que sair uma nova versão no GitHub, a app mostra automaticamente uma notificação no ecrã — basta clicar em **Atualizar Agora** para descarregar, instalar e reiniciar sozinha.

**Como publicar uma nova versão (para todos os utilizadores receberem o aviso automaticamente):**
1. Atualizar `"version"` em `package.json` (ex.: `"1.2.3"`).
2. Correr:
```powershell
npm.cmd run release "Descrição breve das novidades"
```

---

## Requisitos (Apenas para Desenvolvimento / CLI)

- **Node.js `>= 22.18`** (testado em Node `v26.13.1`) — zero dependências externas necessárias (`node:sqlite`, `fetch`, TypeScript nativo e `node:test` incluídos).

---

## Setup Rápido (Passo a Passo)

### 1. Criar o ficheiro de configuração
Copia `.env.example` para `.env`:
```powershell
Copy-Item .env.example .env
```
Para a fase de **Backtest e 3 meses de Paper Trading**, **não precisas de chaves API da MEXC** (`MEXC_API_KEY` e `MEXC_API_SECRET` ficam vazios).

### 2. Configurar o Bot de Telegram (para controlo zero-code no telemóvel)
1. No Telegram, envia mensagem a `@BotFather` → `/newbot` → escolhe um nome e copia o **Token**.
2. Envia mensagem a `@userinfobot` → copia o teu **Chat ID** numérico.
3. Cola ambos no `.env`:
   ```env
   TELEGRAM_BOT_TOKEN=123456789:ABC...
   TELEGRAM_CHAT_ID=987654321
   ```
   *(O bot só aceita comandos desse `TELEGRAM_CHAT_ID` — ignora qualquer outra pessoa.)*

### 3. Comandos Principais

```powershell
# 1. Descarregar histórico real 1h + funding rates da MEXC
node src/cli/fetchData.ts

# 2. Correr Backtest multi-ativo + Walk-Forward (4 folds cronológicos)
node src/cli/runBacktest.ts

# 3. Testar 1 ciclo de Paper Trading ao vivo (smoke test)
node src/cli/runPaper.ts --once

# 4. Iniciar o Paper Trading 24/7 (Fase de 3 meses)
node src/cli/runPaper.ts

# 5. Correr testes unitários
node --test tests/engine.test.ts

# 6. (Opcional / Antes da Fase 3 Live) Verificar permissões da API Key de Futuros MEXC
node src/cli/checkMexcApi.ts
```

*(Nota: se quiseres correr 2 instâncias isoladas para duas pessoas na mesma máquina/VPS, cria `.env.amigo` e `.env.meu` com `DB_PATH` e tokens de Telegram diferentes e corre `node src/cli/runPaper.ts --env .env.amigo`.)*

---

## Comandos no Telegram (Para Uso Diário Sem Código)

| Comando | Ação |
| :--- | :--- |
| `/status` | Estado do bot, equity atual, drawdown (`X% / 20%`), posições abertas e dias de paper trading |
| `/pnl` | Lucro líquido, retorno %, Win Rate, Profit Factor, taxas API e funding acumulados |
| `/positions` | Lista de posições abertas com preço atual, uPnL, Stop Loss (trailing) e Take Profit |
| `/history` | Últimos 10 trades fechados |
| `/export` | Gera e envia o ficheiro **CSV** completo do histórico de trades (útil para auditoria/impostos) |
| `/pause` | Pausa novas entradas (mantém proteção de SL/TP nas posições já abertas) |
| `/resume` | Retoma o bot (ou reinicia após revisão de Kill-Switch) |
| `/kill` | **Emergência:** fecha todas as posições abertas ao mercado e bloqueia o bot |

---

## Critérios Objetivos Antes de Passar a Live (Após 90 Dias de Paper)

1. Confirmar via `node src/cli/checkMexcApi.ts` que a sub-conta MEXC tem **Futures API Order Placing** ativo (sem erro `604` ou `511`) e **IP Whitelist** configurado.
2. Em 90 dias de Paper Trading: **Drawdown Máximo `< 15%`**, **Profit Factor `> 1.20`** e comportamento consistente com o backtest.
3. Em Live: usar **Sub-conta isolada** na MEXC com os `1.000 €`, API Key com **Trade = ON / Withdraw = OFF / Internal Transfer = OFF**.
