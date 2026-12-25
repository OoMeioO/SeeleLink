#!/usr/bin/env bash
# Upgrade an installed SeeleLink.app in place from an upgrade zip (or .app).
#
# Guarantees:
#   - Verifies the zip checksum (.sha256 sidecar or --sha256) before use.
#   - Verifies the candidate app signature and refuses ad-hoc builds.
#   - Refuses an unexpected signing-identity change (only ad-hoc -> stable
#     certificate migration is allowed by default, with a one-time Keychain
#     authorization notice).
#   - Quits the running app, backs up the old app, swaps the bundle in place
#     on the same volume (rename + rollback on failure).
#   - Never touches ~/.seelelink or the Keychain item; records config hash and
#     keychain item presence before/after.
set -euo pipefail

ZIP=""
TARGET="/Applications/SeeleLink.app"
BACKUP_DIR=""
NO_LAUNCH=0
ALLOW_IDENTITY_CHANGE=0
EXPECTED_SHA=""
SUMMARY_FILE=""
KEYCHAIN_SERVICE="seelelink Safe Storage"

usage() {
  cat <<EOF
Usage: scripts/macos-upgrade.sh <upgrade.zip | SeeleLink.app> [options]

Options:
  --app <path>              Installed app to replace (default: /Applications/SeeleLink.app)
  --backup-dir <dir>        Backup directory (default: ~/Library/Application Support/seelelink-backup)
  --sha256 <hex>            Expected zip SHA-256 (overrides .sha256 sidecar check)
  --keychain-service <name> Keychain service name to check (default: "seelelink Safe Storage")
  --allow-identity-change   Allow a non-ad-hoc signing identity change (default: abort)
  --no-launch               Do not relaunch after upgrade
  --summary-file <path>     Write a JSON summary to this path
  -h, --help                Show this help
EOF
}

die() { echo "error: $*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --app) [ $# -ge 2 ] || die "--app requires a value"; TARGET="$2"; shift 2 ;;
    --backup-dir) [ $# -ge 2 ] || die "--backup-dir requires a value"; BACKUP_DIR="$2"; shift 2 ;;
    --sha256) [ $# -ge 2 ] || die "--sha256 requires a value"; EXPECTED_SHA="$2"; shift 2 ;;
    --keychain-service) [ $# -ge 2 ] || die "--keychain-service requires a value"; KEYCHAIN_SERVICE="$2"; shift 2 ;;
    --allow-identity-change) ALLOW_IDENTITY_CHANGE=1; shift ;;
    --no-launch) NO_LAUNCH=1; shift ;;
    --summary-file) [ $# -ge 2 ] || die "--summary-file requires a value"; SUMMARY_FILE="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    -*) die "unknown argument: $1" ;;
    *) [ -z "$ZIP" ] || die "only one input package is supported"; ZIP="$1"; shift ;;
  esac
done

[ -n "$ZIP" ] || { usage >&2; exit 2; }
[ "$(uname -s)" = "Darwin" ] || die "this script only supports macOS"
[ -e "$ZIP" ] || die "upgrade input not found: $ZIP"

TARGET_PARENT="$(dirname "$TARGET")"
TARGET_NAME="$(basename "$TARGET")"
mkdir -p "$TARGET_PARENT" || die "cannot access target parent directory: $TARGET_PARENT"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/seelelink-upgrade-work.XXXXXX")"
STAGE_ROOT=""
cleanup() {
  rm -rf "$WORK"
  if [ -n "$STAGE_ROOT" ] && [ -d "$STAGE_ROOT" ]; then rm -rf "$STAGE_ROOT"; fi
}
trap cleanup EXIT INT TERM

capture() { "$@" 2>&1 || true; }

if [ -d "$ZIP" ]; then
  [ "${ZIP##*.}" = "app" ] || die "input directory must be a .app bundle: $ZIP"
  STAGE_ROOT="$(mktemp -d "$TARGET_PARENT/.seelelink-upgrade.XXXXXX")" \
    || die "cannot create staging directory next to $TARGET (need write permission in $TARGET_PARENT)"
  ditto "$ZIP" "$STAGE_ROOT/$TARGET_NAME"
  NEW_APP="$STAGE_ROOT/$TARGET_NAME"
  ZIP_SHA=""
