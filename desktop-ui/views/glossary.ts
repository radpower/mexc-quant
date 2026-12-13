import { esc } from "../format.ts";
import { getLang, t } from "../i18n.ts";
import { state } from "../state.ts";

export type GlossaryCat = "basics" | "risk" | "indicators" | "metrics" | "strategies";

interface GlossaryEntry {
  id: string;
  cat: GlossaryCat;
  en: {
    term: string;
    tag: string;
    summary: string;
    meta?: { tf?: string; regime?: string; risk?: string; logic?: string; avoid?: string };
  };
  pt: {
    term: string;
    tag: string;
    summary: string;
    meta?: { tf?: string; regime?: string; risk?: string; logic?: string; avoid?: string };
  };
}

const ENTRIES: GlossaryEntry[] = [
  // Basics & Costs
  {
    id: "leverage",
    cat: "basics",
    en: {
      term: "Leverage (1x – 50x)",
      tag: "Position Multiplier",
      summary:
        "Multiplies your notional exposure relative to posted margin. The bot sizes every trade by Stop-Loss distance first, then caps position notional at Max Leverage × Equity.",
    },
    pt: {
      term: "Alavancagem (1x – 50x)",
      tag: "Multiplicador",
      summary:
        "Multiplica a exposição nocional face à margem alocada. O bot dimensiona sempre pelo Stop Loss primeiro e limita o nocional a Alavancagem Máx × Equity.",
    },
  },
  {
    id: "isolated-margin",
    cat: "basics",
    en: {
      term: "Isolated Margin",
      tag: "Margin Mode",
      summary:
        "Each open trade gets its own ring-fenced margin allocation (Notional / Leverage). A loss on one trade cannot drain margin allocated to other positions.",
    },
    pt: {
      term: "Margem Isolada",
      tag: "Modo de Margem",
      summary:
        "Cada posição recebe uma margem própria isolada (Nocional / Alavancagem). Uma perda num ativo não consome a margem das outras posições.",
    },
  },
  {
    id: "notional",
    cat: "basics",
    en: {
      term: "Notional Value",
      tag: "Exposure",
      summary:
        "Total contract value of the position (Quantity × Entry Price). Exchange fees and funding rates are charged on Notional, not on Margin.",
    },
    pt: {
      term: "Valor Nocional",
      tag: "Exposição",
      summary:
        "Valor total do contrato aberto (Quantidade × Preço de Entrada). As comissões da corretora e o funding incidem sobre o Nocional, não sobre a margem.",
    },
  },
  {
    id: "spread",
    cat: "basics",
    en: {
      term: "Bid/Ask Spread (%)",
      tag: "Liquidity Cost",
      summary:
        "Percentage gap between best Ask and best Bid: (Ask − Bid) / Mid × 100. Entries are blocked if spread exceeds your Max Spread guardrail.",
    },
    pt: {
      term: "Spread Bid/Ask (%)",
      tag: "Custo de Liquidez",
      summary:
        "Diferença percentual entre o melhor preço de venda (Ask) e compra (Bid). Entradas são bloqueadas se o spread ultrapassar o limite configurado.",
    },
  },
  {
    id: "slippage",
    cat: "basics",
    en: {
      term: "Slippage",
      tag: "Execution",
      summary:
        "Difference between signal price and actual market fill price during volatility. Simulated on every entry and stop/market exit.",
    },
    pt: {
      term: "Slippage (Derrapagem)",
      tag: "Execução",
      summary:
        "Diferença entre o preço esperado do sinal e o preço real de execução a mercado. Aplicado nas entradas e saídas em simulação.",
    },
  },
  {
    id: "maker-taker-fee",
    cat: "basics",
    en: {
      term: "Maker vs Taker Fee (Real MEXC 0.00%–0.02%)",
      tag: "Exchange Fees",
      summary:
        "Maker adds limit liquidity (0.00% on MEXC Futures); Taker executes immediately against the book (typically 0.01%–0.02% on MEXC, auto-synced via MEXC Real Auto preset vs 0.06% stress-test).",
    },
    pt: {
      term: "Taxa Maker vs Taker (MEXC Real 0.00%–0.02%)",
      tag: "Comissões",
      summary:
        "Maker coloca liquidez no livro (0.00% na MEXC Futures); Taker executa a mercado (tipicamente 0.01%–0.02% reais na MEXC, sincronizado no preset MEXC Real Auto vs 0.06% stress-test).",
    },
  },
  {
    id: "funding-rate",
    cat: "basics",
    en: {
      term: "Funding Rate (8h)",
      tag: "Perpetuals",
      summary:
        "Periodic payment exchanged every 8h between longs and shorts to anchor perpetual futures to spot. Positive funding pays shorts; negative funding pays longs.",
    },
    pt: {
      term: "Taxa de Funding (8h)",
      tag: "Perpétuos",
      summary:
        "Pagamento periódico de 8 em 8 horas entre longs e shorts para alinhar o futuro perpétuo ao preço spot. Positivo: longs pagam a shorts.",
    },
  },
  {
    id: "long-short",
    cat: "basics",
    en: {
      term: "LONG vs SHORT",
      tag: "Direction",
      summary:
        "LONG profits when price rises; SHORT profits when price falls. Futures allow trading both directions seamlessly with the same USDT collateral.",
    },
    pt: {
      term: "LONG vs SHORT",
      tag: "Direção",
      summary:
        "LONG lucra com a subida do preço; SHORT lucra com a descida. Nos futuros podes operar ambas as direções usando o mesmo colateral em USDT.",
    },
  },
  {
    id: "liquidation",
    cat: "basics",
    en: {
      term: "Liquidation",
      tag: "Margin Wipeout",
      summary:
        "Forced exchange closure when unrealized loss consumes isolated margin. Keeping Stop Loss inside liquidation distance prevents liquidation events.",
    },
    pt: {
      term: "Liquidação & Preço de Liquidação",
      tag: "Perda de Margem",
      summary:
        "Fecho forçado pela corretora quando a perda não realizada consome a margem isolada (calculado via entrada ± 1/alavancagem ajustado pela margem de manutenção 0.5%). Manter o Stop Loss antes do Preço de Liquidação evita este evento.",
    },
  },

  // Risk & Laws
  {
    id: "stop-loss",
    cat: "risk",
    en: {
      term: "Stop Loss (SL)",
      tag: "Hard Guard",
      summary:
        "Pre-calculated exit price that caps maximum loss per trade (typically 1.5–2.5 × ATR) to your configured Risk / Trade %.",
    },
    pt: {
      term: "Stop Loss (SL)",
      tag: "Proteção",
      summary:
        "Preço de saída pré-definido que limita a perda máxima por trade (tipicamente 1.5–2.5 × ATR) ao teu Risco / Trade % configurado.",
    },
  },
  {
    id: "t1-t2-partial",
    cat: "risk",
    en: {
      term: "T1 Partial (50%) + T2 Runner",
      tag: "Scale-Out",
      summary:
        "At Target 1 (50% of the way to TP), the bot books 50% of the position, moves Stop Loss to Breakeven (+ fee buffer), and lets the remaining 50% run to Target 2 or trail.",
    },
    pt: {
      term: "Saída Parcial T1 (50%) + T2 Runner",
      tag: "Gestão Ativa",
      summary:
        "No Alvo 1 (50% do caminho até ao TP), o bot fecha 50% da posição, move o Stop Loss para Breakeven (+ taxas) e deixa os restantes 50% correr até T2.",
    },
  },
  {
    id: "breakeven",
    cat: "risk",
    en: {
      term: "Breakeven SL",
      tag: "Free Roll",
      summary:
        "Moving Stop Loss to entry price plus round-trip fees after T1 is hit, eliminating principal risk on the remaining runner.",
    },
    pt: {
      term: "Stop em Breakeven",
      tag: "Risco Zero",
      summary:
        "Mover o Stop Loss para o preço de entrada mais comissões após atingir T1, eliminando o risco de perda líquida no restante da posição.",
    },
  },
  {
    id: "trailing-stop",
    cat: "risk",
    en: {
      term: "Trailing Stop (Chandelier)",
      tag: "Trend Capture",
      summary:
        "Follows price by a fixed ATR distance only after favorable movement ≥ 0.8× initial SL distance (or T1 hit), preventing premature shakeouts before profit builds.",
    },
    pt: {
      term: "Trailing Stop (Chandelier)",
      tag: "Captura de Tendência",
      summary:
        "Acompanha o preço a uma distância ATR apenas após avanço favorável ≥ 0.8× SL inicial (ou T1 atingido), evitando ser fechado cedo demais.",
    },
  },
  {
    id: "drawdown",
    cat: "risk",
    en: {
      term: "Drawdown (DD %)",
      tag: "Peak-to-Trough",
      summary:
        "Percentage drop from your highest equity peak to the current equity trough: (Peak − Equity) / Peak × 100.",
    },
    pt: {
      term: "Drawdown (DD %)",
      tag: "Queda do Pico",
      summary:
        "Queda percentual desde o maior pico de equity até ao vale atual: (Pico − Equity) / Pico × 100.",
    },
  },
  {
    id: "throttle",
    cat: "risk",
    en: {
      term: "Drawdown Throttle",
      tag: "Auto De-Risk",
      summary:
        "When account drawdown reaches your Throttle threshold, the bot automatically cuts new position sizing by 50% until equity recovers.",
    },
    pt: {
      term: "Throttle de Drawdown",
      tag: "Redução Automática",
      summary:
        "Quando o drawdown atinge o limite de Throttle, o bot reduz automaticamente o risco das novas entradas em 50% até recuperar.",
    },
  },
  {
    id: "kill-switch",
    cat: "risk",
    en: {
      term: "Emergency Kill-Switch",
      tag: "Circuit Breaker",
      summary:
        "Immediately closes all open positions at market and locks new entries if drawdown hits Max Drawdown Kill % (or when triggered manually).",
    },
    pt: {
      term: "Kill-Switch de Emergência",
      tag: "Disjuntor",
      summary:
        "Fecha de imediato todas as posições abertas a mercado e bloqueia novas entradas se o drawdown atingir o limite máximo ou for acionado manualmente.",
    },
  },
  {
    id: "daily-max-loss",
    cat: "risk",
    en: {
      term: "Daily Max Loss Guard (%)",
      tag: "UTC Day Cap",
      summary:
        "Blocks new trade entries for the rest of the UTC day if realized + unrealized daily loss exceeds the configured percentage (0 = off).",
    },
    pt: {
      term: "Limite de Perda Diária (%)",
      tag: "Teto Diário UTC",
      summary:
        "Bloqueia novas entradas até ao fim do dia UTC se a perda diária ultrapassar a percentagem configurada (0 = desligado).",
    },
  },
  {
    id: "risk-cluster",
    cat: "risk",
    en: {
      term: "Risk Cluster Limit",
      tag: "Correlation Cap",
      summary:
        "Groups correlated assets (Crypto: BTC/ETH/SOL, Metals: XAU, Indices: NAS100/SPX500) and caps concurrent positions per cluster to avoid double exposure.",
    },
    pt: {
      term: "Cluster de Risco",
      tag: "Correlação",
      summary:
        "Agrupa ativos correlacionados (Crypto, Metals, Indices) e limita posições simultâneas por grupo para evitar exposição duplicada.",
    },
  },
  {
    id: "loss-cooloff",
    cat: "risk",
    en: {
      term: "3-Loss Cool-Off Guard",
      tag: "Tilt Protection",
      summary:
        "Trading Law that pauses new entries for Cool-Off Minutes after consecutive losing trades (default 3 losses → 45 min pause).",
    },
    pt: {
      term: "Pausa após 3 Perdas (Cool-Off)",
      tag: "Proteção Emocional",
      summary:
        "Lei de Trading que suspende novas entradas durante X minutos após uma sequência de perdas consecutivas (padrão 3 perdas → 45 min).",
    },
  },
  {
    id: "symbol-cooldown",
    cat: "risk",
    en: {
      term: "Symbol Post-SL Cooldown",
      tag: "Anti-Revenge",
      summary:
        "Prevents immediately re-entering the exact same symbol after a Stop-Loss exit for the configured cooldown window (default 15 min).",
    },
    pt: {
      term: "Cooldown por Ativo após SL",
      tag: "Anti-Revenge",
      summary:
        "Impede reentrar imediatamente no mesmo ativo após ser fechado por Stop Loss durante a janela configurada (padrão 15 min).",
    },
  },
  {
    id: "cost-ev-gate",
    cat: "risk",
    en: {
      term: "Cost-to-Target EV Gate",
      tag: "Edge Filter",
      summary:
        "Trading Law that rejects entries where target distance is less than 4× round-trip fees + slippage, ensuring positive expected value after friction.",
    },
    pt: {
      term: "Filtro de Custo vs Alvo (EV Gate)",
      tag: "Filtro de Valor",
      summary:
        "Lei que rejeita entradas cujo alvo seja inferior a 4× o custo total de taxas + slippage, evitando trades com valor esperado negativo.",
    },
  },
  {
    id: "maker-post-only",
    cat: "basics",
    en: {
      term: "Maker Post-Only (0.00% Fee)",
      tag: "Execution Mode",
      summary:
        "Simulates/submits passive limit orders that add liquidity to the order book (0.00% MEXC fee & 0% slippage on normal entries, T1 partials, and T2 TPs; stops & emergencies still pay taker fee).",
    },
    pt: {
      term: "Maker Post-Only (0.00% Taxa)",
      tag: "Modo de Execução",
      summary:
        "Executa ordens limite passivas no livro (0.00% comissão MEXC e 0% slippage em entradas, parciais T1 e TPs; Stop Loss e Kill-Switch continuam a pagar taxa taker).",
    },
  },
  {
    id: "macro-blackout-guard",
    cat: "risk",
    en: {
      term: "Macro Blackout Guard (FOMC/CPI/NFP)",
      tag: "Event Risk",
      summary:
        "Automatically pauses new entries ±30 minutes (configurable) around high-impact US macro releases (FOMC, CPI, PPI, NFP, PCE) to avoid violent news spikes and wide spreads.",
    },
    pt: {
      term: "Proteção Blackout Macro (FOMC/CPI/NFP)",
      tag: "Risco de Evento",
      summary:
        "Suspende novas entradas ±30 minutos (configurável) antes e depois de dados macro de alto impacto dos EUA (FOMC, CPI, PPI, NFP, PCE) para evitar picos e spreads extremos.",
    },
  },
  {
    id: "time-stop",
    cat: "risk",
    en: {
      term: "Time-Stop (Stale Trade Exit)",
      tag: "Capital Velocity",
      summary:
        "Closes an open trade automatically (TIME_STOP) if it exceeds Time-Stop Hours without hitting T1 and remains stuck near flat (|R| < 0.35), freeing margin for cleaner setups.",
    },
    pt: {
      term: "Time-Stop (Saída por Estagnação)",
      tag: "Rotação de Capital",
      summary:
        "Fecha automaticamente uma posição estagnada (TIME_STOP) se ultrapassar as horas configuradas sem atingir T1 e com |R| < 0.35, libertando margem para melhores oportunidades.",
    },
  },
  {
    id: "gemini-ai-copilot",
    cat: "indicators",
    en: {
      term: "Gemini AI Co-Pilot",
      tag: "AI Risk & Chat",
      summary:
        "Connects Google Gemini Free Tier (or OpenAI-compatible endpoints) for portfolio Q&A, MFE/MAE deep autopsy, 1-click suggested actions, and optional Veto/Size Guard pre-trade checks.",
    },
    pt: {
      term: "Gemini AI Co-Pilot",
      tag: "IA de Risco & Chat",
      summary:
        "Integra a API gratuita do Google Gemini (ou endpoints OpenAI) para chat sobre o portfólio, autópsia MFE/MAE, ações sugeridas em 1 clique e filtro opcional de veto pré-entrada.",
    },
  },
  {
    id: "sizing-modes",
    cat: "risk",
    en: {
      term: "Volatility-Scaled & Quarter-Kelly Sizing",
      tag: "Dynamic Sizing",
      summary:
        "Fixed uses Risk % verbatim. Vol-Scaled shrinks size in elevated ATR regimes (≤1.0x). Quarter-Kelly scales risk by recent win-rate/payoff edge capped at 1.0x.",
    },
    pt: {
      term: "Dimensionamento Vol-Scaled & Quarter-Kelly",
      tag: "Tamanho Dinâmico",
      summary:
        "Fixo usa sempre o Risco %. Vol-Scaled reduz em regimes de ATR extremo (≤1.0x). Quarter-Kelly ajusta pelo edge recente limitado a 1.0x.",
    },
  },

  // Indicators & Desk
  {
    id: "atr",
    cat: "indicators",
    en: {
      term: "ATR (Average True Range)",
      tag: "Volatility",
      summary:
        "14-bar average candle range including gaps. Used to place adaptive Stop Losses, Take Profits, and detect volatility expansion.",
    },
    pt: {
      term: "ATR (Average True Range)",
      tag: "Volatilidade",
      summary:
        "Média da amplitude verdadeira das últimas 14 velas. Usado para calcular Stop Loss, Take Profit e detetar picos de volatilidade.",
    },
  },
  {
    id: "ema",
    cat: "indicators",
    en: {
      term: "EMA (Exponential Moving Average)",
      tag: "Trend Filter",
      summary:
        "Weighted moving average giving greater weight to recent closes (e.g. EMA 20/50/200) to classify directional bias.",
    },
    pt: {
      term: "EMA (Média Móvel Exponencial)",
      tag: "Filtro de Tendência",
      summary:
        "Média móvel que dá maior peso aos fechos recentes (ex: EMA 20/50/200) para identificar a direção dominante.",
    },
  },
  {
    id: "rsi",
    cat: "indicators",
    en: {
      term: "RSI (Relative Strength Index)",
      tag: "Momentum",
      summary:
        "0–100 momentum oscillator. Values ≥70 indicate overbought conditions; ≤30 indicate oversold conditions; 45–68 confirms healthy trend momentum.",
    },
    pt: {
      term: "RSI (Índice de Força Relativa)",
      tag: "Momentum",
      summary:
        "Oscilador de 0 a 100. Valores ≥70 indicam sobrecompra; ≤30 sobrevenda; 45–68 confirmam momentum saudável em tendência.",
    },
  },
  {
    id: "adx",
    cat: "indicators",
    en: {
      term: "ADX (Average Directional Index)",
      tag: "Trend Strength",
      summary:
        "Measures trend strength regardless of direction. ADX ≥ 20–22 indicates a trending market; ADX < 20 indicates choppy/ranging price action.",
    },
    pt: {
      term: "ADX (Índice Direcional Médio)",
      tag: "Força da Tendência",
      summary:
        "Mede a força da tendência independentemente da direção. ADX ≥ 20–22 indica tendência forte; ADX < 20 indica mercado lateral.",
    },
  },
  {
    id: "donchian",
    cat: "indicators",
    en: {
      term: "Donchian Channels",
      tag: "Breakout",
      summary:
        "Highest high and lowest low over the last N closed bars. Classic Turtle-style breakout entries trigger when price closes beyond the channel.",
    },
    pt: {
      term: "Canais de Donchian",
      tag: "Rompimento",
      summary:
        "Máximo mais alto e mínimo mais baixo das últimas N velas fechadas. Entradas tipo Turtle disparam quando o fecho rompe o canal.",
    },
  },
  {
    id: "market-regime",
    cat: "indicators",
    en: {
      term: "Market Regime (TRENDING / RANGING / HIGH_VOL)",
      tag: "Context Classifier",
      summary:
        "Real-time regime tag combining ADX(14), EMA(50/200), and ATR% vs 100-bar median so you know whether momentum or mean-reversion fits best.",
    },
    pt: {
      term: "Regime de Mercado (TRENDING / RANGING / HIGH_VOL)",
      tag: "Classificador",
      summary:
        "Etiqueta em tempo real combinando ADX(14), EMA(50/200) e ATR% vs mediana de 100 velas para distinguir tendência, lateralidade e alta volatilidade.",
    },
  },
  {
    id: "quant-desk",
    cat: "indicators",
    en: {
      term: "Quant Desk Committee (Bull / Bear / Risk Judge)",
      tag: "Multi-Analyst",
      summary:
        "Structured debate weighing Bullish vs Bearish technical + funding/spread signals, then passing a Risk Judge EV check to output GO, GO SMALLER, or NO-GO.",
    },
    pt: {
      term: "Comité Quant Desk (Bull / Bear / Juiz de Risco)",
      tag: "Multi-Analista",
      summary:
        "Debate estruturado entre argumentos Bull e Bear + filtro de custos do Juiz de Risco, produzindo o veredito GO, GO SMALLER ou NO-GO.",
    },
  },

  // Metrics
  {
    id: "r-multiple",
    cat: "metrics",
    en: {
      term: "R-Multiple",
      tag: "Normalized PnL",
      summary:
        "Trade return divided by initial 1R Stop-Loss risk. +2.0R means you made twice the amount risked; −1.0R means a full stop-out.",
    },
    pt: {
      term: "Múltiplo R (R-Multiple)",
      tag: "PnL Normalizado",
      summary:
        "Lucro ou perda do trade dividido pelo risco inicial (1R). +2.0R significa que ganhaste o dobro do valor arriscado; −1.0R é um stop completo.",
    },
  },
  {
    id: "win-rate",
    cat: "metrics",
    en: {
      term: "Win Rate (%)",
      tag: "Hit Ratio",
      summary:
        "Percentage of closed trades ending in positive net PnL. Trend-following systems often win 35–48% of trades with large 2R–4R winners.",
    },
    pt: {
      term: "Win Rate (%)",
      tag: "Taxa de Acerto",
      summary:
        "Percentagem de trades fechados com lucro líquido positivo. Estratégias de tendência têm tipicamente 35–48% de acerto com ganhos maiores (2R–4R).",
    },
  },
  {
    id: "profit-factor",
    cat: "metrics",
    en: {
      term: "Profit Factor",
      tag: "Edge Ratio",
      summary:
        "Gross profits divided by gross losses. Above 1.30 indicates solid edge; below 1.00 means the strategy is losing money overall.",
    },
    pt: {
      term: "Profit Factor (Fator de Lucro)",
      tag: "Rácio de Edge",
      summary:
        "Soma dos lucros brutos a dividir pela soma das perdas brutas. Acima de 1.30 indica boa vantagem; abaixo de 1.00 indica prejuízo.",
    },
  },
  {
    id: "expectancy-r",
    cat: "metrics",
    en: {
      term: "Expectancy (R)",
      tag: "Per-Trade EV",
      summary:
        "Average R-Multiple expected per trade: (Win% × AvgWinR) − (Loss% × |AvgLossR|). Positive expectancy compounds over many trades.",
    },
    pt: {
      term: "Expectância (R)",
      tag: "EV por Trade",
      summary:
        "Múltiplo R médio esperado por trade. Uma expectância positiva garante crescimento composto ao longo de dezenas de operações.",
    },
  },
  {
    id: "sharpe",
    cat: "metrics",
    en: {
      term: "Sharpe Ratio",
      tag: "Risk-Adjusted",
      summary:
        "Annualized return divided by total return volatility (upside + downside). Values ≥ 1.0 are good; ≥ 2.0 are strong.",
    },
    pt: {
      term: "Rácio de Sharpe",
      tag: "Retorno / Volatilidade",
      summary:
        "Retorno anualizado dividido pela volatilidade total dos retornos. Valores ≥ 1.0 são bons; ≥ 2.0 são excelentes.",
    },
  },
  {
    id: "sortino",
    cat: "metrics",
    en: {
      term: "Sortino Ratio",
      tag: "Downside-Adjusted",
      summary:
        "Like Sharpe, but only penalizes downside volatility (negative returns) — ignoring big upside winning surges that trend bots aim for.",
    },
    pt: {
      term: "Rácio de Sortino",
      tag: "Volatilidade Negativa",
      summary:
        "Semelhante ao Sharpe, mas penaliza apenas desvios negativos, sem castigar picos positivos de ganhos típicos em seguidores de tendência.",
    },
  },
  {
    id: "calmar",
    cat: "metrics",
    en: {
      term: "Calmar Ratio",
      tag: "Return / Max DD",
      summary:
        "Annualized CAGR divided by Maximum Drawdown %. Measures how much return you earn per unit of worst-case pain.",
    },
    pt: {
      term: "Rácio de Calmar",
      tag: "Retorno / DD Máx",
      summary:
        "Retorno anualizado (CAGR) dividido pelo Drawdown Máximo %. Mede quanto ganhas por cada ponto percentual de queda máxima.",
    },
  },
  {
    id: "mfe-mae",
    cat: "metrics",
    en: {
      term: "MFE / MAE (Excursion Autopsy)",
      tag: "Execution Quality",
      summary:
        "Max Favorable Excursion (peak unrealized +R) vs Max Adverse Excursion (worst unrealized -R) during a trade. Reveals if winning trades are left on the table or stops are too loose.",
    },
    pt: {
      term: "MFE / MAE (Autópsia de Execução)",
      tag: "Qualidade de Saída",
      summary:
        "Excursão Máxima Favorável (pico positivo em R) vs Adversa (pior recuo em R) durante o trade. Mostra se trades positivos viram perdas antes de fechar ou se os stops estão desajustados.",
    },
  },
  {
    id: "monte-carlo",
    cat: "metrics",
    en: {
      term: "Monte Carlo Simulation (1,000 Runs)",
      tag: "Stress Test",
      summary:
        "Randomly resamples trade sequences 1,000 times to estimate P5 (worst-case), Median, and P95 equity paths, P95 Max Drawdown, and probability of hitting Kill-Switch.",
    },
    pt: {
      term: "Simulação Monte Carlo (1.000 Corridas)",
      tag: "Teste de Stress",
      summary:
        "Reamostra aleatoriamente a ordem dos trades 1.000 vezes para estimar retornos P5 (pior cenário), Mediana e P95, além da probabilidade de acionar o Kill-Switch.",
    },
  },
  {
    id: "walk-forward",
    cat: "metrics",
    en: {
      term: "Walk-Forward Validation (67% IS / 33% OOS)",
      tag: "Anti-Overfit",
      summary:
        "Splits historical bars into 67% In-Sample and 33% unseen Out-of-Sample windows to verify a strategy's Sharpe/return holds up out of sample (PASS / WARN / FAIL).",
    },
    pt: {
      term: "Validação Walk-Forward (67% IS / 33% OOS)",
      tag: "Anti-Overfit",
      summary:
        "Divide o histórico em 67% In-Sample e 33% Out-of-Sample para confirmar que a estratégia mantém performance em dados nunca vistos (PASS / WARN / FAIL).",
    },
  },
  {
    id: "correlation-matrix",
    cat: "metrics",
    en: {
      term: "Correlation Matrix (6×6)",
      tag: "Diversification",
      summary:
        "Computes Pearson correlation of 1h log-returns across all 6 markets. Pairs ≥ 0.70 move together and are guarded by your Max Positions per Cluster limit.",
    },
    pt: {
      term: "Matriz de Correlação (6×6)",
      tag: "Diversificação",
      summary:
        "Calcula a correlação de Pearson dos retornos horários entre os 6 mercados. Pares ≥ 0.70 movem-se em conjunto e são protegidos pelo limite por Cluster.",
    },
  },

  // All 11 Bot Strategies
  {
    id: "strat-trend_atr_breakout",
    cat: "strategies",
    en: {
      term: "trend_atr_breakout",
      tag: "Strategy · 1h",
      summary: "24h Donchian breakout aligned with EMA 50/200 trend and ADX/ATR volatility confirmation.",
      meta: {
        tf: "1h (Min60)",
        regime: "TRENDING",
        risk: "Medium",
        logic: "Enters on 24-bar high/low breakout with EMA 50>200 (or <) & volume/body check. SL 2.0 ATR · TP 2.5R.",
        avoid: "Prolonged sideways chop (RANGING with ADX < 18).",
      },
    },
    pt: {
      term: "trend_atr_breakout",
      tag: "Estratégia · 1h",
      summary: "Rompimento Donchian 24h alinhado com tendência EMA 50/200 e filtro ADX/ATR.",
      meta: {
        tf: "1h (Min60)",
        regime: "TRENDING",
        risk: "Médio",
        logic: "Entra no rompimento de 24 velas com EMA 50/200 alinhada e confirmação de volume/corpo. SL 2.0 ATR · TP 2.5R.",
        avoid: "Mercado lateral prolongado (RANGING com ADX < 18).",
      },
    },
  },
  {
    id: "strat-trend_pullback",
    cat: "strategies",
    en: {
      term: "trend_pullback",
      tag: "Strategy · 1h",
      summary: "Catches shallow dips inside an established EMA 50/200 trend when price reclaims EMA 20.",
      meta: {
        tf: "1h (Min60)",
        regime: "TRENDING",
        risk: "Low–Medium",
        logic: "Waits for RSI pullback inside macro trend, then enters on EMA 20 reclaim. SL 2.0 ATR · TP 2.0R.",
        avoid: "Parabolic blow-offs or choppy range-bound sessions.",
      },
    },
    pt: {
      term: "trend_pullback",
      tag: "Estratégia · 1h",
      summary: "Aproveita correções saudáveis dentro de uma tendência EMA 50/200 ao recuperar a EMA 20.",
      meta: {
        tf: "1h (Min60)",
        regime: "TRENDING",
        risk: "Baixo–Médio",
        logic: "Aguarda recuo no RSI dentro da tendência e entra ao retomar a EMA 20. SL 2.0 ATR · TP 2.0R.",
        avoid: "Movimentos parabólicos extremos ou lateralidade sem direção.",
      },
    },
  },
  {
    id: "strat-donchian_trend_wide",
    cat: "strategies",
    en: {
      term: "donchian_trend_wide",
      tag: "Strategy · 1h",
      summary: "Low-turnover 48h Donchian swing breakout with strict ADX ≥ 22 and wide 2.5 ATR stops.",
      meta: {
        tf: "1h (Min60)",
        regime: "TRENDING",
        risk: "Low–Medium",
        logic: "48-bar channel breakout + EMA 50/200 + ADX≥22 + RSI momentum. SL 2.5 ATR · TP 3.0R.",
        avoid: "Fast scalping expectations — trades infrequently for large swings.",
      },
    },
    pt: {
      term: "donchian_trend_wide",
      tag: "Estratégia · 1h",
      summary: "Breakout de 48h com baixa rotatividade, ADX ≥ 22 e stops largos de 2.5 ATR.",
      meta: {
        tf: "1h (Min60)",
        regime: "TRENDING",
        risk: "Baixo–Médio",
        logic: "Rompimento de 48 velas + EMA 50/200 + ADX≥22 + momentum RSI. SL 2.5 ATR · TP 3.0R.",
        avoid: "Quando procuras frequência diária alta — foca-se em swings largos.",
      },
    },
  },
  {
    id: "strat-cta_trailing_trend",
    cat: "strategies",
    en: {
      term: "cta_trailing_trend",
      tag: "Strategy · 1h",
      summary: "Macro 96h (4-day) Donchian breakout with EMA 100/400 and uncapped 3.5× ATR Chandelier trailing stop.",
      meta: {
        tf: "1h (Min60)",
        regime: "TRENDING",
        risk: "Medium",
        logic: "96-bar breakout + EMA 100/400 filter; no fixed TP ceiling — rides major trends with 3.5 ATR trail.",
        avoid: "Mean-reverting sideways markets where trends fail quickly.",
      },
    },
    pt: {
      term: "cta_trailing_trend",
      tag: "Estratégia · 1h",
      summary: "Breakout macro de 96h (4 dias) com EMA 100/400 e trailing stop Chandelier 3.5× ATR sem teto.",
      meta: {
        tf: "1h (Min60)",
        regime: "TRENDING",
        risk: "Médio",
        logic: "Rompimento de 96 velas + EMA 100/400; sem TP fixo — surfa grandes tendências com trailing 3.5 ATR.",
        avoid: "Mercados laterais com falsos rompimentos frequentes.",
      },
    },
  },
  {
    id: "strat-turtle_4h_trend",
    cat: "strategies",
    en: {
      term: "turtle_4h_trend",
      tag: "Strategy · 4h",
      summary: "Classic 4h-resampled CTA Turtle breakout (55-bar 4h channel, EMA100 4h, 4h-ATR trailing stop).",
      meta: {
        tf: "4h (Resampled)",
        regime: "TRENDING",
        risk: "Low–Medium",
        logic: "Enters on 55-bar 4h Donchian breakout above/below 4h EMA100; 2.5× SL and 3.0× ATR Chandelier exit.",
        avoid: "Short-term range chop; best for multi-day positional moves.",
      },
    },
    pt: {
      term: "turtle_4h_trend",
      tag: "Estratégia · 4h",
      summary: "Estratégia clássica CTA Turtle em velas de 4h (canal 55 barras, EMA100 4h, trailing stop 4h-ATR).",
      meta: {
        tf: "4h (Reamostrado)",
        regime: "TRENDING",
        risk: "Baixo–Médio",
        logic: "Entra no rompimento Donchian 55 barras (4h) com EMA100; SL 2.5× e trailing 3.0× ATR 4h.",
        avoid: "Consolidação curta; ideal para tendências de vários dias.",
      },
    },
  },
  {
    id: "strat-intraday_15m_momentum",
    cat: "strategies",
    en: {
      term: "intraday_15m_momentum",
      tag: "Strategy · 15m",
      summary: "Active 15m momentum strategy using EMA 20/50, RSI slope, and 8-bar (2h) breakouts.",
      meta: {
        tf: "15m (Min15)",
        regime: "TRENDING",
        risk: "Medium",
        logic: "EMA 20/50 alignment + RSI momentum + 8-bar breakout. SL 1.8 ATR · TP 2.0R.",
        avoid: "Low-liquidity weekends or wide-spread sessions.",
      },
    },
    pt: {
      term: "intraday_15m_momentum",
      tag: "Estratégia · 15m",
      summary: "Estratégia intradiária ativa de 15m com EMA 20/50, RSI momentum e rompimento de 8 velas (2h).",
      meta: {
        tf: "15m (Min15)",
        regime: "TRENDING",
        risk: "Médio",
        logic: "Alinhamento EMA 20/50 + RSI + rompimento de 8 velas. SL 1.8 ATR · TP 2.0R.",
        avoid: "Sessões de baixa liquidez ou spread largo.",
      },
    },
  },
  {
    id: "strat-scalp_5m_momentum",
    cat: "strategies",
    en: {
      term: "scalp_5m_momentum",
      tag: "Strategy · 5m",
      summary: "5m momentum scalp (EMA 9/21 + ADX ≥ 20 anti-chop filter + 5-bar breakout, SL 1.6 ATR, RR 2.0).",
      meta: {
        tf: "5m (Min5)",
        regime: "TRENDING / HIGH VOL",
        risk: "High",
        logic: "Fast EMA 9/21 cross + ADX ≥ 20 filter + RSI + 5-bar breakout. SL 1.6 ATR · TP 2.0R.",
        avoid: "Low-ADX choppy ranges (ADX < 20) or high-spread assets.",
      },
    },
    pt: {
      term: "scalp_5m_momentum",
      tag: "Estratégia · 5m",
      summary: "Scalp 5m com EMA 9/21, filtro anti-chop ADX ≥ 20 e rompimento de 5 velas (SL 1.6 ATR, RR 2.0).",
      meta: {
        tf: "5m (Min5)",
        regime: "TRENDING / ALTA VOL",
        risk: "Alto",
        logic: "EMA 9/21 + filtro ADX ≥ 20 + RSI + rompimento de 5 velas. SL 1.6 ATR · TP 2.0R.",
        avoid: "Mercados laterais (ADX < 20) ou spreads elevados.",
      },
    },
  },
  {
    id: "strat-scalp_1m_active",
    cat: "strategies",
    en: {
      term: "scalp_1m_active",
      tag: "Strategy · 1m",
      summary: "High-frequency 1m scalp (EMA 5/15 + ADX ≥ 20 filter + RSI 10 + 3-bar fast breakout).",
      meta: {
        tf: "1m (Min1)",
        regime: "TRENDING",
        risk: "Very High",
        logic: "Ultra-fast 1m breakout gated by ADX ≥ 20 and Cost EV Gate so fees don't eat tiny targets.",
        avoid: "Conservative fee presets (0.06%+) or choppy low-volume hours.",
      },
    },
    pt: {
      term: "scalp_1m_active",
      tag: "Estratégia · 1m",
      summary: "Scalp rápido de 1m (EMA 5/15 + filtro ADX ≥ 20 + RSI 10 + rompimento de 3 velas).",
      meta: {
        tf: "1m (Min1)",
        regime: "TRENDING",
        risk: "Muito Alto",
        logic: "Rompimento rápido em 1m protegido por ADX ≥ 20 e EV Gate para que taxas não comam o alvo.",
        avoid: "Comissões altas ou horas de baixo volume.",
      },
    },
  },
  {
    id: "strat-crypto_vol_trend",
    cat: "strategies",
    en: {
      term: "crypto_vol_trend",
      tag: "Strategy · 1h",
      summary: "Volatility-filtered 1h trend (EMA 20/100 + ADX ≥ 22 + 24-bar breakout, SL 2.0 ATR, RR 2.0).",
      meta: {
        tf: "1h (Min60)",
        regime: "TRENDING",
        risk: "Medium",
        logic: "Captures clean directional expansion when EMA 20 > EMA 100 and ADX ≥ 22 on 24h breakouts.",
        avoid: "RANGING markets (ADX < 22).",
      },
    },
    pt: {
      term: "crypto_vol_trend",
      tag: "Estratégia · 1h",
      summary: "Tendência 1h com filtro de volatilidade (EMA 20/100 + ADX ≥ 22 + rompimento 24 velas).",
      meta: {
        tf: "1h (Min60)",
        regime: "TRENDING",
        risk: "Médio",
        logic: "Entra em expansões direcionais limpas quando EMA 20 > EMA 100 e ADX ≥ 22. SL 2.0 ATR · TP 2.0R.",
        avoid: "Mercado lateral (ADX < 22).",
      },
    },
  },
  {
    id: "strat-dual_momentum",
    cat: "strategies",
    en: {
      term: "dual_momentum",
      tag: "Strategy · 1h",
      summary: "Combines 24h Rate-of-Change (ROC) with EMA 50 slope and RSI confirmation (SL 2.0 ATR, RR 2.0).",
      meta: {
        tf: "1h (Min60)",
        regime: "TRENDING",
        risk: "Medium",
        logic: "Requires both absolute 24h momentum (ROC) and medium-term trend slope (EMA 50) to agree.",
        avoid: "V-shaped reversals or range-bound chop.",
      },
    },
    pt: {
      term: "dual_momentum",
      tag: "Estratégia · 1h",
      summary: "Combina ROC 24h com inclinação da EMA 50 e confirmação RSI (SL 2.0 ATR, RR 2.0).",
      meta: {
        tf: "1h (Min60)",
        regime: "TRENDING",
        risk: "Médio",
        logic: "Exige alinhamento entre momentum absoluto de 24h (ROC) e inclinação da EMA 50.",
        avoid: "Reversões em V bruscas ou lateralidade.",
      },
    },
  },
  {
    id: "strat-mean_reversion_rsi",
    cat: "strategies",
    en: {
      term: "mean_reversion_rsi",
      tag: "Strategy · 15m",
      summary: "Counter-trend mean reversion on 15m extreme RSI only when ADX < 20 confirms a ranging market.",
      meta: {
        tf: "15m (Min15)",
        regime: "RANGING",
        risk: "Medium",
        logic: "Buys extreme oversold RSI / shorts overbought RSI strictly when ADX < 20. SL 1.5 ATR · TP 1.6R.",
        avoid: "Strong breakouts (TRENDING with ADX ≥ 20) — automatically disabled in strong trends.",
      },
    },
    pt: {
      term: "mean_reversion_rsi",
      tag: "Estratégia · 15m",
      summary: "Reversão à média em 15m com RSI extremo apenas quando ADX < 20 confirma mercado lateral.",
      meta: {
        tf: "15m (Min15)",
        regime: "RANGING",
        risk: "Médio",
        logic: "Compra sobrevenda extrema / vende sobrecompra no RSI apenas com ADX < 20. SL 1.5 ATR · TP 1.6R.",
        avoid: "Tendências fortes (ADX ≥ 20) — desativa automaticamente durante breakouts.",
      },
    },
  },
  {
    id: "strat-auto_regime_router",
    cat: "strategies",
    en: {
      term: "auto_regime_router",
      tag: "Strategy · 1h Meta",
      summary:
        "Adaptive 1h router that switches between trend breakout (ADX ≥ 22), RSI mean reversion (ADX < 19), and flat protection in extreme volatility spikes (ATR > 2.4× SMA50).",
      meta: {
        tf: "1h (Min60)",
        regime: "ALL REGIMES",
        risk: "Medium",
        logic: "Routes TRENDING bars to trend_atr_breakout, RANGING bars to RSI<=28 / >=72 (SL 1.5 ATR, TP 2.4 ATR), and halts new entries during HIGH_VOL.",
        avoid: "Transitional ADX 19–22 chop zones where no clear regime dominates (automatically stays flat).",
      },
    },
    pt: {
      term: "auto_regime_router",
      tag: "Estratégia · 1h Meta",
      summary:
        "Roteador adaptativo de 1h que alterna entre breakout de tendência (ADX ≥ 22), reversão RSI (ADX < 19) e proteção total em choques de volatilidade (ATR > 2.4× SMA50).",
      meta: {
        tf: "1h (Min60)",
        regime: "TODOS OS REGIMES",
        risk: "Médio",
        logic: "Encaminha barras TRENDING para trend_atr_breakout, RANGING para RSI<=28 / >=72 (SL 1.5 ATR, TP 2.4 ATR) e bloqueia novas entradas em HIGH_VOL.",
        avoid: "Zonas de transição ADX 19–22 sem regime definido (fica automaticamente fora).",
      },
    },
  },
];

