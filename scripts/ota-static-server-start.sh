#!/bin/sh
# Idempotent launcher for the read-only SeeleLink OTA static server.
# Run from cron (@reboot + */5 watchdog) or manually.
DIR="$(cd "$(dirname "$0")" && pwd)"
PORT="${SEELELINK_OTA_PORT:-8088}"

if /usr/bin/python3 -c "import socket,sys; s=socket.socket(); s.settimeout(1); sys.exit(0 if s.connect_ex(('127.0.0.1', ${PORT}))==0 else 1)" 2>/dev/null; then
  exit 0
fi

cd "$DIR" || exit 1
setsid nohup /usr/bin/python3 "$DIR/ota-static-server.py" "$PORT" >> "$DIR/server.log" 2>&1 < /dev/null &
exit 0
