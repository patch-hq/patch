#!/usr/bin/env bash
# The keychain the Mac signing jobs sign from: the Developer ID certificate in a
# keychain of the runner's own, and its name in $GITHUB_ENV as IDENTITY. Run only in
# release.yml's `mac-sign` and mac-app.yml's `sign`, which install nothing.
#
# Env: P12_B64, P12_PASSWORD.
set -euo pipefail
if [ -z "$P12_B64" ] || [ -z "$P12_PASSWORD" ]; then
  echo "PATCH_MAC_CERT_P12_B64 and PATCH_MAC_CERT_PASSWORD must both be set" >&2
  exit 1
fi
umask 077
KEYCHAIN="$RUNNER_TEMP/signing.keychain-db"
KC_PASSWORD=$(openssl rand -hex 24)
security create-keychain -p "$KC_PASSWORD" "$KEYCHAIN"
security set-keychain-settings -lut 21600 "$KEYCHAIN"
security unlock-keychain -p "$KC_PASSWORD" "$KEYCHAIN"
printf '%s' "$P12_B64" | base64 -d > "$RUNNER_TEMP/cert.p12"
security import "$RUNNER_TEMP/cert.p12" -k "$KEYCHAIN" -P "$P12_PASSWORD" -T /usr/bin/codesign
rm -f "$RUNNER_TEMP/cert.p12"
security set-key-partition-list -S apple-tool:,apple: -k "$KC_PASSWORD" "$KEYCHAIN" >/dev/null
security list-keychains -d user -s "$KEYCHAIN" $(security list-keychains -d user | tr -d '"')
IDENTITY=$(security find-identity -v -p codesigning "$KEYCHAIN" | sed -n 's/.*"\(Developer ID Application: .*\)"/\1/p' | head -1)
if [ -z "$IDENTITY" ]; then
  echo "no Developer ID Application identity in the imported certificate" >&2
  exit 1
fi
echo "IDENTITY=$IDENTITY" >> "$GITHUB_ENV"
