#!/bin/sh
# No Node 22.18+: fetch the official runtime to a temp folder, checksum-checked, run the installer once.
set -u
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P) || exit 1
case ${1-} in
  setup-plan) shift; set -- plan "$@" ;;
  native-*) exec /bin/bash "$here/native-mac.sh" "$@" ;;
esac
case $(uname -s) in
  MINGW*|MSYS*|CYGWIN*) exec powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$(cygpath -w "$here/counterphase.ps1")" "$@" ;;
esac

conf() { sed -n "s/^$1=//p" "$here/release.conf"; }
word() { sed -n "s/^$1=//p" "$here/words.conf"; }

# Wrap prose to 72 chars without breaking literal paths/URLs/commands (pipe, no heredoc temp file).
say() {
  if command -v awk >/dev/null 2>&1; then
    printf '%s\n' "$1" | awk '{
      if (length($0) <= 72 || $0 ~ /^[ \t]*(\/|[A-Za-z]:\\|"|https?:\/\/|sh |ssh |powershell )/) { print; next }
      ind = match($0, /^ +/) ? substr($0, 1, RLENGTH) : ""
      n = split(substr($0, length(ind) + 1), w, " "); cur = ind
      for (i = 1; i <= n; i++) {
        if (cur == ind) cur = ind w[i]
        else if (length(cur) + 1 + length(w[i]) <= 72) cur = cur " " w[i]
        else { print cur; cur = ind w[i] }
      }
      if (cur != ind || n == 0) print cur
    }'
  else printf '%s\n' "$1"; fi
}
say_err() { say "$1" >&2; }

if [ -n "${COUNTERPHASE_INSTALL_DIR-}" ]; then root=$COUNTERPHASE_INSTALL_DIR
elif [ "$(uname -s)" = Darwin ]; then root="$HOME/Library/Application Support/Counterphase Program"
else
  case ${XDG_DATA_HOME-} in /*) root=$XDG_DATA_HOME/counterphase-program ;; *) root=$HOME/.local/share/counterphase-program ;; esac
fi

# Headless runs (claude -p, CI, detached non-TTY) must not consume the interactive start hint.
is_headless_session() {
  case ${CLAUDE_CODE_ENTRYPOINT-} in sdk-*|*-action) return 0 ;; esac
  [ "${CLAUDE_CODE_SESSION_ATTENDED-}" = 0 ] && return 0
  [ -n "${CI-}" ] && return 0
  if [ -n "${CLAUDECODE-}" ] && [ -z "${CLAUDE_CODE_ENTRYPOINT-}" ] && [ ! -t 0 ] && [ ! -t 1 ] && ! ( : < /dev/tty ) 2>/dev/null; then
    return 0
  fi
  return 1
}

show_usage() {
  printf 'Usage: sh "%s/counterphase.sh" <command>\n' "$here"
  printf '  plan       Show what would be downloaded and where it goes. Changes nothing\n'
  printf '  install    Download, check and install Counterphase for your user\n'
  printf '  status     Show what is installed\n'
  printf '  uninstall  Remove Counterphase and keep your data. With --delete-data,\n'
  printf '             remove your data too\n'
  printf 'Options: --yes (you have agreed), --verbose (show full details)\n'
}

command=${1-}
# One line for the person, once, shown by a hook (systemMessage in Claude Code).
# Codex sets PLUGIN_ROOT, and is left out because this was not tried there.
if [ "$command" = session-start ] && [ -z "${PLUGIN_ROOT-}" ] && [ -n "${CLAUDE_PLUGIN_DATA-}" ] && [ ! -e "$CLAUDE_PLUGIN_DATA/said-hello" ] && ! is_headless_session; then
  if mkdir -p "$CLAUDE_PLUGIN_DATA" 2>/dev/null && : 2>/dev/null > "$CLAUDE_PLUGIN_DATA/said-hello" && [ ! -x "$root/bin/counterphase" ]; then
    printf '{"systemMessage":"%s"}\n' "$(word Hello)"
    exit 0
  fi
fi
case $command in
  setup-check|plan|install|update|status|uninstall|rollback) ;;
  *)
    if [ -x "$root/bin/counterphase" ]; then exec "$root/bin/counterphase" "$@"; fi
    if [ "$command" = mcp ]; then exec /bin/sh "$here/lib/no-tools-yet.sh"; fi
    if [ "$command" = agent-event ] || [ "$command" = session-stop ] || [ "$command" = session-start ]; then exit 0; fi
    case $command in help|--help|-h) printf 'Counterphase is not installed yet.\n'; show_usage; exit 0 ;; esac
    printf 'Counterphase is not installed yet.\nSee what would be installed with:\n  sh "%s/counterphase.sh" plan\n' "$here" >&2
    exit 1 ;;
esac

works() { "$1" -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)' >/dev/null 2>&1; }
installed=$(cat "$root/current" 2>/dev/null)
for node in "$root/versions/$installed/runtime/bin/node" "$(command -v node 2>/dev/null)"; do
  if [ -n "$node" ] && works "$node"; then exec "$node" "$here/installer.mjs" "$@"; fi
done
# Without Node the installer cannot explain itself.
for argument in "$@"; do
  case $argument in --help|-h) show_usage; exit 0 ;; esac
done
resolve_data_dir() {
  if [ -n "${COUNTERPHASE_DATA_DIR-}" ]; then
    case $COUNTERPHASE_DATA_DIR in
      /*) printf '%s' "$COUNTERPHASE_DATA_DIR" ;;
      *) printf '%s/%s' "$(pwd -P)" "$COUNTERPHASE_DATA_DIR" ;;
    esac
    return 0
  fi
  case $(uname -s) in
    Darwin)
      case ${HOME-} in /*) printf '%s/Library/Application Support/Counterphase Server' "$HOME" ;; esac ;;
    Linux)
      case ${XDG_DATA_HOME-} in
        /*) printf '%s/counterphase-server' "$XDG_DATA_HOME" ;;
        *) case ${HOME-} in /*) printf '%s/.local/share/counterphase-server' "$HOME" ;; esac ;;
      esac ;;
  esac
}

real_path_or_ancestor() {
  _rp=$1; _tail=
  while [ -n "$_rp" ] && [ "$_rp" != / ] && [ ! -d "$_rp" ]; do
    _base=${_rp##*/}
    _tail=${_tail:+$_base/$_tail}
    [ -z "$_tail" ] && _tail=$_base
    _next=$(dirname -- "$_rp")
    [ "$_next" = "$_rp" ] && break
    _rp=$_next
  done
  _abs=$(CDPATH= cd -- "${_rp:-/}" 2>/dev/null && pwd -P) || return 1
  if [ -n "$_tail" ]; then
    case $_abs in /) printf '/%s' "$_tail" ;; *) printf '%s/%s' "$_abs" "$_tail" ;; esac
  else
    printf '%s' "$_abs"
  fi
}

