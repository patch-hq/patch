#!/bin/sh
# Your own Patch server, on a fresh Linux box, in one command, with HTTPS.
#
#   curl -fsSL https://github.com/patch-hq/patch/releases/download/install-1/get-server.sh | sudo sh
#   curl -fsSL https://github.com/patch-hq/patch/releases/download/install-1/get-server.sh | sudo sh -s -- --domain patch.example.com
#
# What it does, and nothing you have to answer:
#   1. Makes a `patch` user and installs the server release into
#      /var/lib/patch-server as a systemd service (spec/11 § Server installation).
#   2. Provisions Node 22 into that home if the box has no Node 22.14+.
#   3. Puts Caddy in front of it for HTTPS — a certificate from Let's Encrypt for
#      --domain, or, with no domain, for <your-ip>.sslip.io, a name that
#      resolves to your IP so there is nothing to register or point.
#   4. Makes the server's account and prints a QR to scan with the Patch app or
#      the desktop app. Run `patch-server pair` for another whenever you like.
#
# Run it again to upgrade; an installed release carries this script too, beside
# its `install`. It needs ports 80 and 443 reachable from outside (the
# certificate is issued over them) and nothing else listening there.
#
# Options
#   --domain NAME        the name the server answers to (DNS must already point here)
#   --email ADDR         where Let's Encrypt may write about the certificate
#   --socket [PATH]      have the server listen on a Unix socket (default
#                        /run/patch/server.sock) that Caddy proxies to, instead
#                        of a port. Needs HTTPS; nothing can find it by port.
#   --no-https           serve plain HTTP on :3970 instead — a LAN or a tunnel
#   --user-mode          no root: install under ~/.patch-server as your own user
#                        service, plain HTTP. For trying it out.
#   --release-url URL    the release tarball (release.json and release.json.sig,
#                        which it is checked against, are beside it)
#   --home DIR           where the server lives (default /var/lib/patch-server)
#   --no-service         lay the release out and stop: no service, no HTTPS, no
#                        pairing. For a box without systemd.
#
# NO FALLBACKS: a release the project's key did not sign, a download that is not
# the file that release names, a port already taken, a certificate that does not
# arrive — each stops here and says why.
set -eu

DEFAULT_RELEASE_URL="https://github.com/patch-hq/patch/releases/latest/download/patch-server.tar.gz"
# The oldest release the default address may install (deploy.md § Channels).
OLDEST_RELEASE="1.1.4816"
RELEASE_URL="${PATCH_RELEASE_URL:-${DEFAULT_RELEASE_URL}}"
DOMAIN=""
EMAIL=""
HTTPS=1
USER_MODE=0
PRINT_CADDYFILE=0
SERVICE=1
HOME_DIR=""
PORT=3970
SOCKET=""

