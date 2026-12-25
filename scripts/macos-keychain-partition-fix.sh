#!/usr/bin/env bash
# One-time macOS Keychain partition-list fix for Electron safeStorage.
#
# Background: macOS stamps a keychain item's partition ID from the creating
# app's code signature. Only Apple-issued Team IDs get a stable `teamid:...`
# partition; ad-hoc and self-signed identities fall back to `cdhash:...`, which
# changes on every rebuild. The item's partition list also accepts `req:<code
# requirement>` entries, so adding the app's stable designated requirement
# (identifier + certificate leaf hash) lets every future build signed with the
# same identity access the existing item without a prompt.
#
# This script modifies the partition list of the existing
# "seelelink Safe Storage" keychain item (its key/data are NOT changed). It
# must be run once by the Owner in an interactive Terminal: macOS `security`
# prompts for the login keychain password. The password is entered directly
# into `security`, never read, logged, or stored by this script.
#
# For automated tests against a temporary keychain you may set
# SEELELINK_KEYCHAIN_PASSWORD (passed to `security -k`; never printed).
set -euo pipefail

APP="/Applications/SeeleLink.app"
KEYCHAIN="${SEELELINK_SIGNING_KEYCHAIN:-$HOME/Library/Keychains/login.keychain-db}"
SERVICE="seelelink Safe Storage"
ACCOUNT="seelelink Key"
DRY_RUN=0

usage() {
  cat <<EOF
Usage: scripts/macos-keychain-partition-fix.sh [options]

Add the app's stable designated requirement (req:<DR>) to the partition list
of the Electron safeStorage keychain item so future upgrades signed with the
same identity do not trigger the macOS keychain prompt.

Run this once in an interactive Terminal; macOS will prompt for the login
keychain password. The keychain item's key/data are not modified.

Options:
  --app <path>        Installed SeeleLink.app (default: $APP)
  --keychain <path>   Keychain database (default: $KEYCHAIN)
  --service <name>    Keychain service (default: "$SERVICE")
  --account <name>    Keychain account (default: "$ACCOUNT")
  --dry-run           Print the designated requirement/partition list only
  -h, --help          Show this help

Environment:
  SEELELINK_SIGNING_KEYCHAIN   Override keychain path
  SEELELINK_KEYCHAIN_PASSWORD  Test-only: pass password to `security -k`
                               (omit for interactive Owner prompt)
EOF
}

die() { echo "error: $*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --app) [ $# -ge 2 ] || die "--app requires a value"; APP="$2"; shift 2 ;;
    --keychain) [ $# -ge 2 ] || die "--keychain requires a value"; KEYCHAIN="$2"; shift 2 ;;
    --service) [ $# -ge 2 ] || die "--service requires a value"; SERVICE="$2"; shift 2 ;;
    --account) [ $# -ge 2 ] || die "--account requires a value"; ACCOUNT="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

[ "$(uname -s)" = "Darwin" ] || die "this script only supports macOS"
[ -d "$APP" ] || die "app bundle not found: $APP"
[ -f "$KEYCHAIN" ] || die "keychain not found: $KEYCHAIN"

codesign --verify --deep --strict "$APP" >/dev/null 2>&1 \
  || die "codesign verification failed for $APP"
IDENTIFIER="$(codesign -dv --verbose=4 "$APP" 2>&1 | awk -F= '$1 == "Identifier" && !found { print $2; found = 1 }')"
[ "$IDENTIFIER" = "com.seelelink.app" ] || die "unexpected bundle identifier: ${IDENTIFIER:-unknown}"
DR="$(codesign -d -r- "$APP" 2>&1 | awk '/^#?[[:space:]]*designated =>/ && !found { sub(/^#?[[:space:]]*designated =>[[:space:]]*/, ""); print; found = 1 }')"
[ -n "$DR" ] || die "could not determine designated requirement"
case "$DR" in
  *"certificate leaf = H"*) ;;
  *) die "app is not signed with a stable certificate (designated requirement: $DR); run npm run mac:build:upgrade first" ;;
esac

security find-generic-password -s "$SERVICE" -a "$ACCOUNT" "$KEYCHAIN" >/dev/null 2>&1 \
  || die "keychain item not found (service=\"$SERVICE\" account=\"$ACCOUNT\" keychain=\"$KEYCHAIN\")"

PARTITION_LIST="apple-tool:,apple:,req:$DR"
echo "app=$APP"
echo "keychain=$KEYCHAIN"
echo "service=$SERVICE"
echo "account=$ACCOUNT"
echo "designated_requirement=$DR"
echo "partition_list=$PARTITION_LIST"

if [ "$DRY_RUN" = "1" ]; then
  echo "status=dry-run"
  exit 0
fi

SECURITY_ARGS=(set-generic-password-partition-list -S "$PARTITION_LIST" -s "$SERVICE" -a "$ACCOUNT")
if [ -n "${SEELELINK_KEYCHAIN_PASSWORD:-}" ]; then
  SECURITY_ARGS+=(-k "$SEELELINK_KEYCHAIN_PASSWORD")
elif [ ! -t 0 ]; then
  die "no interactive terminal: run this script in Terminal so macOS can prompt for the login keychain password (the password is not read or stored by this script)"
fi

security "${SECURITY_ARGS[@]}" "$KEYCHAIN" >/dev/null
security find-generic-password -s "$SERVICE" -a "$ACCOUNT" "$KEYCHAIN" >/dev/null 2>&1 \
  || die "keychain item lookup failed after partition-list update"
echo "status=updated"
echo "note=existing keychain item key/data unchanged; future builds matching the stable designated requirement can access it without a prompt"
