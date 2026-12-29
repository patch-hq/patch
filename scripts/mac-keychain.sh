#!/usr/bin/env bash
# The keychain the Apple signing jobs sign from: the certificate in a keychain of the
# runner's own, and its name in $GITHUB_ENV as IDENTITY. Run only in release.yml's
# `mac-sign`, mac-app.yml's `sign` and ios.yml's `testflight`, which install nothing.
#
# Usage: mac-keychain.sh <certificate kind>    Env: P12_B64, P12_PASSWORD.
set -euo pipefail
KIND=$1
if [ -z "$P12_B64" ] || [ -z "$P12_PASSWORD" ]; then
  echo "the $KIND certificate and its password (P12_B64, P12_PASSWORD) must both be set" >&2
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
IDENTITY=$(security find-identity -v -p codesigning "$KEYCHAIN" | sed -n "s/.*\"\($KIND: .*\)\"/\1/p" | head -1)
if [ -z "$IDENTITY" ]; then
  echo "no $KIND identity in the imported certificate" >&2
  exit 1
fi
echo "IDENTITY=$IDENTITY" >> "$GITHUB_ENV"