say() { printf '\n==> %s\n' "$*"; }
die() { printf 'install.sh: %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="$2"; shift 2 ;;
    --domain=*) DOMAIN="${1#--domain=}"; shift ;;
    --email) EMAIL="$2"; shift 2 ;;
    --email=*) EMAIL="${1#--email=}"; shift ;;
    --socket) case "${2:-}" in /*) SOCKET="$2"; shift 2 ;; *) SOCKET=/run/patch/server.sock; shift ;; esac ;;
    --socket=*) SOCKET="${1#--socket=}"; shift ;;
    --no-https) HTTPS=0; shift ;;
    --user-mode) USER_MODE=1; HTTPS=0; shift ;;
    --release-url) RELEASE_URL="$2"; shift 2 ;;
    --release-url=*) RELEASE_URL="${1#--release-url=}"; shift ;;
    --home) HOME_DIR="$2"; shift 2 ;;
    --home=*) HOME_DIR="${1#--home=}"; shift ;;
    --no-service) SERVICE=0; HTTPS=0; shift ;;
    --print-caddyfile) PRINT_CADDYFILE=1; shift ;;
    -h|--help) if [ -r "$0" ]; then sed -n '2,38p' "$0"; else echo "see the header of install-server.sh"; fi; exit 0 ;;
    *) die "unknown argument $1 (see --help)" ;;
  esac
done

# --- The name the server answers to ---------------------------------------------

public_ip() {
  if [ -n "${PATCH_INSTALL_PUBLIC_IP:-}" ]; then printf '%s' "${PATCH_INSTALL_PUBLIC_IP}"; return; fi
  curl -4 -fsS --max-time 10 https://api.ipify.org || die "could not find this box's public IP — pass --domain"
}

resolve_domain() {
  [ -z "${DOMAIN}" ] || return 0
  IP=$(public_ip)
  case "${IP}" in
    *[!0-9.]*|"") die "'${IP}' is not an IPv4 address — pass --domain" ;;
  esac
  DOMAIN="$(printf '%s' "${IP}" | tr . -).sslip.io"
  echo "The server's name will be ${DOMAIN}. It depends on sslip.io, a service Patch does not run: whoever runs it decides which computer that name leads to. For a name of your own, use --domain." >&2
}

caddyfile() {
  printf '{\n'
  [ -z "${EMAIL}" ] || printf '\temail %s\n' "${EMAIL}"
  printf '}\n\n%s {\n' "${DOMAIN}"
  printf '\tencode zstd gzip\n'
  # Everything is the server's: /audio/* (it relays the session to the chat's
  # own host) and /device/* (voice devices connect to the server, spec/16).
  if [ -n "${SOCKET}" ]; then
    printf '\treverse_proxy unix/%s\n' "${SOCKET}"
  else
    printf '\treverse_proxy 127.0.0.1:%s\n' "${PORT}"
  fi
  printf '}\n'
}

if [ "${PRINT_CADDYFILE}" = 1 ]; then
  resolve_domain
  caddyfile
  exit 0
fi

# --- This box ---------------------------------------------------------------------

if [ -n "${SOCKET}" ]; then
  case "${SOCKET}" in /run/patch/*|/run/patch-*/*) ;; *) die "--socket must be /run/patch/<name>.sock or /run/patch-<something>/<name>.sock, a folder of Patch's own (got ${SOCKET})" ;; esac
  [ "${HTTPS}" = 1 ] || die "--socket is for a reverse proxy on this box; it needs HTTPS (drop --no-https/--user-mode/--no-service)"
fi

[ "$(uname -s)" = Linux ] || die "this installs onto Linux; this is $(uname -s)"
case "${PATCH_INSTALL_UNAME_M:-$(uname -m)}" in
  x86_64|amd64) NODE_ARCH=x64; CADDY_ARCH=amd64 ;;
  aarch64|arm64) NODE_ARCH=arm64; CADDY_ARCH=arm64 ;;
  *) die "no Node build for $(uname -m) here" ;;
esac
for tool in curl tar sha256sum awk; do
  command -v "${tool}" >/dev/null || die "${tool} is needed and is not installed"
done

if [ "${USER_MODE}" = 1 ]; then
  [ "$(id -u)" != 0 ] || die "--user-mode is for a normal user; as root, leave it off"
  SERVER_USER=$(id -un)
  : "${HOME_DIR:=${HOME}/.patch-server}"
else
  [ "$(id -u)" = 0 ] || die "this needs root. Run:  curl -fsSL <url>/install.sh | sudo sh   (or add --user-mode to try it as yourself)"
  # --no-service lays the release out for a box without systemd: nothing below asks it.
  [ "${SERVICE}" = 0 ] || command -v systemctl >/dev/null || die "systemd is needed (no systemctl here); use --user-mode, --no-service, or install by hand (spec/11)"
  SERVER_USER=patch
  : "${HOME_DIR:=/var/lib/patch-server}"
fi

if [ "${HTTPS}" = 1 ]; then
  resolve_domain
  PUBLIC_URL="https://${DOMAIN}"
else
  # Plain HTTP: the box's own address, which is what a phone on the LAN can use.
  HOST_FOR_URL="${DOMAIN:-$(hostname -I 2>/dev/null | awk '{print $1}')}"
  [ -n "${HOST_FOR_URL}" ] || HOST_FOR_URL=127.0.0.1
  PUBLIC_URL="http://${HOST_FOR_URL}:${PORT}"
fi

# --- A user to run it as ----------------------------------------------------------