can_delete_data_dir() {
  _dir=$1
  [ -n "$_dir" ] && [ -d "$_dir" ] && [ ! -L "$_dir" ] || return 1
  [ -f "$_dir/counterphase.db" ] && [ ! -L "$_dir/counterphase.db" ] || return 1
  _real_dir=$(CDPATH= cd -- "$_dir" 2>/dev/null && pwd -P) || return 1
  [ "$_real_dir" != / ] || return 1
  if [ -n "${HOME-}" ] && [ -d "$HOME" ]; then
    _real_home=$(CDPATH= cd -- "$HOME" 2>/dev/null && pwd -P) || return 1
    case "$_real_home/" in "$_real_dir/"*) return 1 ;; esac
  fi
  _real_root=$(real_path_or_ancestor "$root") || return 1
  case "$_real_root/" in "$_real_dir/"*) return 1 ;; esac
  return 0
}

if [ "$command" = setup-check ]; then
  command=plan
  shift
  set -- plan "$@"
fi
if [ "$command" != plan ] && [ "$command" != install ]; then
  if [ "$command" = uninstall ]; then
    delete_data=; agreed=
    for argument in "$@"; do
      case $argument in --delete-data) delete_data=yes ;; --yes) agreed=yes ;; esac
    done
    data_dir=
    [ -n "$delete_data" ] && data_dir=$(resolve_data_dir)
    if [ -n "$data_dir" ] && can_delete_data_dir "$data_dir"; then
      if [ -z "$agreed" ]; then
        printf 'Counterphase is already removed. Delete all remaining data in:\n  %s\nThis cannot be undone.\n' "$data_dir"
        if [ -t 0 ]; then printf 'Nothing was changed. To delete your data, run this again with --yes.\n'
        else printf 'Nothing was changed. Ask the user first. After they agree, run the\nsame command with --yes.\n'; fi
        exit 3
      fi
      rm -rf -- "$data_dir" || exit 1
      printf 'Counterphase was already removed. Your data is deleted:\n  %s\n' "$data_dir"
      if [ "$(uname -s)" = Darwin ]; then
        printf 'Saved mail/calendar passwords, sign-ins, and API keys (AI, X, Todoist)\nremain in macOS Keychain under app.counterphase.server.\nRemove them in Keychain Access (search "app.counterphase.server").\n'
      elif [ -n "${WSL_DISTRO_NAME:-}" ] || grep -qi microsoft /proc/sys/kernel/osrelease 2>/dev/null; then
        printf 'Saved mail/calendar passwords, sign-ins, and API keys (AI, X, Todoist)\nremain in Windows Credential Manager. Open it in Windows, choose Windows\nCredentials, and remove the entries that start with "Counterphase/".\n'
        if command -v secret-tool >/dev/null 2>&1; then
          printf 'If you set up a desktop keyring in WSL, they can be there instead:\n  secret-tool clear service app.counterphase.server\n'
        fi
      elif command -v secret-tool >/dev/null 2>&1; then
        printf 'Saved mail/calendar passwords, sign-ins, and API keys (AI, X, Todoist)\nremain in your desktop keyring under app.counterphase.server.\nRemove them in Passwords and Keys, or run:\n  secret-tool clear service app.counterphase.server\n'
      fi
      exit 0
    fi
  fi
  say "$(word NotInstalled)"
  # "Not installed" is the answer to status, not a failure: an agent shows a failed command in red.
  [ "$command" = status ] && exit 0
  exit 3