const CATS: Array<{ id: "all" | GlossaryCat; key: "glos.cat.all" | "glos.cat.basics" | "glos.cat.risk" | "glos.cat.indicators" | "glos.cat.metrics" | "glos.cat.strategies" }> = [
  { id: "all", key: "glos.cat.all" },
  { id: "basics", key: "glos.cat.basics" },
  { id: "risk", key: "glos.cat.risk" },
  { id: "indicators", key: "glos.cat.indicators" },
  { id: "metrics", key: "glos.cat.metrics" },
  { id: "strategies", key: "glos.cat.strategies" },
];

function getFiltered(): GlossaryEntry[] {
  const lang = getLang();
  const q = state.glossaryQuery.trim().toLowerCase();
  return ENTRIES.filter((e) => {
    if (state.glossaryCat !== "all" && e.cat !== state.glossaryCat) return false;
    if (!q) return true;
    const loc = lang === "pt" ? e.pt : e.en;
    const hay = `${loc.term} ${loc.tag} ${loc.summary} ${loc.meta?.logic ?? ""} ${loc.meta?.regime ?? ""} ${loc.meta?.avoid ?? ""} ${e.en.term}`.toLowerCase();
    return hay.includes(q);
  });
}

function buildCardsHtml(list: GlossaryEntry[]): string {
  const lang = getLang();
  if (list.length === 0) {
    return `<div class="card candle-loading text-muted" style="grid-column:1 / -1;">${esc(t("glos.empty"))}</div>`;
  }
  return list
    .map((e) => {
      const loc = lang === "pt" ? e.pt : e.en;
      const m = loc.meta;
      const metaHtml = m
        ? `<div class="glos-meta">
            <div class="glos-chips">
              ${m.tf ? `<span class="badge mono">${esc(t("glos.stratTf"))}: ${esc(m.tf)}</span>` : ""}
              ${m.regime ? `<span class="badge badge-ok">${esc(t("glos.stratRegime"))}: ${esc(m.regime)}</span>` : ""}
              ${m.risk ? `<span class="badge badge-warn">${esc(t("glos.stratRisk"))}: ${esc(m.risk)}</span>` : ""}
            </div>
            ${m.logic ? `<div class="glos-note"><b>${esc(t("glos.stratLogic"))}</b> ${esc(m.logic)}</div>` : ""}
            ${m.avoid ? `<div class="glos-note text-muted"><b>${esc(t("glos.stratAvoid"))}</b> ${esc(m.avoid)}</div>` : ""}
          </div>`
        : "";
      return `
        <article class="card glos-card">
          <div class="glos-card-head">
            <h3 class="glos-term">${esc(loc.term)}</h3>
            <span class="badge mono">${esc(loc.tag)}</span>
          </div>
          <p class="glos-summary">${esc(loc.summary)}</p>
          ${metaHtml}
        </article>`;
    })
    .join("");
}