if [ "${USER_MODE}" = 0 ]; then
  say "Setting up the '${SERVER_USER}' user"
  if ! id "${SERVER_USER}" >/dev/null 2>&1; then
    useradd --system --home-dir "${HOME_DIR}" --create-home --shell /usr/sbin/nologin "${SERVER_USER}"
  fi
  # Root owns the home, so nothing in it that root runs can be swapped by the
  # server's user, who owns only the folders the server writes (`install`).
  umask 022
  SERVER_GROUP=$(id -gn "${SERVER_USER}")
  mkdir -p "${HOME_DIR}"
  chown "root:${SERVER_GROUP}" "${HOME_DIR}"
  chmod 750 "${HOME_DIR}"
  for d in data downloads logs keys .cache .config .local .pki; do
    if [ ! -e "${HOME_DIR}/$d" ] && [ ! -h "${HOME_DIR}/$d" ]; then
      mkdir "${HOME_DIR}/$d"
      chown "${SERVER_USER}" "${HOME_DIR}/$d"
    fi
  done
fi

# --- What the release key signed ------------------------------------------------------
# The project's release key (release/patch-release.pub). Whoever serves the
# download is not trusted: only what this key signed is installed.
RELEASE_KEY="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFPXqZj6Mp10QzST600xNrZ+BvJtkQkVKrQsgnvy68b2"
# The key a stable release is signed with too (release/patch-stable.pub).
STABLE_KEY="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAII3xSawXZnYniQ4gZ4tvbN3zo/pLh8aWtVK2EGuU0Sg9"

WORK=$(mktemp -d)
trap 'rm -rf "${WORK}"' EXIT

fetch() { curl -fsSL "$1" -o "$2" || die "could not download $1"; }

# Whether key $1 made the signature of release.json in file $2.
signed_by() {
  printf 'patch-release %s\n' "$1" > "${WORK}/allowed_signers"
  ssh-keygen -Y verify -f "${WORK}/allowed_signers" -I patch-release -n patch-release \
    -s "$2" < "${WORK}/release.json" >/dev/null
}

# Fetches release.json and its signature from $1 and stops unless the release
# key signed it. Everything installed is then checked against that file.
verified_release() {
  ssh-keygen -Y 2>&1 </dev/null | grep -q -- '-Y verify' \
    || die "ssh-keygen from OpenSSH 8.1 or later is needed to check the release signature, and this box does not have it (install openssh-client)"
  fetch "$1/release.json" "${WORK}/release.json"
  fetch "$1/release.json.sig" "${WORK}/release.json.sig"
  signed_by "${RELEASE_KEY}" "${WORK}/release.json.sig" \
    || die "release.json from $1 is not signed by the Patch release key; nothing was installed"
}

# Whether the verified release is a stable one: it says so, and the stable key signed it second.
is_stable() {
  grep -qxF '  "channel": "stable",' "${WORK}/release.json" || return 1
  awk '/BEGIN SSH SIGNATURE/ { n++ } n == 2' "${WORK}/release.json.sig" > "${WORK}/second.sig"
  signed_by "${STABLE_KEY}" "${WORK}/second.sig"
}

# Field $3 of entry $2 in block $1 of the verified release.json, which holds
# one entry to a line.
release_field() {
  awk -v block="\"$1\":" -v entry="    \"$2\": {" -v field="\"$3\":\"" '
    /^  "/ { inblock = ($1 == block) }
    inblock && index($0, entry) == 1 {
      at = index($0, field)
      if (at) { rest = substr($0, at + length(field)); print substr(rest, 1, index(rest, "\"") - 1) }
      exit
    }
  ' "${WORK}/release.json"
}

# Downloads $1 to $2 and stops unless it is the file with sha256 $3.
fetch_exactly() {
  [ -n "$3" ] || die "the signed release.json does not name $1; nothing was installed"
  fetch "$1" "$2"
  GOT=$(sha256sum "$2" | awk '{print $1}')
  [ "${GOT}" = "$3" ] || die "$1 is not the file the signed release names (${GOT}, expected $3); nothing was installed"
}

# Downloads the build of someone else's software that the release pins as $1.
fetch_pinned() {
  fetch_exactly "$(release_field thirdParty "$1" url)" "$2" "$(release_field thirdParty "$1" sha256)"
}

say "Checking the release signature"
verified_release "${RELEASE_URL%/*}"