else
  [ "${ZIP##*.}" = "zip" ] || die "input must be a .zip upgrade package or a .app bundle"
  ZIP_SHA="$(shasum -a 256 "$ZIP" | awk '{print $1}')"
  if [ -n "$EXPECTED_SHA" ]; then
    WANT_SHA="${EXPECTED_SHA#sha256:}"
    ZIP_SHA_LC="$(printf '%s' "$ZIP_SHA" | tr '[:upper:]' '[:lower:]')"
    WANT_SHA_LC="$(printf '%s' "$WANT_SHA" | tr '[:upper:]' '[:lower:]')"
    [ "$ZIP_SHA_LC" = "$WANT_SHA_LC" ] || die "zip SHA-256 mismatch: expected $WANT_SHA, got $ZIP_SHA"
  elif [ -f "$ZIP.sha256" ]; then
    WANT_SHA="$(awk '{print $1; exit}' "$ZIP.sha256")"
    ZIP_SHA_LC="$(printf '%s' "$ZIP_SHA" | tr '[:upper:]' '[:lower:]')"
    WANT_SHA_LC="$(printf '%s' "$WANT_SHA" | tr '[:upper:]' '[:lower:]')"
    [ "$ZIP_SHA_LC" = "$WANT_SHA_LC" ] || die "zip SHA-256 mismatch vs $ZIP.sha256: expected $WANT_SHA, got $ZIP_SHA"
  else
    die "missing checksum: provide --sha256 <hex> or place $ZIP.sha256 next to the zip"
  fi
  STAGE_ROOT="$(mktemp -d "$TARGET_PARENT/.seelelink-upgrade.XXXXXX")" \
    || die "cannot create staging directory next to $TARGET (need write permission in $TARGET_PARENT)"
  ditto -x -k "$ZIP" "$STAGE_ROOT"
  NEW_APP="$(find "$STAGE_ROOT" -maxdepth 2 -type d -name '*.app' -print -quit)"
  [ -n "$NEW_APP" ] || die "no .app bundle found in $ZIP"
  COUNT="$(find "$STAGE_ROOT" -maxdepth 2 -type d -name '*.app' -print | wc -l | tr -d ' ')"
  [ "$COUNT" = "1" ] || die "expected exactly one .app bundle in $ZIP, found $COUNT"
fi

verify_signature() {
  local app="$1"
  local out
  out="$(capture codesign --verify --deep --strict --verbose=2 "$app")"
  if ! codesign --verify --deep --strict "$app" >/dev/null 2>&1; then
    echo "$out" >&2
    return 1
  fi
  return 0
}

app_field() {
  local app="$1" key="$2"
  capture codesign -dv --verbose=4 "$app" | awk -F= -v k="$key" '$1 == k { sub(/^[^=]*=/, ""); print; exit }'
}

app_dr() {
  capture codesign -d -r- "$1" | awk '/^#?[[:space:]]*designated =>/ { sub(/^#?[[:space:]]*designated =>[[:space:]]*/, ""); print; exit }'
}

app_asar_sha() {
  shasum -a 256 "$1/Contents/Resources/app.asar" 2>/dev/null | awk '{print $1}'
}

app_version() {
  /usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$1/Contents/Info.plist" 2>/dev/null || echo unknown
}

verify_signature "$NEW_APP" || die "candidate app failed codesign verification: $NEW_APP"
NEW_IDENTIFIER="$(app_field "$NEW_APP" Identifier)"
[ "$NEW_IDENTIFIER" = "com.seelelink.app" ] || die "unexpected candidate bundle identifier: ${NEW_IDENTIFIER:-unknown}"
NEW_SIGNATURE="$(app_field "$NEW_APP" Signature)"
NEW_AUTHORITY="$(app_field "$NEW_APP" Authority)"
[ "$NEW_SIGNATURE" != "adhoc" ] || die "candidate app is ad-hoc signed; rebuild with the stable signing identity (npm run mac:build:upgrade)"
NEW_DR="$(app_dr "$NEW_APP")"
[ -n "$NEW_DR" ] || die "could not determine candidate designated requirement"
NEW_ASAR_SHA="$(app_asar_sha "$NEW_APP")"
[ -n "$NEW_ASAR_SHA" ] || die "candidate app has no Contents/Resources/app.asar"
NEW_VERSION="$(app_version "$NEW_APP")"

