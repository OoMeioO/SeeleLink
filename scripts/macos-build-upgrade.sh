#!/usr/bin/env bash
# Build a signed SeeleLink.app and package it as an in-place upgrade zip.
#
# Output (under release/ by default):
#   SeeleLink-<version>-mac-<arch>-upgrade.zip
#   SeeleLink-<version>-mac-<arch>-upgrade.zip.sha256
#   SeeleLink-<version>-mac-<arch>-upgrade.zip.meta.json
#   update-manifest.json   (in-app OTA manifest: version/notes/signing/asset)
#
# The app is signed with the stable local identity created by
# scripts/macos-signing-setup.sh, so its designated requirement (and thus the
# Keychain ACL for Electron safeStorage) stays identical across upgrades.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

ARCH="${SEELELINK_BUILD_ARCH:-$(uname -m)}"
case "$ARCH" in arm64|x64) ;; *) echo "error: unsupported arch: $ARCH" >&2; exit 1 ;; esac
OUT_DIR="release"
SKIP_BUILD=0
IDENTITY="${SEELELINK_SIGNING_CN:-SeeleLink Local Signing}"
KEYCHAIN="${SEELELINK_SIGNING_KEYCHAIN:-$HOME/Library/Keychains/login.keychain-db}"
VERSION_OVERRIDE="${SEELELINK_BUILD_VERSION:-}"
NOTES="${SEELELINK_RELEASE_NOTES:-}"
ASSET_BASE_URL=""

usage() {
  cat <<EOF
Usage: scripts/macos-build-upgrade.sh [options]

Build, sign with the stable local identity, verify and package an in-place
upgrade zip for macOS.

Options:
  --arch <arm64|x64>    Target architecture (default: $ARCH)
  --out-dir <dir>       Output directory (default: release)
  --skip-build          Skip "npm run build" (use existing dist-electron)
  --identity <CN>       Signing identity common name (default: $IDENTITY)
  --keychain <path>     Signing keychain (default: $KEYCHAIN)
  --version <x.y.z>     Override app version (writes extraMetadata + Info.plist)
  --notes <text>        Release notes written into update-manifest.json
  --asset-base-url <u>  Prefix for the manifest asset URL (default: relative zip name)
  -h, --help            Show this help
EOF
}

