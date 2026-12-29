#!/usr/bin/env bash
# The system packages ci-setup installs beside Node and the dependencies, which need none of them.
set -euo pipefail

# Kept by a run on main (action.yml): these and Playwright's own, all of them, so no mirror is needed.
if [ "${KEPT_DEBS:-}" = true ]; then
  sudo DEBIAN_FRONTEND=noninteractive dpkg -i /opt/ci-debs/*.deb
  exit
fi

# Runners have been failing to resolve every *.ubuntu.com name (azure.archive,
# archive, security) while other hosts such as packages.microsoft.com resolve,
# so apt -- and with it `playwright install --with-deps` -- failed every shard
# before a test ran. Point apt at a mirror outside ubuntu.com instead: the
# deb822 sources read /etc/apt/apt-mirrors.txt through their mirror+file: URIs,
# and any source naming an ubuntu.com host directly is rewritten too. The
# retry and timeout settings apply to every apt call, including Playwright's.
# kernel.org is last: on 2026-11-24 it passed the probe, then failed the amd64v3 .debs apt fetched.
# Probe: one mirror is sometimes unreachable from a runner (kernel.org timed
# out on every connection on 2026-11-12), so use the first that answers.
codename=$(. /etc/os-release && echo "$VERSION_CODENAME")
mirror=
# A mirror that answers slowly is no use either: under 1 MB/s for five seconds is given up on (a good
# one gives 10 or more). On 2026-12-29 azure gave 65 kB/s, then 215, and cost jobs one to three
# minutes each. When none is that fast the runner itself is slow, and the second round takes less.
for slowest in 1000000 100000; do
  rejected=()
  for m in https://azure.archive.ubuntu.com/ubuntu/ https://archive.ubuntu.com/ubuntu/ https://mirror.us.leaseweb.net/ubuntu/ https://mirrors.xtom.com/ubuntu/ https://mirrors.edge.kernel.org/ubuntu/; do
    # InRelease alone is not enough: a mirror has answered it while failing every
    # .deb download (kernel.org, 2026-11-15), so also fetch a real package file.
    # Download to a file first: piping into awk-with-exit makes zcat die of
    # SIGPIPE, and under pipefail that reads as a failed mirror.
    # Playwright's fonts live in universe, so probe a universe .deb as well
    # (2026-12-01: azure served main and the universe index, then timed out on
    # every universe .deb).
    ok=1
    for comp in main universe; do
      deb=
      if curl -4 -fsS --connect-timeout 10 --speed-limit "$slowest" --speed-time 5 --max-time 60 -o /tmp/apt-Packages.gz "${m}dists/${codename}/${comp}/binary-amd64/Packages.gz"; then
        deb=$(zcat /tmp/apt-Packages.gz | awk '/^Filename: /{print $2; exit}' || true)
      fi
      if [ -z "$deb" ] || ! curl -4 -fsS --connect-timeout 10 --max-time 20 -o /dev/null "${m}${deb}"; then ok=0; break; fi
    done
    if [ "$ok" = 1 ]; then mirror=$m; break 2; fi
    echo "::warning::apt mirror unreachable or too slow: $m"
    rejected+=("$m")
  done
done
[ -n "$mirror" ] || { echo "::error::no apt mirror reachable"; exit 1; }
echo "using apt mirror $mirror"
# The chosen mirror first, then the others: apt's mirror+file method moves on to the
# next line when a download from one times out (azure timed out on a single
# universe .deb, three tries running, on 2026-12-10).
# Each line needs its priority: apt tries lines without one in random order, so the mirror
# just rejected was used again (2026-12-29). Those that failed the probe go last.
others=()
for m in https://azure.archive.ubuntu.com/ubuntu/ https://archive.ubuntu.com/ubuntu/ https://mirror.us.leaseweb.net/ubuntu/ https://mirrors.xtom.com/ubuntu/; do
  [[ " $mirror ${rejected[*]-} " == *" $m "* ]] || others+=("$m")
done
printf '%s\n' "$mirror" ${others[@]+"${others[@]}"} ${rejected[@]+"${rejected[@]}"} \
  | awk '{ printf "%s\tpriority:%d\n", $0, NR }' | sudo tee /etc/apt/apt-mirrors.txt
sudo find /etc/apt -maxdepth 2 -type f \( -name '*.list' -o -name '*.sources' \) \
  -exec sed -E -i "s#https?://([a-z0-9-]+\.)*(archive|security)\.ubuntu\.com/ubuntu/?#$mirror#g" {} +
# IPv4 only: runners have also failed to connect to the mirror over IPv6.
printf 'Acquire::Retries "3";\nAcquire::http::Timeout "20";\nAcquire::https::Timeout "20";\nAcquire::ForceIPv4 "true";\n' \
  | sudo tee /etc/apt/apt.conf.d/99ci-mirror >/dev/null
grep -rhE '^(URIs|deb) ' /etc/apt/sources.list /etc/apt/sources.list.d/ 2>/dev/null || true
# Image 20261207 shipped runners with no Ubuntu source at all (apt listed only
# packages.microsoft.com, so every Playwright font package was "not found").
# Say so, and configure the chosen mirror.
if ! grep -rqsE "^(URIs:|deb )[^#]*(mirror\+file|ubuntu\.com|$(printf '%s' "$mirror" | sed -E 's#https?://##; s#/.*$##'))" /etc/apt/sources.list /etc/apt/sources.list.d/; then
  echo "::warning::runner image has no Ubuntu apt source; writing one for $mirror"
  ls -la /etc/apt/sources.list.d/ || true
  printf 'Types: deb\nURIs: %s\nSuites: %s %s-updates %s-backports %s-security\nComponents: main universe restricted multiverse\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n' \
    "$mirror" "$codename" "$codename" "$codename" "$codename" \
    | sudo tee /etc/apt/sources.list.d/ci-ubuntu.sources >/dev/null
fi
# The runner image's Microsoft package repo is not used here, and when it answers 403
# (2026-12-11) apt-get update fails on it and takes every job's setup down too.
sudo find /etc/apt -maxdepth 2 -type f \( -name '*.list' -o -name '*.sources' \) \
  -exec grep -lE 'packages\.microsoft\.com' {} + | xargs -r sudo rm -f
# Refresh the index from the new mirror; a failure here is the failure.
# And the index must now carry Playwright's fonts: a refresh can exit 0 yet miss an index
# (2026-12-28), so retry it, then fail with the reason.
# (Not a pipe into grep -q: it stops reading at the match, and pipefail can read that as a failure.)
for attempt in 1 2 3; do
  sudo apt-get update -qq || true
  grep -q 'Candidate: [0-9]' <<<"$(apt-cache policy fonts-unifont)" && break
  if [ "$attempt" = 3 ]; then
    echo "::error::apt has no fonts-unifont candidate after refresh"; apt-cache policy | head -20; exit 1
  fi
  echo "::warning::apt refresh: no fonts-unifont candidate, attempt $attempt; retrying"
  sleep $((15 + RANDOM % 16))
done

# The host's browser tests drive a headed Chromium on Xvfb, and its Codex
# tests keep credentials in the native keyring (Secret Service over D-Bus).
for attempt in 1 2 3; do
  sudo apt-get install -y -qq -o Acquire::Retries=3 -o Acquire::http::Timeout=20 \
    xvfb x11-utils gnome-keyring libsecret-tools dbus-x11 && exit 0
  [ "$attempt" = 3 ] && break
  wait=$((30 + RANDOM % 31))
  echo "::warning::apt-get install: attempt $attempt failed; retrying in ${wait}s"
  sleep "$wait"
  # A 404 means the runner package index is stale: refresh it.
  sudo apt-get update -qq || true
done
echo "::error::apt-get install: failed after 3 attempts"
exit 1