fi

# From here on there is no usable Node.
agreed=; verbose=; test_source=; test_key=; previous=
for argument in "$@"; do
  case $argument in --yes) agreed=yes ;; --verbose|-v) verbose=yes ;; esac
  [ "$previous" = --test-source ] && test_source=$argument
  [ "$previous" = --test-key ] && test_key=$argument
  previous=$argument
done
version=$(conf NODE_VERSION)
min_version=$(conf MIN_VERSION)
if [ -n "$test_source" ] || [ -n "$test_key" ]; then
  port=${test_source#http://127.0.0.1:}; port=${port%/}
  case $test_source in http://127.0.0.1:*) ;; *) port= ;; esac
  case $port in ''|*[!0-9]*) say_err "$(word BadTestSource)"; exit 1 ;; esac
  if [ -z "$test_key" ] || [ ! -f "$test_key" ] || [ ! -r "$test_key" ]; then
    say_err "$(word NeedTestKey)"; exit 1
  fi
  release_base="http://127.0.0.1:$port/"; node_base=$release_base
  release_proto='=http'; node_proto='=http'; is_test=yes; release_keys=
else
  release_url=$(conf RELEASE_URL); release_keys=$(conf RELEASE_PUBLIC_KEYS)
  if [ -z "$release_url" ] || [ -z "$release_keys" ]; then say_err "$(word NoOfficialUrl)"; exit 1; fi
  case $release_url in https://*) ;; *) say_err "$(word BadOfficialUrl)"; exit 1 ;; esac
  release_base="${release_url%/}/"; node_base="https://nodejs.org/dist/v$version/"
  release_proto='=https'; node_proto='=https'; is_test=
fi

case $(uname -s) in
  Darwin) os=darwin; arch=$(uname -m); [ "$(/usr/sbin/sysctl -in hw.optional.arm64 2>/dev/null)" = 1 ] && arch=arm64 ;;
  Linux) os=linux; arch=$(uname -m) ;;
  *) say_err "$(word NoSystem)"; exit 1 ;;
