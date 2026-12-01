#!/usr/bin/env bash
# Pull the latest code from GitHub and rebuild with zero data loss (data lives in a Docker volume).
set -euo pipefail
cd "$(dirname "$0")/.."
DOCKER="docker"; docker info >/dev/null 2>&1 || DOCKER="sudo docker"
bash deploy/backup.sh
git pull --ff-only
$DOCKER compose --profile https up -d --build
$DOCKER image prune -f >/dev/null
echo "Updated. Logs: docker compose logs -f mediaccess"
