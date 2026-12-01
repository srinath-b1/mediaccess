#!/usr/bin/env bash
# =============================================================================
#  MediAccess - one-time server setup (Oracle Cloud Always Free / any Ubuntu VM)
#  Run from inside the cloned repo:   bash deploy/oracle-setup.sh
#  It will: open ports 80/443, install Docker, ask a few questions, write a
#  secure .env, and start the app behind Caddy (automatic free HTTPS).
# =============================================================================
set -euo pipefail

cd "$(dirname "$0")/.."
green() { printf '\033[1;32m%s\033[0m\n' "$*"; }
yellow() { printf '\033[1;33m%s\033[0m\n' "$*"; }
red() { printf '\033[1;31m%s\033[0m\n' "$*"; }
step() { echo; green "==> $*"; }

if [ "$(id -u)" -eq 0 ]; then red "Run this as the normal 'ubuntu' user, not root."; exit 1; fi
[ -f docker-compose.yml ] || { red "Run this from inside the mediaccess folder."; exit 1; }

# -----------------------------------------------------------------------------
step "1/5  Opening web ports 80 and 443 in the server firewall"
# Oracle's Ubuntu images ship iptables rules that reject everything except SSH.
for port in 80 443; do
  if ! sudo iptables -C INPUT -p tcp -m state --state NEW --dport "$port" -j ACCEPT 2>/dev/null; then
    sudo iptables -I INPUT 6 -p tcp -m state --state NEW --dport "$port" -j ACCEPT
  fi
done
if command -v netfilter-persistent >/dev/null 2>&1; then
  sudo netfilter-persistent save >/dev/null
else
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y iptables-persistent >/dev/null && sudo netfilter-persistent save >/dev/null
fi
echo "Ports 80/443 open (remember to also add them in Oracle's Security List)."

# -----------------------------------------------------------------------------
step "2/5  Installing Docker (skipped if already installed)"
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sudo sh
fi
sudo usermod -aG docker "$USER" || true
DOCKER="docker"
docker info >/dev/null 2>&1 || DOCKER="sudo docker"   # group change applies after re-login
$DOCKER --version

# -----------------------------------------------------------------------------
step "3/5  Configuration"
if [ -f .env ]; then
  yellow ".env already exists - keeping it. Delete it and re-run to reconfigure."
else
  read -rp "Your domain (e.g. mediaccess.duckdns.org) - leave EMPTY to use the server IP over plain HTTP: " DOMAIN
  read -rp "Hospital name [MediAccess Hospital]: " HOSPITAL; HOSPITAL=${HOSPITAL:-MediAccess Hospital}
  while true; do
    read -rp "Owner (admin) email: " OWNER_EMAIL
    [[ "$OWNER_EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[a-zA-Z]{2,}$ ]] && break || red "Please enter a valid email."
  done
  while true; do
    read -rsp "Owner password (8+ chars, upper, lower, number, symbol): " OWNER_PASSWORD; echo
    if [[ "$OWNER_PASSWORD" == *"'"* ]]; then red "Please don't use the ' character."; continue; fi
    if [[ ${#OWNER_PASSWORD} -ge 8 && "$OWNER_PASSWORD" =~ [a-z] && "$OWNER_PASSWORD" =~ [A-Z] && "$OWNER_PASSWORD" =~ [0-9] && "$OWNER_PASSWORD" =~ [^a-zA-Z0-9] ]]; then
      read -rsp "Repeat password: " P2; echo
      [ "$P2" = "$OWNER_PASSWORD" ] && break || red "Passwords do not match."
    else red "Password is too weak."; fi
  done
  read -rp "Load demo doctors/patients/slots? [y/N]: " DEMO
  [[ "$DEMO" =~ ^[Yy] ]] && SEED_DEMO=true || SEED_DEMO=false

  if [ -z "$DOMAIN" ]; then
    CADDY_DOMAIN=":80"; COOKIE_SECURE=false
    PUBLIC_IP=$(curl -fsS --max-time 5 https://api.ipify.org || echo "YOUR_SERVER_IP")
    APP_URL="http://$PUBLIC_IP"
    yellow "No domain: the site will use plain HTTP. Add a free DuckDNS domain later for HTTPS."
  else
    CADDY_DOMAIN="$DOMAIN"; COOKIE_SECURE=""; APP_URL="https://$DOMAIN"
  fi

  umask 077
  cat > .env <<EOF
NODE_ENV=production
PORT=4000
APP_URL=$APP_URL
TZ=Asia/Kolkata
HOSPITAL_NAME='${HOSPITAL//\'/}'
TRUST_PROXY=true
CORS_ORIGINS=
COOKIE_SECURE=$COOKIE_SECURE
JWT_SECRET=$(openssl rand -hex 48)
ACCESS_TOKEN_TTL_SEC=900
REFRESH_TOKEN_TTL_SEC=604800
RATE_LIMIT_MAX=300
AUTH_RATE_LIMIT_MAX=10
DB_FILE=data/mediaccess.db
LOG_DIR=logs
OWNER_NAME=Hospital Owner
OWNER_EMAIL=$OWNER_EMAIL
OWNER_PASSWORD='$OWNER_PASSWORD'
SEED_DEMO=$SEED_DEMO
SMTP_HOST=
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=
SMTP_PASS=
SMTP_FROM=
TELEGRAM_BOT_TOKEN=
DOMAIN=$CADDY_DOMAIN
EOF
  chmod 600 .env
  green ".env written (readable only by you). A random JWT secret was generated."
fi

# -----------------------------------------------------------------------------
step "4/5  Building and starting MediAccess + Caddy (first build takes a few minutes)"
$DOCKER compose --profile https up -d --build

# -----------------------------------------------------------------------------
step "5/5  Waiting for the app to become healthy"
for i in $(seq 1 40); do
  if curl -fsS http://127.0.0.1:4000/api/health >/dev/null 2>&1; then
    URL=$(grep '^APP_URL=' .env | cut -d= -f2-)
    echo
    green "MediAccess is running!"
    echo "  Website : $URL"
    echo "  Admin   : $(grep '^OWNER_EMAIL=' .env | cut -d= -f2-)"
    echo
    echo "  Logs    : docker compose logs -f mediaccess"
    echo "  Update  : bash deploy/update.sh"
    echo "  Backup  : bash deploy/backup.sh"
    case "$URL" in https://*) yellow "  HTTPS certificate is issued on the first visit (can take ~30s). DNS must point to this server.";; esac
    exit 0
  fi
  sleep 3
done
red "The app did not report healthy in time. Check: docker compose logs mediaccess"
exit 1