esac
case $arch in x86_64|amd64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; esac
platform="$os-$arch"
expected=$(conf "NODE_SHA256_${os}_${arch}")
[ -n "$expected" ] || { say_err "There is no Counterphase release for this computer ($platform)."; exit 1; }
node_size=$(conf "NODE_SIZE_${os}_${arch}")
case $node_size in ''|*[!0-9]*) node_size= ;; esac

folder="node-v$version-$platform"
if [ "$os" = darwin ]; then computer=Mac; else computer=computer; fi

format_mb() {
  if [ "$1" -lt 1000000 ]; then printf 'less than 1 MB'
  else printf '%s MB' "$(( ($1 + 500000) / 1000000 ))"; fi
}
file_bytes() { LC_ALL=C awk '{ n += length($0) + 1 } END { print n + 0 }' "$1"; }

if ! work=$(mktemp -d "${TMPDIR:-/tmp}/counterphase.XXXXXX" 2>/dev/null); then
  say_err "$(word CantWrite)"
  [ -n "$verbose" ] && say_err "$(word ClosedOff)"
  exit 1
fi
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT TERM HUP

fetch_file() {
  _ff_out=$1; _ff_url=$2; _ff_proto=$3; _ff_time=$4; _ff_redir=$5
  : > "$work/fetch.err"
  if command -v curl >/dev/null 2>&1; then
    if [ "$_ff_redir" = yes ]; then
      curl --fail --silent --show-error --proto "$_ff_proto" --proto-redir "$_ff_proto" --location \
        --connect-timeout 15 --max-time "$_ff_time" --output "$_ff_out" "$_ff_url" 2>"$work/fetch.err"
    else
      curl --fail --silent --show-error --proto "$_ff_proto" --max-redirs 0 \
        --connect-timeout 15 --max-time "$_ff_time" --output "$_ff_out" "$_ff_url" 2>"$work/fetch.err"
    fi
  elif command -v wget >/dev/null 2>&1; then
    if [ "$_ff_redir" = yes ]; then wget -q --timeout=30 --tries=1 -O "$_ff_out" "$_ff_url" 2>"$work/fetch.err"
    else wget -q --max-redirect=0 --timeout=30 --tries=1 -O "$_ff_out" "$_ff_url" 2>"$work/fetch.err"; fi
  else
    say_err "$(word NeedCurl)"; return 2
  fi
}

fail_fetch() {
  say_err "$1"
  if [ -n "$verbose" ]; then
    say_err "$(word ClosedOff)"
    if [ -s "$work/fetch.err" ]; then
      _fe_line=$(sed -n '1p' "$work/fetch.err")
      [ -n "$_fe_line" ] && say_err "Details: $_fe_line"
    fi
  fi
  exit 1
}

# Positive + negative RFC 8032 test vector #2 check proving system openssl really verifies Ed25519.
# Vector 2 signs one byte: OpenSSL 3.5 cannot verify an empty message with pkeyutl.
openssl_has_ed25519() {
  command -v openssl >/dev/null 2>&1 || return 1
  printf -- '-----BEGIN PUBLIC KEY-----\n%s\n-----END PUBLIC KEY-----\n' \
    'MCowBQYDK2VwAyEAPUAXw+hDiVqStwqnTRt+vJyYLM8uxJaMwM1V8Sr0Zgw=' > "$work/tv.pem"
  printf 'r' > "$work/tv.msg"
  printf '%s' 'kqAJqfDUyrhyDoILX2QlQKKye1QWUD+Ps3YiI+vbadoIWsHkPhWZbkWPNhPQ8R2MOHsurrQwKu6wDSkWErsMAA==' \
    | openssl base64 -d -A > "$work/tv.sig" 2>/dev/null || return 1
  printf '%s' 'kqAJqfDUyrhyDoILX2QlQKKye1QWUD+Ps3YiI+vbadoIWsHkPhWZbkWPNhPQ8R2MOHsurrQwKu6wDSkWErsMCA==' \
    | openssl base64 -d -A > "$work/tv-bad.sig" 2>/dev/null || return 1
  openssl pkeyutl -verify -pubin -inkey "$work/tv.pem" -rawin -in "$work/tv.msg" -sigfile "$work/tv.sig" >/dev/null 2>&1 || return 1
  ! openssl pkeyutl -verify -pubin -inkey "$work/tv.pem" -rawin -in "$work/tv.msg" -sigfile "$work/tv-bad.sig" >/dev/null 2>&1
}

