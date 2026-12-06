#!/usr/bin/env bash
# Install the SeeleLink device agent on an Ubuntu/Debian host.
#
#   sudo ./install.sh                      # defaults: port 9400, random token
#   sudo ./install.sh --name x3-sdb --token secret
#   sudo ./install.sh --uninstall
#
set -euo pipefail

PREFIX=/opt/seelelink-agent
CONFIG_DIR=/etc/seelelink-agent
CONFIG_FILE=$CONFIG_DIR/config.json
UNIT=/etc/systemd/system/seelelink-agent.service
NAME=""
TOKEN=""
UNINSTALL=0

while [[ $# -gt 0 ]]; do
    case "$1" in
        --name) NAME="$2"; shift 2 ;;
        --token) TOKEN="$2"; shift 2 ;;
        --uninstall) UNINSTALL=1; shift ;;
        -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
        *) echo "unknown option: $1" >&2; exit 1 ;;
    esac
done

if [[ $EUID -ne 0 ]]; then
    echo "please run as root (sudo)" >&2
    exit 1
fi

if [[ $UNINSTALL -eq 1 ]]; then
    systemctl disable --now seelelink-agent.service 2>/dev/null || true
    rm -f "$UNIT"
    systemctl daemon-reload || true
    rm -rf "$PREFIX"
    echo "agent removed (config kept at $CONFIG_FILE)"
    exit 0
fi

command -v python3 >/dev/null || { echo "python3 is required" >&2; exit 1; }

echo "==> installing to $PREFIX"
rm -rf "$PREFIX"
mkdir -p "$PREFIX"
cp -r "$(dirname "$0")/seelelink_agent" "$PREFIX/"
find "$PREFIX" -name '__pycache__' -type d -exec rm -rf {} + 2>/dev/null || true

echo "==> writing $CONFIG_FILE"
mkdir -p "$CONFIG_DIR"
if [[ -f "$CONFIG_FILE" ]]; then
    echo "    keeping existing config"
else
    [[ -z "$TOKEN" ]] && TOKEN=$(python3 -c 'import secrets;print(secrets.token_urlsafe(18))')
    [[ -z "$NAME" ]] && NAME=$(hostname)
    FTP_PASSWORD=$(python3 -c 'import secrets;print(secrets.token_urlsafe(12))')
    cat > "$CONFIG_FILE" <<EOF
{
  "name": "$NAME",
  "bind": "0.0.0.0",
  "port": 9400,
  "discovery": true,
  "discovery_port": 9399,
  "discovery_interval": 3.0,
  "token": "$TOKEN",
  "allow_remote_without_token": false,
  "log_level": "INFO",
  "display_max_width": 1920,
  "display_max_height": 1080,
  "udisk_backing": null,
  "ftp_enabled": true,
  "ftp_root": "/",
  "ftp_port": 2121,
  "ftp_user": "seelelink",
  "ftp_password": "$FTP_PASSWORD"
}
EOF
    chmod 600 "$CONFIG_FILE"
    echo "    token: $TOKEN"
    echo "    ftp password: $FTP_PASSWORD"
fi

echo "==> installing systemd unit"
cp "$(dirname "$0")/systemd/seelelink-agent.service" "$UNIT"
systemctl daemon-reload
systemctl enable seelelink-agent.service
systemctl restart seelelink-agent.service

sleep 1
systemctl --no-pager --lines=5 status seelelink-agent.service || true
echo
echo "done. API: http://<this-host>:9400/api/status?token=$TOKEN"