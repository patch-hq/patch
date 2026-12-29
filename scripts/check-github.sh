#!/usr/bin/env bash
# Fails unless the repository's settings on GitHub still keep the signing keys to main's own
# workflows, and the stable key to a run someone approved (deploy.md § Secrets).
#
#   bash scripts/check-github.sh     as whoever `gh` is signed in as; it only reads
#
# promote.yml runs it before anything is approved, with --replacing-latest: the release now
# handed out is then only named, as a promotion is what replaces it. A workflow's token may
# not read some of these settings, and the script names each one; a maintainer's may.
set -euo pipefail
repo="repos/${GITHUB_REPOSITORY:-patch-hq/patch}"
failed=0
expect() {
  [ "$2" != "$3" ] || return 0
  echo "::error::$1: \"$2\", not \"$3\"" >&2
  failed=1
}

# The same, for what only a maintainer may read.
ask() {
  local got
  if got=$(gh api "$repo/$2" --jq "$3" 2>&1); then
    expect "$1" "$got" "$4"
  elif grep -q 'HTTP 403' <<<"$got"; then
    echo "::notice::not checked, this sign-in may not read it: $1"
  else
    echo "$got" >&2
    exit 1
  fi
}

environments=$(gh api "$repo/environments?per_page=100" --jq '.environments[] | "\(.deployment_branch_policy.custom_branch_policies) \(.name)"')
while read -r limited name; do
  refs=$(gh api "$repo/environments/$name/deployment-branch-policies" --jq '[.branch_policies[] | "\(.type) \(.name)"] | join(", ")')
  expect "the environment $name is limited to its branches" "$limited" true
  expect "what may use the environment $name" "$refs" "branch main"
done <<<"$environments"
approved=$(gh api "$repo/environments/stable" --jq 'any(.protection_rules[]; .type == "required_reviewers") and (.can_admins_bypass | not)')
expect "a promotion needs its reviewer" "$approved" true
# GitHub Actions is app 15368: a check of that name from anywhere else does not count.
tested=$(gh api "$repo/rules/branches/main" --jq 'any(.[]; .type == "required_status_checks" and any(.parameters.required_status_checks[]; .context == "tests" and .integration_id == 15368)) and (["deletion", "non_fast_forward", "pull_request"] - map(.type) == [])')
expect "main takes only pull requests that its tests passed, and is never rewritten" "$tested" true
ids=$(gh api "$repo/rulesets" --jq '.[].id')
rulesets=$(for id in $ids; do gh api "$repo/rulesets/$id" || exit 1; done | jq -s .)
kept=$(jq 'any(.[]; .target == "tag" and .enforcement == "active" and .conditions.ref_name.exclude == [] and (["refs/tags/dev-*", "refs/tags/v*"] - .conditions.ref_name.include == []) and (["deletion", "update"] - [.rules[].type] == []))' <<<"$rulesets")
expect "a release's tag stays on its commit" "$kept" true
# GitHub leaves the list out for a sign-in that could not change it.
if [ "$(jq 'all(.[]; has("bypass_actors"))' <<<"$rulesets")" = true ]; then
  expect "who may pass over the rules for main and the tags" "$(jq -c 'map(.bypass_actors[])' <<<"$rulesets")" "[]"
else
  echo "::notice::not checked, this sign-in may not read it: who may pass over the rules for main and the tags"
fi

ask "releases can no longer be changed once published" immutable-releases .enabled true
# GitHub's own order is not by when each was published.
sealed=$(gh api "$repo/releases?per_page=100" --jq 'map(select(.draft | not)) | max_by(.published_at).immutable')
expect "the newest release can no longer be changed" "$sealed" true

# What the website and the install command hand out.
latest=$(gh api "$repo/releases/latest" --jq 'select(.immutable | not) | .tag_name')
if [ -n "$latest" ]; then
  echo "::warning::$latest, which every new install downloads, can still be changed by anything that can write to the repository, until a newer build is promoted" >&2
  [ "${1:-}" = --replacing-latest ] || failed=1
fi

for level in actions/secrets actions/organization-secrets dependabot/secrets; do
  ask "secrets held outside an environment ($level)" "$level" '[.secrets[].name] | join(", ")' ""
done
exit "$failed"
