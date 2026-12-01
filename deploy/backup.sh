#!/usr/bin/env bash
# Copy the live database + logs out of the container into ~/mediaccess-backups/<timestamp>.
# Keeps the 14 most recent backups. Schedule daily with:  (crontab -l; echo "0 2 * * * bash $PWD/deploy/backup.sh") | crontab -
set -euo pipefail
cd "$(dirname "$0")/.."
DOCKER="docker"; docker info >/dev/null 2>&1 || DOCKER="sudo docker"
DEST="$HOME/mediaccess-backups/$(date +%Y-%m-%d_%H%M)"
mkdir -p "$DEST"
if $DOCKER compose ps --status running mediaccess | grep -q mediaccess; then
  $DOCKER compose cp mediaccess:/app/data "$DEST/data"
  $DOCKER compose cp mediaccess:/app/logs "$DEST/logs" || true
  echo "Backup saved to $DEST"
else
  echo "MediAccess is not running - nothing to back up yet."; rmdir "$DEST"
fi
ls -1dt "$HOME"/mediaccess-backups/*/ 2>/dev/null | tail -n +15 | xargs -r rm -rf
