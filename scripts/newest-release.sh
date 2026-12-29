#!/usr/bin/env bash
# Prints "<tag> <version>" of the development release that holds the newest build of
# everything, or nothing when none is published.
#
# A version is published once as dev-<version>, and again, whole, for each Mac app that lands
# while it is the newest (dev-<the app's version>-mac, mac-app.yml). So the newest is the
# last published of the highest version. The version comes from the release's title: only
# check-release.sh, given it, says the files are that version.
set -euo pipefail
bash "$(dirname "$0")/gh-retry.sh" release list --repo "$GITHUB_REPOSITORY" --limit 100 \
  --json tagName,name,isDraft,publishedAt --jq '
    [.[] | select((.isDraft | not) and (.tagName | startswith("dev-")))
      | . + { version: (.name | capture("^Patch (?<v>[0-9]+[.][0-9]+[.][0-9]+)$").v) }]
    | sort_by([(.version | split(".") | map(tonumber)), .publishedAt])
    | last // empty | "\(.tagName) \(.version)"'