OLD_EXISTS=0
OLD_VERSION=""
OLD_ASAR_SHA=""
OLD_DR=""
OLD_SIGNATURE=""
if [ -d "$TARGET" ]; then
  OLD_EXISTS=1
  verify_signature "$TARGET" || die "existing app failed codesign verification: $TARGET"
  OLD_VERSION="$(app_version "$TARGET")"
  OLD_ASAR_SHA="$(app_asar_sha "$TARGET")"
  OLD_DR="$(app_dr "$TARGET")"
  OLD_SIGNATURE="$(app_field "$TARGET" Signature)"
  if [ "$OLD_DR" != "$NEW_DR" ]; then
    if [ "$OLD_SIGNATURE" = "adhoc" ] && [ "$ALLOW_IDENTITY_CHANGE" != "1" ]; then
      echo "notice=signing identity is migrating from ad-hoc to a stable certificate ($NEW_AUTHORITY)"
      echo "notice=run \"npm run mac:keychain:fix\" once in Terminal (Owner enters login keychain password) before launching, or macOS will prompt for Keychain access on every build because non-Apple-Team-ID signatures use a per-build cdhash partition. Existing safe:v1 blobs remain decryptable while the Keychain item exists."
    elif [ "$ALLOW_IDENTITY_CHANGE" != "1" ]; then
      die "signing identity changed unexpectedly (old DR: $OLD_DR; new DR: $NEW_DR). Rebuild with the same identity, or pass --allow-identity-change."
    fi
  fi
fi

# Quit any running instance of the target app before replacing it.
if pgrep -f "$TARGET/Contents/" >/dev/null 2>&1; then
  echo "quitting running app at $TARGET"
  if [ "$TARGET" = "/Applications/SeeleLink.app" ]; then
    osascript -e 'tell application "SeeleLink" to quit' >/dev/null 2>&1 || true
  else
    pkill -TERM -f "$TARGET/Contents/MacOS/" >/dev/null 2>&1 || true
  fi
  for _ in $(seq 1 30); do
    pgrep -f "$TARGET/Contents/" >/dev/null 2>&1 || break
    sleep 0.5
  done
  if pgrep -f "$TARGET/Contents/" >/dev/null 2>&1; then
    die "app is still running at $TARGET; quit it and re-run the upgrade"
  fi
fi

# Record user-data/keychain state without reading or printing secret values.
CONFIG_FILE="$HOME/.seelelink/config.yaml"
CONFIG_SHA_BEFORE=""
if [ -f "$CONFIG_FILE" ]; then
  CONFIG_SHA_BEFORE="$(shasum -a 256 "$CONFIG_FILE" | awk '{print $1}')"
fi
KEYCHAIN_PRESENT_BEFORE="false"
if security find-generic-password -s "$KEYCHAIN_SERVICE" >/dev/null 2>&1; then
  KEYCHAIN_PRESENT_BEFORE="true"
fi

BACKUP_PATH=""
if [ "$OLD_EXISTS" = "1" ]; then
  if [ -z "$BACKUP_DIR" ]; then
    BACKUP_DIR="$HOME/Library/Application Support/seelelink-backup"
  fi
  mkdir -p "$BACKUP_DIR"
  BACKUP_PATH="$BACKUP_DIR/SeeleLink-${OLD_VERSION}-${OLD_ASAR_SHA:0:8}-$(date +%Y%m%d-%H%M%S).app"
  ditto "$TARGET" "$BACKUP_PATH"
  BACKUP_SHA="$(app_asar_sha "$BACKUP_PATH")"
  [ "$BACKUP_SHA" = "$OLD_ASAR_SHA" ] || die "backup verification failed: $BACKUP_PATH"
  echo "backup=$BACKUP_PATH"
fi

