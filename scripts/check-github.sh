#!/usr/bin/env bash
# Fails unless the repository's settings on GitHub still keep the signing keys to main's own
# workflows, and the stable key to a run someone approved (deploy.md § Secrets).
#
#   bash scripts/check-github.sh     as whoever `gh` is signed in as; it only reads
#
# promote.yml runs it before anything is approved. A workflow's token may not list the
# repository's secrets, and the script says when it could not; a maintainer's can.
set -euo pipefail
repo="repos/${GITHUB_REPOSITORY:-patch-hq/patch}"
failed=0
expect() {
  [ "$2" != "$3" ] || return 0
  echo "::error::$1: \"$2\", not \"$3\"" >&2
  failed=1
}

for name in release relay ios stable; do
  refs=$(gh api "$repo/environments/$name/deployment-branch-policies" --jq '[.branch_policies[] | "\(.type) \(.name)"] | join(", ")')
  expect "what may use the environment $name" "$refs" "branch main"
done
approved=$(gh api "$repo/environments/stable" --jq 'any(.protection_rules[]; .type == "required_reviewers") and (.can_admins_bypass | not)')
expect "a promotion needs its reviewer" "$approved" true
# GitHub Actions is app 15368: a check of that name from anywhere else does not count.
tested=$(gh api "$repo/rules/branches/main" --jq 'any(.[]; .type == "required_status_checks" and any(.parameters.required_status_checks[]; .context == "tests" and .integration_id == 15368))')
expect "main takes only what its tests passed" "$tested" true
# GitHub's own order is not by when each was published.
sealed=$(gh api "$repo/releases?per_page=100" --jq 'map(select(.draft | not)) | max_by(.published_at).immutable')
expect "the newest release can no longer be changed" "$sealed" true

for level in secrets organization-secrets; do
  if names=$(gh api "$repo/actions/$level" --jq '[.secrets[].name] | join(", ")' 2>&1); then
    expect "secrets any branch's workflow could read ($level)" "$names" ""
  elif grep -q 'HTTP 403' <<<"$names"; then
    echo "::notice::not checked, this sign-in may not list them: $level"
  else
    echo "$names" >&2
    exit 1
  fi
done
exit "$failed"