# The key signs every build, so the signature alone does not say this is one to install.
VERSION=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "${WORK}/release.json")
# Stops when the signed release is older than $1, described by $2.
not_older_than() {
  [ "$(printf '%s\n' "$1" "${VERSION}" | sort -V | tail -n 1)" = "${VERSION}" ] \
    || die "release ${VERSION} is older than $2 $1; nothing was installed"
}
if [ "${RELEASE_URL}" = "${DEFAULT_RELEASE_URL}" ]; then
  is_stable \
    || die "the latest release, ${VERSION}, is not signed as stable; nothing was installed"
  not_older_than "${OLDEST_RELEASE}" "the oldest this script installs,"
fi
if [ -e "${HOME_DIR}/current" ]; then
  INSTALLED=$(sed -n 's/.*"version" *: *"\([^"]*\)".*/\1/p' "${HOME_DIR}/current/build-info.json")
  [ -n "${INSTALLED}" ] || die "${HOME_DIR}/current/build-info.json names no version; nothing was installed"
  not_older_than "${INSTALLED}" "the installed"
fi

# --- Node ---------------------------------------------------------------------------
# What the release's own installer asks of a Node.
node_ok() { [ -x "$1" ] && [ "$("$1" -p 'process.allowedNodeEnvironmentFlags.has("--disable-sigusr1")')" = true ]; }

# As root, a Node in the home is only run when root put it there. One the server's
# user could have written is replaced, never run.
home_node_trusted() {
  [ "${USER_MODE}" = 1 ] || { [ -O "${HOME_DIR}/node" ] && [ -O "${HOME_DIR}/node/bin/node" ]; }
}
if home_node_trusted && node_ok "${HOME_DIR}/node/bin/node"; then
  :
elif { [ "${USER_MODE}" = 1 ] || [ ! -e "${HOME_DIR}/node" ]; } && node_ok "$(command -v node || true)"; then
  :
else
  say "Installing Node 22 into ${HOME_DIR}/node"
  fetch_pinned "node-linux-${NODE_ARCH}" "${WORK}/node.tar.gz"
  # Unpacked beside the old one and swapped in, so a failure leaves the old one.
  rm -rf "${HOME_DIR}/node.new" "${HOME_DIR}/node.old"
  mkdir -p "${HOME_DIR}/node.new"
  tar -xzf "${WORK}/node.tar.gz" -C "${HOME_DIR}/node.new" --strip-components=1 --no-same-owner
  [ ! -e "${HOME_DIR}/node" ] || mv "${HOME_DIR}/node" "${HOME_DIR}/node.old"
  mv "${HOME_DIR}/node.new" "${HOME_DIR}/node"
  rm -rf "${HOME_DIR}/node.old"
fi

