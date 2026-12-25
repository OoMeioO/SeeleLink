#!/usr/bin/env bash
# Create (or verify) the stable local macOS code-signing identity used by
# local SeeleLink builds so that the app's designated requirement stays the
# same across rebuilds/upgrades.
#
# Security notes:
#   - The private key and certificate live ONLY in the user's keychain
#     (default: login.keychain-db). Nothing is written to the repository.
#   - The private key ACL is restricted to Apple's /usr/bin/codesign; we do
#     NOT pass -A (allow all applications) and do NOT add a trust root to the
#     system/user trust store. Local builds remain unnotarized; official
#     releases still use Developer ID + notarization in CI.
#   - Run this once per machine/user. Re-running is idempotent.
set -euo pipefail

CN="${SEELELINK_SIGNING_CN:-SeeleLink Local Signing}"
KEYCHAIN="${SEELELINK_SIGNING_KEYCHAIN:-$HOME/Library/Keychains/login.keychain-db}"
DAYS="${SEELELINK_SIGNING_DAYS:-3650}"

usage() {
  cat <<EOF
Usage: scripts/macos-signing-setup.sh [options]

Create or verify the local self-signed code-signing certificate used for
SeeleLink local upgrade builds. The key stays in the keychain; no key or
certificate is written into the repository.

Options:
  --identity <CN>      Certificate common name (default: $CN)
  --keychain <path>    Keychain database (default: $KEYCHAIN)
  --days <n>           Validity in days when creating (default: $DAYS)
  -h, --help           Show this help

Environment:
  SEELELINK_SIGNING_CN, SEELELINK_SIGNING_KEYCHAIN, SEELELINK_SIGNING_DAYS
EOF
}

die() { echo "error: $*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --identity) [ $# -ge 2 ] || die "--identity requires a value"; CN="$2"; shift 2 ;;
    --keychain) [ $# -ge 2 ] || die "--keychain requires a value"; KEYCHAIN="$2"; shift 2 ;;
    --days) [ $# -ge 2 ] || die "--days requires a value"; DAYS="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

[ "$(uname -s)" = "Darwin" ] || die "this script only supports macOS"
command -v openssl >/dev/null 2>&1 || die "openssl not found"
command -v security >/dev/null 2>&1 || die "security not found"
[ -f "$KEYCHAIN" ] || die "keychain not found: $KEYCHAIN (run this as the logged-in user)"

cert_sha1() {
  security find-certificate -a -c "$CN" -Z "$KEYCHAIN" 2>/dev/null \
    | awk '/SHA-1 hash:/ && !found {print $3; found = 1}'
}

cert_sha256() {
  security find-certificate -a -c "$CN" -Z "$KEYCHAIN" 2>/dev/null \
    | awk '/SHA-256 hash:/ && !found {print $3; found = 1}'
}

identity_sha1() {
  security find-identity -p codesigning "$KEYCHAIN" 2>/dev/null \
    | awk -v cn="$CN" '
      /^[[:space:]]*[0-9]+\)[[:space:]]+[0-9A-Fa-f]{40}[[:space:]]+"/ {
        line = $0
        sub(/^[[:space:]]*[0-9]+\)[[:space:]]+/, "", line)
        hash = substr(line, 1, 40)
        rest = substr(line, 41)
        if (index(rest, "\"" cn "\"") > 0 && !found) { print hash; found = 1 }
      }'
}

EXISTING_SHA1="$(cert_sha1)"
if [ -n "$EXISTING_SHA1" ]; then
  EXISTING_SHA256="$(cert_sha256)"
  ID_SHA1="$(identity_sha1)"
  ID_SHA1_LC="$(printf '%s' "$ID_SHA1" | tr '[:upper:]' '[:lower:]')"
  EXISTING_SHA1_LC="$(printf '%s' "$EXISTING_SHA1" | tr '[:upper:]' '[:lower:]')"
  if [ -z "$ID_SHA1" ] || [ "$ID_SHA1_LC" != "$EXISTING_SHA1_LC" ]; then
    die "certificate \"$CN\" exists in $KEYCHAIN but its private key is missing or unreadable; remove the stale certificate or choose another --identity"
  fi
  echo "status=exists"
  echo "identity_name=$CN"
  echo "identity_sha1=$EXISTING_SHA1"
  echo "identity_sha256=$EXISTING_SHA256"
  echo "keychain=$KEYCHAIN"
  exit 0
fi

TMPDIR_SIGN="$(mktemp -d "${TMPDIR:-/tmp}/seelelink-signing.XXXXXX")"
chmod 700 "$TMPDIR_SIGN"
cleanup() { rm -rf "$TMPDIR_SIGN"; }
trap cleanup EXIT INT TERM

P12_PASS="$(openssl rand -hex 24)"
openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout "$TMPDIR_SIGN/key.pem" \
  -out "$TMPDIR_SIGN/cert.pem" \
  -days "$DAYS" \
  -subj "/CN=$CN" \
  -addext "keyUsage=critical,digitalSignature" \
  -addext "extendedKeyUsage=critical,codeSigning" \
  -addext "basicConstraints=critical,CA:FALSE" >/dev/null 2>&1
openssl pkcs12 -export \
  -out "$TMPDIR_SIGN/identity.p12" \
  -inkey "$TMPDIR_SIGN/key.pem" \
  -in "$TMPDIR_SIGN/cert.pem" \
  -name "$CN" \
  -passout "pass:$P12_PASS" >/dev/null 2>&1

# -T restricts private-key access to Apple's codesign; no -A (allow all apps).
security import "$TMPDIR_SIGN/identity.p12" \
  -k "$KEYCHAIN" -P "$P12_PASS" \
  -T /usr/bin/codesign >/dev/null

NEW_SHA1="$(cert_sha1)"
NEW_SHA256="$(cert_sha256)"
ID_SHA1="$(identity_sha1)"
[ -n "$NEW_SHA1" ] || die "certificate import succeeded but certificate was not found in $KEYCHAIN"
[ -n "$ID_SHA1" ] || die "certificate imported but no matching private-key identity is available in $KEYCHAIN"

echo "status=created"
echo "identity_name=$CN"
echo "identity_sha1=$NEW_SHA1"
echo "identity_sha256=$NEW_SHA256"
echo "keychain=$KEYCHAIN"
echo "note=no trust-root was added; private key stays in the keychain (ACL: /usr/bin/codesign)"