die() { echo "error: $*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --arch) [ $# -ge 2 ] || die "--arch requires a value"; ARCH="$2"; shift 2 ;;
    --out-dir) [ $# -ge 2 ] || die "--out-dir requires a value"; OUT_DIR="$2"; shift 2 ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    --identity) [ $# -ge 2 ] || die "--identity requires a value"; IDENTITY="$2"; shift 2 ;;
    --keychain) [ $# -ge 2 ] || die "--keychain requires a value"; KEYCHAIN="$2"; shift 2 ;;
    --version) [ $# -ge 2 ] || die "--version requires a value"; VERSION_OVERRIDE="$2"; shift 2 ;;
    --notes) [ $# -ge 2 ] || die "--notes requires a value"; NOTES="$2"; shift 2 ;;
    --asset-base-url) [ $# -ge 2 ] || die "--asset-base-url requires a value"; ASSET_BASE_URL="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

[ "$(uname -s)" = "Darwin" ] || die "this script only supports macOS"
[ -d node_modules ] || die "node_modules not found; run: npm ci"
# electron-builder 26 collects production deps via `npm list --omit dev`.
# With a symlinked node_modules (common in Orca worktrees), npm 11 marks every
# package as extraneous and returns no dependency tree, so electron-builder
# only packs direct deps and silently drops transitive ones (asn1 for ssh2,
# @serialport/parser-byte-length for serialport -> packaged app fails with
# "Cannot find module ..."). Materialize a real directory before building.
if [ -L node_modules ]; then
  REAL_NM="$(node -e "console.log(require('fs').realpathSync('node_modules'))")"
  echo "node_modules is a symlink -> $REAL_NM; materializing for electron-builder..."
  rm node_modules
  cp -cR "$REAL_NM" node_modules 2>/dev/null || cp -R "$REAL_NM" node_modules
fi
[ -x node_modules/.bin/electron-builder ] || die "electron-builder not found; run: npm ci"
[ -d node_modules/electron/dist ] || die "Electron binary not installed; run: npm run electron:install"

# Fail early with a clear message if the stable identity is missing.
IDENTITY_JSON="$(node scripts/macos-sign-app.cjs --check-identity --identity "$IDENTITY" --keychain "$KEYCHAIN" --json)" \
  || die "stable signing identity is not ready. Run: npm run mac:signing:setup"

if [ "$SKIP_BUILD" != "1" ]; then
  npm run build
fi

mkdir -p "$OUT_DIR"
export CSC_IDENTITY_AUTO_DISCOVERY=false
# Build unsigned (identity=null); scripts/macos-sign-app.cjs performs the
# inside-out signing with our stable identity (electron-builder's own signing
# path requires a trusted identity, which we intentionally do not install).
EXTRA_META_ARGS=()
if [ -n "$VERSION_OVERRIDE" ]; then
  EXTRA_META_ARGS+=(-c.extraMetadata.version="$VERSION_OVERRIDE")
fi
./node_modules/.bin/electron-builder --mac --"$ARCH" --dir \
  -c.mac.identity=null \
  -c.mac.notarize=false \
  -c.directories.output="$OUT_DIR" \
  -c.electronDist="$ROOT/node_modules/electron/dist" \
  "${EXTRA_META_ARGS[@]}"

APP=""
for candidate in "$OUT_DIR/mac-$ARCH/SeeleLink.app" "$OUT_DIR/mac/SeeleLink.app" "$OUT_DIR/mac-x64/SeeleLink.app"; do
  if [ -d "$candidate" ]; then APP="$candidate"; break; fi
done
[ -n "$APP" ] || die "built SeeleLink.app not found under $OUT_DIR (arch=$ARCH)"

# Fail fast if electron-builder dropped any production/transitive module.
node scripts/verify-packaged-deps.cjs "$APP/Contents/Resources/app.asar"
for unpacked in node-pty @serialport; do
  [ -d "$APP/Contents/Resources/app.asar.unpacked/node_modules/$unpacked" ] \
    || die "app.asar.unpacked is missing native module directory: $unpacked"
done

SIGN_JSON="$(node scripts/macos-sign-app.cjs "$APP" --identity "$IDENTITY" --keychain "$KEYCHAIN" --json)"
node -e '
const info = JSON.parse(process.argv[1]);
for (const [k, v] of Object.entries(info)) {
  if (v === null || v === undefined) continue;
  console.log(k + "=" + v);
}
' "$SIGN_JSON"

ASAR_SHA="$(shasum -a 256 "$APP/Contents/Resources/app.asar" | awk '{print $1}')"
VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Contents/Info.plist")"
COMMIT="$(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
GIT_DIRTY="false"
if [ -n "$(git status --porcelain 2>/dev/null || true)" ]; then GIT_DIRTY="true"; fi

ZIP_NAME="SeeleLink-${VERSION}-mac-${ARCH}-upgrade.zip"
ZIP="$OUT_DIR/$ZIP_NAME"
MANIFEST="$OUT_DIR/update-manifest.json"
rm -f "$ZIP" "$ZIP.sha256" "$ZIP.meta.json" "$MANIFEST"
ditto -c -k --sequesterRsrc --keepParent "$APP" "$ZIP"
ZIP_SHA="$(shasum -a 256 "$ZIP" | awk '{print $1}')"
ZIP_SIZE="$(stat -f%z "$ZIP")"
printf '%s  %s\n' "$ZIP_SHA" "$ZIP_NAME" > "$ZIP.sha256"

node -e '
const fs = require("fs");
const sign = JSON.parse(process.argv[1]);
const meta = {
  schema: 1,
  app: "SeeleLink",
  bundleId: sign.identifier,
  version: process.argv[2],
  arch: process.argv[3],
  gitCommit: process.argv[4],
  gitDirty: process.argv[5] === "true",
  builtAt: new Date().toISOString(),
  asarSha256: process.argv[6],
  zip: process.argv[7],
  zipSha256: process.argv[8],
  zipSize: Number(process.argv[10]),
  signing: {
    identityName: sign.identityName,
    identitySha1: sign.identitySha1,
    authority: sign.authority,
    designatedRequirement: sign.designatedRequirement,
    hardenedRuntime: sign.hardenedRuntime,
    localSelfSigned: true,
  },
};
fs.writeFileSync(process.argv[9], JSON.stringify(meta, null, 2) + "\n");
' "$SIGN_JSON" "$VERSION" "$ARCH" "$COMMIT" "$GIT_DIRTY" "$ASAR_SHA" "$ZIP_NAME" "$ZIP_SHA" "$ZIP.meta.json" "$ZIP_SIZE"

if [ -n "$ASSET_BASE_URL" ]; then
  ASSET_URL="${ASSET_BASE_URL%/}/$ZIP_NAME"
else
  ASSET_URL="$ZIP_NAME"
fi

node -e '
const fs = require("fs");
const sign = JSON.parse(process.argv[1]);
const [version, arch, commit, notes, zipName, zipSha, zipSize, asarSha, assetUrl] = process.argv.slice(2);
const manifest = {
  schema: 1,
  app: "SeeleLink",
  version,
  notes: notes || `SeeleLink ${version} (${commit})`,
  publishedAt: new Date().toISOString(),
  signing: {
    bundleId: sign.identifier,
    identityName: sign.identityName,
    authority: sign.authority,
    certificateSha1: String(sign.identitySha1 || "").toLowerCase(),
    designatedRequirement: sign.designatedRequirement,
  },
  // Single-arch convenience fields + per-arch assets map (merge assets for multi-arch).
  url: assetUrl,
  sha256: zipSha,
  size: Number(zipSize),
  asarSha256: asarSha,
  assets: {
    [`darwin-${arch}`]: {
      name: zipName,
      url: assetUrl,
      sha256: zipSha,
      size: Number(zipSize),
      asarSha256: asarSha,
    },
  },
};
fs.writeFileSync(process.argv[11], JSON.stringify(manifest, null, 2) + "\n");
' "$SIGN_JSON" "$VERSION" "$ARCH" "$COMMIT" "$NOTES" "$ZIP_NAME" "$ZIP_SHA" "$ZIP_SIZE" "$ASAR_SHA" "$ASSET_URL" "$MANIFEST"

echo "upgrade_zip=$ZIP"
echo "upgrade_zip_sha256=$ZIP_SHA"
echo "upgrade_zip_sha256_file=$ZIP.sha256"
echo "upgrade_meta=$ZIP.meta.json"
echo "update_manifest=$MANIFEST"
echo "asar_sha256=$ASAR_SHA"
echo "version=$VERSION"
echo "arch=$ARCH"
echo "next=scripts/macos-upgrade.sh $ZIP"