# --- The release --------------------------------------------------------------------
say "Fetching the Patch server"
fetch_exactly "${RELEASE_URL}" "${WORK}/release.tar.gz" "$(release_field files "${RELEASE_URL##*/}" sha256)"
tar -xzf "${WORK}/release.tar.gz" -C "${WORK}"
REL_DIR=$(ls -d "${WORK}"/patch-server-* 2>/dev/null | head -n 1)
[ -n "${REL_DIR}" ] && [ -x "${REL_DIR}/install" ] || die "the download is not a Patch server release"

NO_SERVICE_FLAG=""
[ "${SERVICE}" = 1 ] || NO_SERVICE_FLAG="--no-service"
say "Installing it (${PUBLIC_URL})"
if [ "${USER_MODE}" = 1 ]; then
  sh "${REL_DIR}/install" --home "${HOME_DIR}" --public-url "${PUBLIC_URL}" --host 0.0.0.0 ${NO_SERVICE_FLAG}
else
  HOST_BIND=127.0.0.1
  # Without HTTPS nothing sits in front of it, so it has to listen for itself.
  [ "${HTTPS}" = 1 ] || HOST_BIND=0.0.0.0
  SOCKET_FLAG=""
  [ -z "${SOCKET}" ] || SOCKET_FLAG="--socket ${SOCKET}"
  sh "${REL_DIR}/install" ${SOCKET_FLAG} --system --user "${SERVER_USER}" --home "${HOME_DIR}" \
    --public-url "${PUBLIC_URL}" --host "${HOST_BIND}" ${NO_SERVICE_FLAG}
  # `patch-server pair` must run as the server's user: the credential it keeps is
  # that user's, and root-owned files in the data directory would stop the server.
  cat > /usr/local/bin/patch-server <<WRAP
#!/bin/sh
exec runuser -u ${SERVER_USER} -- ${HOME_DIR}/current/patch-server "\$@"
WRAP
  chmod 755 /usr/local/bin/patch-server
fi

if [ "${SERVICE}" = 0 ]; then
  printf '\nLaid out in %s. Start it with PATCH_SERVER_HOME=%s PATCH_NODE=<node> %s/current/patch-server\n' "${HOME_DIR}" "${HOME_DIR}" "${HOME_DIR}"
  exit 0
fi

# --- HTTPS -----------------------------------------------------------------------------

if [ "${HTTPS}" = 1 ]; then
  say "Putting HTTPS in front of it (Caddy, certificate for ${DOMAIN})"
  for p in 80 443; do
    if command -v ss >/dev/null && ss -ltn "sport = :${p}" 2>/dev/null | tail -n +2 | grep -q . \
      && ! systemctl is-active --quiet patch-caddy; then
      die "something is already listening on port ${p}; Patch needs 80 and 443 for its certificate. Stop it, or install with --no-https behind your own proxy."
    fi
  done
  if [ ! -x /usr/local/bin/caddy ]; then
    fetch_pinned "caddy-linux-${CADDY_ARCH}" "${WORK}/caddy.tar.gz"
    mkdir "${WORK}/caddy"
    tar -xzf "${WORK}/caddy.tar.gz" -C "${WORK}/caddy" caddy
    install -m 755 "${WORK}/caddy/caddy" /usr/local/bin/caddy.new
    mv /usr/local/bin/caddy.new /usr/local/bin/caddy
  fi
  id caddy >/dev/null 2>&1 || useradd --system --home-dir /var/lib/caddy --create-home --shell /usr/sbin/nologin caddy
  mkdir -p /etc/patch
  # The socket is group-readable by the server's group; Caddy must be in it.
  [ -z "${SOCKET}" ] || usermod -aG "${SERVER_USER}" caddy
  caddyfile > /etc/patch/Caddyfile
  cat > /etc/systemd/system/patch-caddy.service <<UNIT
# Written by the Patch server installer. Re-running it rewrites this file.
[Unit]
Description=Patch HTTPS (Caddy)
After=network-online.target

[Service]
User=caddy
Environment=XDG_DATA_HOME=/var/lib/caddy XDG_CONFIG_HOME=/var/lib/caddy
ExecStart=/usr/local/bin/caddy run --config /etc/patch/Caddyfile --adapter caddyfile
ExecReload=/usr/local/bin/caddy reload --config /etc/patch/Caddyfile --adapter caddyfile
AmbientCapabilities=CAP_NET_BIND_SERVICE
Restart=always

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload
  systemctl enable patch-caddy >/dev/null 2>&1
  systemctl restart patch-caddy

  if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active"; then
    ufw allow 80/tcp >/dev/null
    ufw allow 443/tcp >/dev/null
  fi

  say "Waiting for the certificate"
  i=0
  while ! curl -fsS --max-time 5 "${PUBLIC_URL}/api/healthz" >/dev/null 2>&1; do
    i=$((i + 1))
    if [ "${i}" -ge 60 ]; then
      journalctl -u patch-caddy --no-pager -n 30 >&2 || true
      die "${PUBLIC_URL} did not answer within 3 minutes. The server itself is installed and running on :${PORT}. Check that ${DOMAIN} points at this box and that ports 80 and 443 are open to the internet (the log above says what Caddy saw)."
    fi
    sleep 3
  done
fi

# --- The first device ------------------------------------------------------------------------

say "Pairing your first device"
if [ "${USER_MODE}" = 1 ]; then
  "${HOME_DIR}/current/patch-server" pair
else
  patch-server pair
fi
printf '\nYour server is %s\n' "${PUBLIC_URL}"
printf 'Another device:     patch-server pair\n'
printf 'Upgrade:            run this same command again\n'
