#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# MEXC Quant Paper Bot — 0 EUR/month 24/7 Installer (Oracle Cloud / Ubuntu)
# Installs Node.js 24 LTS + systemd auto-restart service + secure .env
# ==============================================================================

APP_DIR="/opt/mexc-quant"
SERVICE_NAME="mexc-quant"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "=== MEXC Quant 24/7 Paper Bot Installer ==="

if [[ ! -f "${SCRIPT_DIR}/paper-bot.cjs" ]]; then
  echo "ERRO: paper-bot.cjs não encontrado na pasta ${SCRIPT_DIR}."
  echo "Certifica-te que copiaste paper-bot.cjs e setup-ubuntu.sh para a mesma pasta na VM."
  exit 1
fi

# 1. Install Node.js 24 LTS if missing or older than v22.18
NEED_NODE=1
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -v | sed 's/^v//' | cut -d. -f1)"
  if [[ "${NODE_MAJOR}" -ge 24 ]]; then
    NEED_NODE=0
    echo "[OK] Node.js já instalado: $(node -v)"
  fi
fi

if [[ "${NEED_NODE}" -eq 1 ]]; then
  echo "[1/4] A instalar Node.js 24 LTS..."
  curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
  sudo apt-get install -y nodejs
  echo "[OK] Node.js instalado: $(node -v)"
fi

# 2. Prepare application directory
echo "[2/4] A preparar ${APP_DIR}..."
sudo mkdir -p "${APP_DIR}/data" "${APP_DIR}/reports"
sudo cp "${SCRIPT_DIR}/paper-bot.cjs" "${APP_DIR}/paper-bot.cjs"
sudo chown -R "${USER}:${USER}" "${APP_DIR}"

# 3. Create .env interactively if not present
if [[ ! -f "${APP_DIR}/.env" ]]; then
  echo ""
  echo "[3/4] Configuração do Bot (Zero Código):"
  read -r -p "Nome da instância [friend-paper]: " INST_NAME
  INST_NAME="${INST_NAME:-friend-paper}"

  read -r -p "Capital inicial Paper USDT [1000]: " INIT_CAP
  INIT_CAP="${INIT_CAP:-1000}"

  read -r -p "Telegram Bot Token (do @BotFather): " TG_TOKEN
  read -r -p "Telegram Chat ID (do @userinfobot): " TG_CHAT

  cat > "${APP_DIR}/.env" <<EOF
BOT_INSTANCE_NAME=${INST_NAME}
BOT_MODE=paper
INITIAL_CAPITAL=${INIT_CAP}
SYMBOLS=BTC_USDT,ETH_USDT,XAU_USDT,NAS100_USDT
STRATEGY_NAME=turtle_4h_trend
RISK_PER_TRADE_PCT=1.0
MAX_LEVERAGE=3
MAX_CONCURRENT_POSITIONS=3
DRAWDOWN_THROTTLE_PCT=15.0
MAX_DRAWDOWN_KILL_PCT=20.0
TAKER_FEE_RATE=0.0006
SLIPPAGE_RATE=0.0003
DEFAULT_FUNDING_RATE_8H=0.0001
TRADFI_WEEKEND_FILTER=true
MAX_ALLOWED_SPREAD_PCT=0.15
TELEGRAM_BOT_TOKEN=${TG_TOKEN}
TELEGRAM_CHAT_ID=${TG_CHAT}
HEARTBEAT_SECONDS=30
DB_PATH=${APP_DIR}/data/paper_trading.db
MEXC_API_KEY=
MEXC_API_SECRET=
EOF
  chmod 600 "${APP_DIR}/.env"
  echo "[OK] ${APP_DIR}/.env criado com permissões privadas (600)."
else
  echo "[OK] ${APP_DIR}/.env já existe — mantido intacto."
fi

# 4. Install & enable systemd service (auto-start on boot, auto-restart on crash)
echo "[4/4] A ativar serviço 24/7 (${SERVICE_NAME})..."
NODE_BIN="$(command -v node)"
sudo tee "/etc/systemd/system/${SERVICE_NAME}.service" >/dev/null <<EOF
[Unit]
Description=MEXC Quant 24/7 Paper Trading Bot
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${USER}
WorkingDirectory=${APP_DIR}
ExecStart=${NODE_BIN} ${APP_DIR}/paper-bot.cjs --env ${APP_DIR}/.env --profiles ${APP_DIR}/profiles.json
Restart=always
RestartSec=10
MemoryMax=256M
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable "${SERVICE_NAME}"
sudo systemctl restart "${SERVICE_NAME}"

echo ""
echo "=============================================================="
echo " PRONTO! O bot está a correr 24/7 na cloud (0 EUR/mês)!"
echo "=============================================================="
echo " Comandos úteis:"
echo "   Ver logs ao vivo:  sudo journalctl -u ${SERVICE_NAME} -f"
echo "   Estado do serviço: sudo systemctl status ${SERVICE_NAME}"
echo "   Reiniciar bot:     sudo systemctl restart ${SERVICE_NAME}"
echo "   Parar bot:         sudo systemctl stop ${SERVICE_NAME}"
echo ""
echo " Envia /status no Telegram (@quantum_mexc_bot) para confirmar!"