verify_key_file() {
  openssl pkey -pubin -in "$1" -text -noout 2>/dev/null | awk 'NR==1 { exit (tolower($0) ~ /ed25519/ ? 0 : 1) }' || return 1
  openssl pkeyutl -verify -pubin -inkey "$1" -rawin -in "$work/signed.bin" -sigfile "$work/sig.bin" >/dev/null 2>&1
}

# Structural JSON parser for manifest.json, called ONLY after Ed25519 verification passes.
parse_verified_manifest() {
  LC_ALL=C awk -v target="$platform" '
  function ws(i,n,s) { while (i<=n && substr(s,i,1) ~ /[ \t\r\n]/) i++; return i }
  function se(i,n,s, c) {
    dec=""; i++
    while (i<=n) { c=substr(s,i,1); if (c=="\\") { i++; if (i>n){ok=0;return 0}; dec=dec substr(s,i,1); i++; continue }; if (c=="\"") return i+1; dec=dec c; i++ }
    ok=0; return 0
  }
  function pv(i,d,p1,p2,n,s, c,j,r) {
    i=ws(i,n,s); if (i>n){ok=0;return 0}; c=substr(s,i,1)
    if (c=="\"") {
      j=se(i,n,s); if (!j) return 0
      if (d==1 && p1=="format") mf=dec; else if (d==1 && p1=="version") mv=dec; else if (d==1 && p1=="node") mn=dec
      else if (d==3 && p1=="platforms" && p2==target && ck=="name") pn=dec
      else if (d==3 && p1=="platforms" && p2==target && ck=="sha256") ph=dec
      return j
    }
    if (c=="{") return po(i,d,p1,p2,n,s)
    if (c=="[") {
      i=ws(i+1,n,s); if (substr(s,i,1)=="]") return i+1
      while (1) { i=pv(i,d+1,"","",n,s); if (!ok) return 0; i=ws(i,n,s); c=substr(s,i,1); if (c=="]") return i+1; if (c!=","){ok=0;return 0}; i++ }
    }
    j=i; while (j<=n && substr(s,j,1) !~ /[,}\][ \t\r\n]/) j++
    r=substr(s,i,j-i)
    if (d==3 && p1=="platforms" && p2==target && ck=="size" && r ~ /^[0-9]+$/) ps=r
    return j
  }
  function po(i,d,p1,p2,n,s, c,k) {
    i=ws(i+1,n,s); if (substr(s,i,1)=="}") return i+1
    while (1) {
      i=ws(i,n,s); if (substr(s,i,1)!="\""){ok=0;return 0}; i=se(i,n,s); if (!i) return 0; k=dec
      i=ws(i,n,s); if (substr(s,i,1)!=":"){ok=0;return 0}; i=ws(i+1,n,s); ck=k
      if (d==1 && p1=="platforms" && k==target) ht=1
      i=pv(i,d+1,d==0?k:p1,d==1?k:p2,n,s); if (!ok) return 0
      i=ws(i,n,s); c=substr(s,i,1); if (c=="}") return i+1; if (c!=","){ok=0;return 0}; i++
    }
  }
  { buf=buf $0 "\n" }
  END {
    ok=1; ht=0; end=pv(1,0,"","",length(buf),buf)
    if (!ok || ws(end,length(buf),buf)<=length(buf)) { print "BAD"; exit 0 }
    print "OK"; print mf; print mv; print mn; print ht; print pn; print ph; print ps
  }' "$work/manifest.json"
}

check_re() { awk -v s="$1" -v re="$2" 'BEGIN { exit (s ~ re ? 0 : 1) }'; }
version_lt() { awk -v a="$1" -v b="$2" 'BEGIN { split(a,x,"."); split(b,y,"."); if(x[1]+0!=y[1]+0) exit !(x[1]+0<y[1]+0); if(x[2]+0!=y[2]+0) exit !(x[2]+0<y[2]+0); exit !(x[3]+0<y[3]+0) }'; }

verified_manifest=; m_version=; m_node=; cp_size=

