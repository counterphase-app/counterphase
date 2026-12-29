#!/bin/sh
# Counterphase browser beta. Install a verified kit for the current user.
set -eu
umask 077
fail() { printf '%s\n' "$*" >&2; exit 1; }
host=${1:-}
mode=${2:-terminal}
case "$mode" in terminal|agent) ;; *) fail 'Choose terminal or agent mode.' ;; esac
# A command pasted into a tool runner must not launch another chat.
if [ ! -t 0 ] || [ ! -t 1 ] || [ -n "${CLAUDECODE-}${CODEX_THREAD_ID-}${CODEX_SANDBOX-}" ]; then
  mode=agent
fi
case "$host" in
  claude|codex) command -v "$host" >/dev/null || fail "Install $host first, or choose the standalone option." ;;
  antigravity) command -v agy >/dev/null || fail 'Install Antigravity CLI first, or choose standalone.' ;;
  standalone) ;;
  *) fail 'Choose claude, codex, antigravity or standalone.' ;;
esac
[ "$(id -u)" != 0 ] || fail 'Run as your normal desktop user, without sudo.'
case "$HOME" in /*) ;; *) fail 'A local home folder is required.' ;; esac
version=0.5.0
sha=8e35063c4b43abd952aa48eccab5c714f5ca6781c87d1b881de2a32b0d036e73
url="https://github.com/counterphase-app/counterphase/releases/download/v$version/Counterphase.zip"
base="$HOME/.local/share"
dir="$base/counterphase-kit"
mkdir -p "$base"
tmp=$(mktemp -d "$base/.counterphase.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
if command -v sha256sum >/dev/null; then hash=sha256sum
elif command -v shasum >/dev/null; then hash='shasum -a 256'
else fail 'Install sha256sum or shasum and retry.'; fi
printf 'Downloading Counterphase %s from GitHub…\n' "$version"
curl -fsSL --proto '=https' --proto-redir '=https' --retry 2 "$url" -o "$tmp/kit.zip" || fail 'Could not download the beta kit. Check the release page.'
actual=$($hash < "$tmp/kit.zip")
[ "${actual%% *}" = "$sha" ] || fail 'Kit verification failed. Nothing was installed.'
if command -v unzip >/dev/null; then unzip -q "$tmp/kit.zip" -d "$tmp"
elif command -v python3 >/dev/null; then python3 -m zipfile -e "$tmp/kit.zip" "$tmp"
else fail 'Install unzip or Python 3 and retry.'; fi
kit="$tmp/Counterphase"
chmod +x "$kit"/plugin/*.sh "$kit"/plugin/skills/*/*.sh
[ ! -L "$dir" ] || fail 'The kit location is a symbolic link. Nothing was replaced.'
if [ -e "$dir" ]; then
  diff -qr "$kit" "$dir" >/dev/null || fail "Existing kit differs at $dir. Keep it. See https://counterphase.app/#updates for manual updates."
else
  mv "$kit" "$dir"
fi
rm -rf "$tmp"
trap - EXIT
cd "$dir"
case "$host" in
  claude|codex) sh plugin/install.sh "$host" --marketplace "$dir" --no-launch >/dev/null ;;
  antigravity) agy plugin install ./plugin ;;
esac
if [ "$mode" = agent ]; then
  if [ "$host" = standalone ]; then
    printf 'Run sh "%s/plugin/counterphase.sh" plan. Show me the download size and ask me to confirm installation on this computer. Once I confirm, run sh "%s/plugin/counterphase.sh" install --yes then sh "%s/plugin/counterphase.sh" open. Finish in the browser.\n' "$dir" "$dir" "$dir"
    exit 0
  fi
  printf 'Plugin installed for %s. Start a fresh session after setup to load tools.\n' "$host"
  printf 'Continue setup using %s/plugin/skills/counterphase-setup/SKILL.md\n' "$dir"
  exit 0
fi
case "$host" in
  standalone) sh plugin/counterphase.sh install && sh plugin/counterphase.sh open ;;
  antigravity) exec agy -i 'Set up Counterphase' ;;
  *) exec "$host" 'Set up Counterphase' ;;
esac