export function renderGlossaryHtml(): string {
  const filtered = getFiltered();
  const chips = CATS.map(
    (c) =>
      `<button type="button" class="filter-chip ${state.glossaryCat === c.id ? "active" : ""}" data-glossary-cat="${c.id}">${esc(t(c.key))}</button>`
  ).join("");

  return `
    <div id="glossaryRoot">
      <div class="card" style="margin-bottom:14px;">
        <div class="card-header" style="margin-bottom:10px;">
          <div>
            <div class="card-title">${esc(t("glos.title"))}</div>
            <div class="text-muted" style="font-size:12px;margin-top:2px;">${esc(t("glos.subtitle"))}</div>
          </div>
          <span id="glossaryCount" class="badge mono">${esc(t("glos.count", { shown: filtered.length, total: ENTRIES.length }))}</span>
        </div>
        <div class="glos-toolbar">
          <input id="glossarySearchInput" data-glossary-search class="input" type="search" value="${esc(state.glossaryQuery)}" placeholder="${esc(t("glos.searchPh"))}" autocomplete="off" />
          <div class="feed-filters" role="tablist">${chips}</div>
        </div>
      </div>

      <div id="glossaryList" class="glos-grid">
        ${buildCardsHtml(filtered)}
      </div>
    </div>
  `;
}

export function patchGlossaryList(): boolean {
  const listEl = document.getElementById("glossaryList");
  if (!listEl) return false;
  const filtered = getFiltered();
  listEl.innerHTML = buildCardsHtml(filtered);
  const cntEl = document.getElementById("glossaryCount");
  if (cntEl) cntEl.textContent = t("glos.count", { shown: filtered.length, total: ENTRIES.length });
  document.querySelectorAll<HTMLElement>("[data-glossary-cat]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.glossaryCat === state.glossaryCat);
  });
  return true;
}