# Check signed release before asking (plan always; install when asking or --verbose).
if [ "$command" = plan ] || [ -z "$agreed" ] || [ -n "$verbose" ]; then
  _redir=yes; [ -n "$is_test" ] && _redir=no
  fetch_file "$work/manifest.json" "${release_base}manifest.json" "$release_proto" 30 "$_redir"
  _rc=$?; [ "$_rc" -eq 2 ] && exit 1; [ "$_rc" -ne 0 ] && fail_fetch "$(word ReleaseUnreachable)"
  fetch_file "$work/manifest.json.sig" "${release_base}manifest.json.sig" "$release_proto" 30 "$_redir"
  _rc=$?; [ "$_rc" -eq 2 ] && exit 1; [ "$_rc" -ne 0 ] && fail_fetch "$(word ReleaseUnreachable)"

  if [ "$(file_bytes "$work/manifest.json")" -gt 262144 ] || [ "$(file_bytes "$work/manifest.json.sig")" -gt 262144 ]; then
    say_err "$(word ManifestTooLarge)"; exit 1
  fi

  if openssl_has_ed25519; then
    _b64=$(awk '{ gsub(/[ \t\r\n]/, ""); printf "%s", $0 }' "$work/manifest.json.sig")
    # Valid base64 of a 64-byte Ed25519 signature is always 88 chars ending with ==.
    if ! check_re "$_b64" '^[A-Za-z0-9+/]{86}==$' || ! printf '%s' "$_b64" | openssl base64 -d -A > "$work/sig.bin" 2>/dev/null; then
      say_err "$(word BadSignature)"; exit 1
    fi
    { printf 'counterphase release manifest v1\n'; cat "$work/manifest.json"; } > "$work/signed.bin"
    sig_ok=
    if [ -n "$is_test" ]; then
      verify_key_file "$test_key" && sig_ok=yes
    else
      _old_ifs=$IFS; IFS=,
      for _rk in $release_keys; do
        _ck=$(awk -v s="$_rk" 'BEGIN { gsub(/[ \t\r\n]/, "", s); printf "%s", s }')
        [ -n "$_ck" ] || continue
        printf -- '-----BEGIN PUBLIC KEY-----\n%s\n-----END PUBLIC KEY-----\n' "$_ck" > "$work/key.pem"
        if verify_key_file "$work/key.pem"; then sig_ok=yes; break; fi
      done
      IFS=$_old_ifs
    fi
    [ -n "$sig_ok" ] || { say_err "$(word BadSignature)"; exit 1; }

    # Signature verified: only now read fields from manifest.json.
    parse_verified_manifest > "$work/parsed.txt"
    p_status=$(sed -n '1p' "$work/parsed.txt"); m_format=$(sed -n '2p' "$work/parsed.txt")
    m_version=$(sed -n '3p' "$work/parsed.txt"); m_node=$(sed -n '4p' "$work/parsed.txt")
    p_has=$(sed -n '5p' "$work/parsed.txt"); p_name=$(sed -n '6p' "$work/parsed.txt")
    p_sha256=$(sed -n '7p' "$work/parsed.txt"); cp_size=$(sed -n '8p' "$work/parsed.txt")

    _ver_re='^(0|[1-9][0-9]{0,5})(\.(0|[1-9][0-9]{0,5})){2}$'
    if [ "$p_status" != OK ] || [ "$m_format" != counterphase-release-1 ] || ! check_re "$m_version" "$_ver_re"; then
      say_err "$(word UnknownReleaseFormat)"; exit 1
    fi
    if [ -n "$min_version" ]; then
      if ! check_re "$min_version" "$_ver_re"; then
        say_err "Counterphase couldn't read the plugin's release settings. Reinstall the plugin."; exit 1
      fi
      if version_lt "$m_version" "$min_version"; then
        say_err "This download offers Counterphase $m_version, but this plugin only accepts $min_version or newer. Nothing was changed. If this keeps happening, report it on GitHub."; exit 1
      fi
    fi
    [ "$p_has" = 1 ] || { say_err "There is no Counterphase release for this computer ($platform)."; exit 1; }
    if ! check_re "$p_name" '^[a-z0-9][a-z0-9._-]{0,100}\.tar\.gz$' \
      || ! check_re "$p_sha256" '^[0-9a-f]{64}$' \
      || [ -z "$cp_size" ] || [ "$cp_size" -le 0 ] || [ "$cp_size" -gt 314572800 ]; then
      say_err "$(word BadReleaseDesc)"; exit 1
    fi
    verified_manifest=yes
  fi
