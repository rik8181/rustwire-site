#!/usr/bin/env bash
# Plugin Forge — installs the automatic Rust API updater on the website server.
# Run once:  sudo bash /var/www/rustwire/tools/forge-rustapi/install.sh
set -euo pipefail
SRC="$(cd "$(dirname "$0")" && pwd)"
DEST=/opt/forge-rustapi
ENVF=/etc/site-api/rustwire.env

SVC_USER="$(systemctl show -p User --value site-rustwire 2>/dev/null || true)"
SVC_USER="${SVC_USER:-ubuntu}"
HOME_DIR="$(getent passwd "$SVC_USER" | cut -d: -f6)"
DATA="$(grep -E '^FORGE_DATA_DIR=' "$ENVF" 2>/dev/null | tail -1 | cut -d= -f2- || true)"
DATA="${DATA:-$HOME_DIR/forge-data}"
NODE="$(command -v node || sudo -u "$SVC_USER" bash -lc 'command -v node' || true)"
[ -n "$NODE" ] || { echo "Node.js was not found"; exit 1; }
NPM="$(dirname "$NODE")/npm"

echo "User: $SVC_USER  Data: $DATA  Node: $NODE ($("$NODE" -v))"
mkdir -p "$DEST" "$DATA"
cp "$SRC/package.json" "$DEST/"
chown -R "$SVC_USER": "$DEST" "$DATA"
sudo -u "$SVC_USER" env PATH="$(dirname "$NODE"):$PATH" bash -c "cd '$DEST' && '$NPM' install --omit=dev --no-audit --no-fund --loglevel=error"

cat > /etc/systemd/system/forge-rustapi.service <<UNIT
[Unit]
Description=Plugin Forge - update the current Rust API from Steam
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=$SVC_USER
WorkingDirectory=$DEST
Environment=NODE_PATH=$DEST/node_modules
Environment=FORGE_DATA_DIR=$DATA
Environment=FORGE_WORK_DIR=$DEST/work
ExecStart=$NODE $SRC/update.js
Nice=10
TimeoutStartSec=3600
UNIT

cat > /etc/systemd/system/forge-rustapi.timer <<UNIT
[Unit]
Description=Plugin Forge - check for Rust and Oxide updates every hour

[Timer]
OnBootSec=5min
OnCalendar=*-*-* *:17:00
RandomizedDelaySec=300
Persistent=true

[Install]
WantedBy=timers.target
UNIT

systemctl daemon-reload
systemctl enable --now forge-rustapi.timer
echo "Running the first update now (a few minutes)..."
systemctl start forge-rustapi.service || true
journalctl -u forge-rustapi.service -n 25 --no-pager -o cat
