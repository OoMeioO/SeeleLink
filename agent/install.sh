#!/usr/bin/env bash
# Install the SeeleLink device agent on an Ubuntu/Debian host.
#
#   sudo ./install.sh                      # defaults: 127.0.0.1:9400, random token
#   sudo ./install.sh --name x3-sdb
#   sudo ./install.sh --bind 100.64.0.10 --allow-plaintext   # tailnet bind
#   sudo ./install.sh --token-file /root/agent.token         # token from 0600 file
#   sudo ./install.sh --uninstall
#
# The agent runs as the dedicated unprivileged user "seelelink" (member of
# dialout/video/i2c/plugdev when those groups exist).  The token is written to
# the config file (seelelink:seelelink, mode 0600, directory 0700) and is never
# printed.  Prefer --token-file or SEELELINK_AGENT_TOKEN; --token is rejected
# because command-line secrets leak into shell history and process lists.
set -euo pipefail
umask 077

PREFIX=/opt/seelelink-agent
CONFIG_DIR=/etc/seelelink-agent
CONFIG_FILE=$CONFIG_DIR/config.json
STATE_DIR=/var/lib/seelelink-agent
UNIT=/etc/systemd/system/seelelink-agent.service
SERVICE_USER=seelelink
NAME=""
TOKEN="${SEELELINK_AGENT_TOKEN:-}"
TOKEN_FILE=""
BIND="127.0.0.1"
ALLOW_PLAINTEXT=0
UNINSTALL=0

while [[ $# -gt 0 ]]; do
    case "$1" in
        --name) NAME="$2"; shift 2 ;;
        --token)
            echo "error: --token is not accepted (secrets leak into shell history/process lists); use --token-file or SEELELINK_AGENT_TOKEN" >&2
            exit 1
            ;;
        --token-file) TOKEN_FILE="$2"; shift 2 ;;
        --bind) BIND="$2"; shift 2 ;;
        --allow-plaintext) ALLOW_PLAINTEXT=1; shift ;;
        --uninstall) UNINSTALL=1; shift ;;
        -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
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
    echo "agent removed (config kept at $CONFIG_FILE, user $SERVICE_USER kept)"
    exit 0
fi

command -v python3 >/dev/null || { echo "python3 is required" >&2; exit 1; }

if [[ -n "$TOKEN_FILE" ]]; then
    if [[ ! -f "$TOKEN_FILE" ]]; then
        echo "error: token file not found: $TOKEN_FILE" >&2
        exit 1
    fi
    TOKEN_MODE=$(stat -c '%a' "$TOKEN_FILE")
    if [[ "$TOKEN_MODE" != "600" && "$TOKEN_MODE" != "400" ]]; then
        echo "error: token file $TOKEN_FILE must be mode 0600 (or 0400), got $TOKEN_MODE" >&2
        exit 1
    fi
    TOKEN=$(tr -d '\r\n' < "$TOKEN_FILE")
    if [[ -z "$TOKEN" ]]; then
        echo "error: token file $TOKEN_FILE is empty" >&2
        exit 1
    fi
fi

# Dedicated low-privilege service account and device groups.
if ! getent group "$SERVICE_USER" >/dev/null 2>&1; then
    groupadd --system "$SERVICE_USER"
fi
if ! id -u "$SERVICE_USER" >/dev/null 2>&1; then
    useradd --system --gid "$SERVICE_USER" --no-create-home \
        --home-dir "$STATE_DIR" --shell /usr/sbin/nologin "$SERVICE_USER"
fi
DEVICE_GROUPS=""
for group in dialout video i2c plugdev gpio; do
    if getent group "$group" >/dev/null 2>&1; then
        DEVICE_GROUPS="${DEVICE_GROUPS:+$DEVICE_GROUPS,}$group"
    fi
done
if [[ -n "$DEVICE_GROUPS" ]]; then
    usermod -a -G "$DEVICE_GROUPS" "$SERVICE_USER"
fi

echo "==> installing to $PREFIX"
rm -rf "$PREFIX"
mkdir -p "$PREFIX"
cp -r "$(dirname "$0")/seelelink_agent" "$PREFIX/"
find "$PREFIX" -name '__pycache__' -type d -exec rm -rf {} + 2>/dev/null || true
chown -R root:root "$PREFIX"
chmod -R a+rX "$PREFIX"

echo "==> preparing $CONFIG_FILE"
mkdir -p "$CONFIG_DIR"
chown "$SERVICE_USER":"$SERVICE_USER" "$CONFIG_DIR"
chmod 700 "$CONFIG_DIR"
if [[ -f "$CONFIG_FILE" ]]; then
    echo "    keeping existing config"
else
    [[ -z "$TOKEN" ]] && TOKEN=$(python3 -c 'import secrets;print(secrets.token_urlsafe(18))')
    [[ -z "$NAME" ]] && NAME=$(hostname)
    if [[ "$ALLOW_PLAINTEXT" -eq 1 ]]; then
        PLAINTEXT_JSON=true
    else
        PLAINTEXT_JSON=false
    fi
    # umask 077 + explicit mode 0600: the secret never exists world-readable.
    cat > "$CONFIG_FILE" <<EOF
{
  "name": "$NAME",
  "bind": "$BIND",
  "port": 9400,
  "discovery": false,
  "discovery_port": 9399,
  "discovery_interval": 3.0,
  "token": "$TOKEN",
  "allow_remote_without_token": false,
  "allow_insecure_plaintext": $PLAINTEXT_JSON,
  "tls_enabled": false,
  "tls_cert": null,
  "tls_key": null,
  "allow_root": false,
  "log_level": "INFO",
  "display_max_width": 1920,
  "display_max_height": 1080,
  "udisk_backing": null,
  "ftp_enabled": false,
  "ftp_bind": "127.0.0.1",
  "ftp_root": "/var/lib/seelelink-agent/ftp",
  "ftp_port": 2121,
  "ftp_user": "seelelink",
  "ftp_password": null
}
EOF
    echo "    generated API token (not printed; see $CONFIG_FILE); FTP is disabled by default"
fi
chown "$SERVICE_USER":"$SERVICE_USER" "$CONFIG_FILE"
chmod 600 "$CONFIG_FILE"

mkdir -p "$STATE_DIR" "$STATE_DIR/ftp"
chown "$SERVICE_USER":"$SERVICE_USER" "$STATE_DIR" "$STATE_DIR/ftp"
chmod 700 "$STATE_DIR" "$STATE_DIR/ftp"

case "$BIND" in
    127.*|::1|localhost) ;;
    *)
        if [[ "$ALLOW_PLAINTEXT" -ne 1 ]]; then
            echo "    warning: non-loopback bind $BIND needs TLS or a tailnet bind with --allow-plaintext" >&2
        fi
        ;;
esac

echo "==> installing systemd unit"
cp "$(dirname "$0")/systemd/seelelink-agent.service" "$UNIT"
chmod 644 "$UNIT"
systemctl daemon-reload
systemctl enable seelelink-agent.service
systemctl restart seelelink-agent.service

sleep 1
systemctl --no-pager --lines=5 status seelelink-agent.service || true
echo
echo "done. Token is stored in $CONFIG_FILE (owner $SERVICE_USER, mode 0600)."
echo "View it with: sudo cat $CONFIG_FILE (or keep it in your secret manager)."
echo "Authenticate with: Authorization: Bearer <token> (query tokens are rejected)."