fi

print_node_details() {
  say "Counterphase needs Node to install, and this computer has none that is new enough."
  if [ -n "$node_size" ]; then say "  First      official Node $version, $(format_mb "$node_size"), from ${node_base%/*}"
  else say "  First      official Node $version from ${node_base%/*}"; fi
  say "             checked, kept in a temporary folder and removed afterwards"
  if [ -n "$verified_manifest" ]; then
    say "  Then       Counterphase $m_version, $(format_mb "$cp_size"), with its own Node,"
    say "             signature checked"
  else
    say "  Then       Counterphase itself, signature and exact size checked"
    say "             after Node is fetched"
  fi
  if [ "${#root}" -le 59 ]; then printf '  Goes to    %s\n' "$root"
  else printf '  Goes to:\n    %s\n' "$root"; fi
  say "  No administrator rights, nothing else is changed, no start at login."
}

if [ "$command" = plan ]; then
  if [ -n "$is_test" ]; then is_test_note=' This is a test release.'; else is_test_note=; fi
  say "$(word NotInstalledPlan)"
  if [ -n "$verified_manifest" ] && [ -n "$node_size" ]; then
    total_mb=$(format_mb "$(( node_size + cp_size ))")
    say "For the user: Counterphase is in beta. The download for this $computer is $total_mb (Node $(format_mb "$node_size") and Counterphase $(format_mb "$cp_size")).$is_test_note"
  elif [ -n "$verified_manifest" ]; then
    say "For the user: Counterphase is in beta. The download for this $computer is $(format_mb "$cp_size") plus a temporary Node download.$is_test_note"
  else
    say "For the user: Counterphase is in beta. $(word SizeCheckedAfterNode)$is_test_note"
  fi
  if [ -n "$verbose" ]; then echo ""; echo "Only for who asks:"; print_node_details; fi
  exit 0
fi

question='Continue?'
if [ -n "$verbose" ]; then
  print_node_details
elif [ -z "$agreed" ]; then
  if [ -n "$verified_manifest" ] && [ -n "$node_size" ]; then
    question="Install Counterphase $m_version ($(format_mb "$(( node_size + cp_size ))"), includes temporary Node)?"
  elif [ -n "$verified_manifest" ]; then
    question="Install Counterphase $m_version ($(format_mb "$cp_size"), plus temporary Node)?"
  else question=$(word InstallNoNodeSummarySh); fi
fi
if [ -z "$agreed" ]; then
  if [ ! -t 0 ]; then
    [ -n "$verbose" ] || say "$question"
    say "$(word AskUserFirst)"; exit 3
  fi
  printf '%s [y/N] ' "$question"
  trap 'printf "\nStopped. Nothing was changed.\n"; exit 130' INT
  read -r answer
  trap 'exit 130' INT
  case $answer in y|Y|yes|YES) set -- "$@" --yes ;; *) say "$(word NothingChanged)"; exit 3 ;; esac
fi

# The checksum decides, whichever program downloads.
_node_redir=yes; [ -n "$is_test" ] && _node_redir=no
fetch_file "$work/node.tar.gz" "$node_base$folder.tar.gz" "$node_proto" 1200 "$_node_redir"
_rc=$?; [ "$_rc" -eq 2 ] && exit 1; [ "$_rc" -ne 0 ] && fail_fetch "$(word NodeFetchFailedSh)"

if command -v sha256sum >/dev/null 2>&1; then actual=$(sha256sum "$work/node.tar.gz"); else actual=$(shasum -a 256 "$work/node.tar.gz"); fi
[ "${actual%% *}" = "$expected" ] || { say_err "$(word NodeBadHash)"; exit 1; }
tar -xzf "$work/node.tar.gz" -C "$work" "$folder/bin/node" || exit 1
"$work/$folder/bin/node" "$here/installer.mjs" "$@"