# Swap in place on the same volume with rollback on failure.
SWAP_OK=0
if [ "$OLD_EXISTS" = "1" ]; then
  mv "$TARGET" "$STAGE_ROOT/old.app"
  if ! mv "$NEW_APP" "$TARGET"; then
    mv "$STAGE_ROOT/old.app" "$TARGET" || true
    die "failed to move new app into $TARGET; old app restored"
  fi
  if ! verify_signature "$TARGET" || [ "$(app_asar_sha "$TARGET")" != "$NEW_ASAR_SHA" ]; then
    rm -rf "$TARGET"
    mv "$STAGE_ROOT/old.app" "$TARGET" || true
    die "installed app verification failed; rolled back to previous app"
  fi
  SWAP_OK=1
else
  mv "$NEW_APP" "$TARGET"
  verify_signature "$TARGET" || die "installed app verification failed"
  SWAP_OK=1
fi

CONFIG_SHA_AFTER=""
if [ -f "$CONFIG_FILE" ]; then
  CONFIG_SHA_AFTER="$(shasum -a 256 "$CONFIG_FILE" | awk '{print $1}')"
fi
CONFIG_PRESERVED="true"
if [ "$CONFIG_SHA_BEFORE" != "$CONFIG_SHA_AFTER" ]; then CONFIG_PRESERVED="false"; fi
KEYCHAIN_PRESENT_AFTER="false"
if security find-generic-password -s "$KEYCHAIN_SERVICE" >/dev/null 2>&1; then
  KEYCHAIN_PRESENT_AFTER="true"
fi

INSTALLED_ASAR_SHA="$(app_asar_sha "$TARGET")"
INSTALLED_DR="$(app_dr "$TARGET")"

LAUNCHED="false"
if [ "$NO_LAUNCH" != "1" ]; then
  env -u ELECTRON_RUN_AS_NODE open "$TARGET"
  LAUNCHED="true"
fi

echo "upgrade_ok=true"
echo "target=$TARGET"
echo "old_version=$OLD_VERSION"
echo "new_version=$NEW_VERSION"
echo "old_asar_sha256=$OLD_ASAR_SHA"
echo "new_asar_sha256=$NEW_ASAR_SHA"
echo "installed_asar_sha256=$INSTALLED_ASAR_SHA"
echo "old_designated_requirement=$OLD_DR"
echo "new_designated_requirement=$NEW_DR"
echo "installed_designated_requirement=$INSTALLED_DR"
echo "new_authority=$NEW_AUTHORITY"
echo "backup=$BACKUP_PATH"
echo "config_preserved=$CONFIG_PRESERVED"
echo "keychain_item_present_before=$KEYCHAIN_PRESENT_BEFORE"
echo "keychain_item_present_after=$KEYCHAIN_PRESENT_AFTER"
echo "launched=$LAUNCHED"

if [ -n "$SUMMARY_FILE" ]; then
  mkdir -p "$(dirname "$SUMMARY_FILE")"
  node -e '
const fs = require("fs");
const s = {
  upgradeOk: true,
  target: process.argv[1],
  oldVersion: process.argv[2] || null,
  newVersion: process.argv[3],
  oldAsarSha256: process.argv[4] || null,
  newAsarSha256: process.argv[5],
  installedAsarSha256: process.argv[6],
  oldDesignatedRequirement: process.argv[7] || null,
  newDesignatedRequirement: process.argv[8],
  installedDesignatedRequirement: process.argv[9],
  authority: process.argv[10],
  backup: process.argv[11] || null,
  configPreserved: process.argv[12] === "true",
  keychainItemPresentBefore: process.argv[13] === "true",
  keychainItemPresentAfter: process.argv[14] === "true",
  launched: process.argv[15] === "true",
  zipSha256: process.argv[16] || null,
  upgradedAt: new Date().toISOString(),
};
fs.writeFileSync(process.argv[17], JSON.stringify(s, null, 2) + "\n");
' "$TARGET" "$OLD_VERSION" "$NEW_VERSION" "$OLD_ASAR_SHA" "$NEW_ASAR_SHA" "$INSTALLED_ASAR_SHA" \
  "$OLD_DR" "$NEW_DR" "$INSTALLED_DR" "$NEW_AUTHORITY" "$BACKUP_PATH" "$CONFIG_PRESERVED" \
  "$KEYCHAIN_PRESENT_BEFORE" "$KEYCHAIN_PRESENT_AFTER" "$LAUNCHED" "$ZIP_SHA" "$SUMMARY_FILE"
  echo "summary_file=$SUMMARY_FILE"
fi
