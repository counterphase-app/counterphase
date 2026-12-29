#!/bin/bash
# Native lifecycle uses only tools shipped with macOS.
set -uo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
export LC_ALL=C
umask 077
exec 2>/dev/null

result() {
    printf '{"ok":%s,"state":"%s"%s}\n' "$1" "$2" "${3-}"
    exit 0
}
fail() { result false "$1"; }
progress() {
    if [[ $events == true ]]; then
        printf '{"event":"%s"}\n' "$1"
    fi
}
run() { "$@" >/dev/null; }
exists() { [[ -e "$1" || -L "$1" ]]; }

[[ $(uname -s) == Darwin && -z "${SSH_CONNECTION-}${SSH_CLIENT-}${SSH_TTY-}${CODEX_CLOUD_TASK_ID-}" ]] ||
    fail local_mac_required
# Require the logged-in desktop user. Never install as root or through sudo.
[[ $(id -u) != 0 && $(stat -f %u /dev/console) == "$(id -u)" ]] || fail local_mac_required
[[ "${HOME-}" == /* && -d "$HOME" ]] || fail invalid_home

command=${1-}
shift
events=false
if [[ "$command" == native-install && "$*" == "--yes --events" && $# == 2 ]]; then
    events=true
    set -- --yes
fi
case "$command:$*" in
    'native-open:--resume-setup') [[ $# == 1 ]] || fail invalid_arguments ;;
    native-status:|native-open:|native-install:|native-update:|native-pause:|native-remove:) ;;
    'native-install:--yes'|'native-update:--yes'|'native-pause:--yes') [[ $# == 1 ]] || fail invalid_arguments ;;
    'native-remove:--yes --keep-data'|'native-remove:--yes --delete-data') [[ $# == 2 ]] || fail invalid_arguments ;;
    *) fail invalid_arguments ;;
esac

here=$(cd -- "$(dirname -- "$0")" && pwd -P) || fail configuration_error
conf() { sed -n "s/^NATIVE_MAC_$1=//p" "$here/release.conf"; }
url=$(conf URL)
hash=$(conf SHA256)
bytes=$(conf BYTES)
build=$(conf BUILD)
bundle=dev.mpuricelli.counterphase
# Matches the Developer ID team in scripts/release.sh.
team=J5JYPLBT6Z
requirement="anchor apple generic and identifier \"$bundle\" and certificate leaf[subject.OU] = \"$team\" and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
release_ready() {
    [[ $url =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?/[A-Za-z0-9._~/%+-]+\.zip$ &&
       $hash =~ ^[[:xdigit:]]{64}$ && $bytes =~ ^[1-9][0-9]{0,11}$ &&
       $build =~ ^[1-9][0-9]{0,8}$ ]]
}

apps="$HOME/Applications"
target="$apps/Counterphase.app"
system_app=/Applications/Counterphase.app
lock="$apps/.counterphase-lifecycle"
container="$HOME/Library/Containers/$bundle"
app=$target

identify() {
    [[ -d "$1" && ! -L "$1" ]] &&
        run codesign --verify --deep --strict -R "=$requirement" "$1"
}
app_build() { plutil -extract CFBundleVersion raw "$1/Contents/Info.plist"; }
valid_build() { [[ $1 =~ ^[1-9][0-9]{0,8}$ ]]; }
processes() {
    ps -ww -U "$(id -u)" -o pid=,comm= |
        CP_EXEC="$app/Contents/MacOS/Counterphase" awk '
          { pid = $1; sub(/^[[:space:]]*[0-9]+[[:space:]]+/, "") }
          $0 == ENVIRON["CP_EXEC"] { print pid }'
}
stop_app() {
    local pids pid attempt
    pids=$(processes) || fail process_check_failed
    for pid in $pids; do kill -TERM "$pid" || :; done
    for ((attempt=0; attempt<20; attempt++)); do
        pids=$(processes) || fail process_check_failed
        [[ -z "$pids" ]] && return
        sleep 0.5
    done
    fail app_still_running
}

safe_paths() {
    [[ ! -L "$apps" && ! -L "$lock" ]] || fail unsafe_install_path
    if exists "$lock" && [[ ! -d "$lock" || ! -O "$lock" ]] && exists "$lock"; then
        fail unsafe_install_path
    fi
}

# Rename in place. Unlike mv, this cannot place the bundle inside a
# directory that appeared at the destination.
rename_bundle() {
    /usr/bin/perl -e 'exit(!lstat($ARGV[1]) && rename($ARGV[0], $ARGV[1]) ? 0 : 1)' "$1" "$2"
}

recover_staging() {
    local previous="$lock/previous.app" previous_build
    if exists "$previous"; then
        if exists "$target"; then
            identify "$target" && valid_build "$(app_build "$target")" || return 1
        else
            exists "$system_app" && return 1
            identify "$previous" || return 1
            previous_build=$(app_build "$previous") && valid_build "$previous_build" || return 1
            run syspolicy_check distribution "$previous" || return 1
            rename_bundle "$previous" "$target" || return 1
        fi
    fi
    rm -rf "$lock"
}

safe_paths
case "$command" in
    native-status)
        if ! exists "$target" && exists "$lock/previous.app"; then
            result true lifecycle_recovery_pending ',"installed":false,"running":false'
        fi
        ;;
    *)
        case "$command" in
            native-open) ;;
            *) [[ $# != 0 ]] || fail confirmation_required ;;
        esac
        # Lock the home directory inode without creating a lock file. The
        # kernel ties ownership to this open descriptor, independent of PID
        # reuse. Children inherit it and keep it held until their work ends.
        exec 9<"$HOME" || fail staging_failed
        /usr/bin/perl -MErrno=EWOULDBLOCK -e '
            open my $directory, "<&=9" or exit 2;
            use Fcntl qw(LOCK_EX LOCK_NB);
            unless (flock($directory, LOCK_EX | LOCK_NB)) { exit($! == EWOULDBLOCK ? 1 : 2) }
            exec "/usr/bin/true";
        '
        case $? in
            0) ;;
            1) fail lifecycle_busy ;;
            *) fail staging_failed ;;
        esac
        safe_paths
        if exists "$lock"; then
            # Older installers did not hold the descriptor. An unmarked
            # directory may still belong to one of them.
            if [[ ! -d "$lock/descriptor-lock" || -L "$lock/descriptor-lock" ]]; then
                legacy=$(ps -ww -U "$(id -u)" -o pid=,command= | awk -v self="$$" '
                    $1 != self && $0 ~ /native-mac[.]sh[[:space:]]+native-(install|update|open|pause|remove)([[:space:]]|$)/ {
                        if ($0 ~ /^[[:space:]]*[0-9]+[[:space:]]+([^[:space:]]*\/)?(bash|sh)[[:space:]]/) print $1
                    }') || fail process_check_failed
                [[ -z "$legacy" ]] || fail lifecycle_busy
            fi
            recover_staging || fail lifecycle_recovery_failed
        fi
        ;;
esac
if ! exists "$target" && exists "$system_app"; then app=$system_app; fi

installed=false
running=false
current=0
if exists "$app"; then
    identify "$app" || fail installed_identity_unverified
    installed=true
    current=$(app_build "$app")
    valid_build "$current" || fail installed_build_invalid
    pids=$(processes) || fail process_check_failed
    [[ -n "$pids" ]] && running=true
fi

setup_fields() {
    local folder="$container/Data/Library/Application Support/Counterphase/TerminalSetup"
    local receipt="$folder/status-v1" line phase needs reading held entry
    local pattern='^(choose_sources|signing_in|configure|sorting|source_attention|no_brief|first_brief) (0|[1-9][0-9]{0,8}) (0|[1-9][0-9]{0,8}) (0|[1-9][0-9]{0,8})$'
    for entry in "$HOME/Library" "$HOME/Library/Containers" "$container" "$container/Data" \
        "$container/Data/Library" "$container/Data/Library/Application Support" \
        "$container/Data/Library/Application Support/Counterphase" "$folder" "$receipt"; do
        [[ ! -L "$entry" ]] || return
    done
    [[ -f "$receipt" && -O "$receipt" ]] || return
    IFS= read -r -n 100 line < "$receipt" || return
    [[ $line =~ $pattern ]] || return
    phase=${BASH_REMATCH[1]} needs=${BASH_REMATCH[2]} reading=${BASH_REMATCH[3]} held=${BASH_REMATCH[4]}
    printf ',"setup_phase":"%s"' "$phase"
    case "$phase" in
        sorting) printf ',"sorted_items":%s' "$((needs + reading + held))" ;;
        first_brief)
            if [[ $((needs + reading + held)) -gt 0 ]]; then
                printf ',"first_brief":{"needs_you":%s,"worth_reading":%s,"held":%s}' "$needs" "$reading" "$held"
            fi
            ;;
    esac
}

release_fields() {
    printf ',"release_build":%s,"download_bytes":%s,"signing_team":"%s","download_url":"%s"' "$build" "$bytes" "$team" "$url"
}

case "$command" in
    native-status)
        fields=",\"installed\":$installed,\"running\":$running,\"installed_build\":$current"
        if [[ $installed == true ]]; then fields+=$(setup_fields); fi
        if release_ready; then
            fields+=$(release_fields)
            if [[ $installed == false ]]; then result true native_release_ready "$fields"; fi
            if [[ $app == "$target" && $build -gt $current ]]; then
                result true native_update_available "$fields"
            fi
        fi
        [[ $installed == true ]] && result true app_present "$fields"
        result false native_release_unavailable "$fields"
        ;;
    native-install)
        [[ $installed == false ]] || result true app_present
        ;;
    native-update|native-open|native-pause)
        [[ $installed == true ]] || fail app_missing
        ;;
esac

case "$command" in
    native-install|native-update)
        release_ready || fail native_release_unavailable
        [[ $build -gt $current ]] || result true already_current
        ;;
esac
case "$command" in
    native-update|native-remove)
        [[ $app == "$target" ]] || fail system_install_requires_manual_action
        ;;
esac
mkdir -p "$apps" || fail staging_failed
safe_paths
mkdir "$lock" || fail lifecycle_busy
trap recover_staging EXIT
trap 'fail interrupted' HUP INT TERM
mkdir "$lock/descriptor-lock" || fail staging_failed

launch() {
    run syspolicy_check distribution "$app" || fail gatekeeper_rejected
    run open -a "$app" "$@" || fail launch_failed
}

case "$command" in
    native-open)
        if [[ ${1-} == --resume-setup && $running == false ]]; then
            launch --args --counterphase-terminal-setup
        else
            launch
        fi
        result true launch_requested
        ;;
    native-pause)
        stop_app
        result true app_stopped
        ;;
    native-remove)
        if [[ ${2-} == --delete-data ]]; then
            exists "$system_app" && fail system_install_requires_manual_action
            for folder in "$HOME/Library" "$HOME/Library/Containers" "$container"; do
                [[ ! -L "$folder" ]] || fail unsafe_data_path
            done
        fi
        if [[ $installed == true ]]; then
            stop_app
            mv "$app" "$lock/removed.app" || fail removal_failed
        fi
        data=retained
        if [[ ${2-} == --delete-data ]]; then
            rm -rf "$container" && ! exists "$container" ||
                result false data_removal_failed ',"app_present":false'
            data=deleted
        fi
        result true app_removed ",\"container_data\":\"$data\""
        ;;
esac

archive="$lock/release.zip"
run curl --disable --fail --silent --location --proto '=https' --proto-redir '=https' \
    --connect-timeout 20 --max-time 1200 --max-filesize "$bytes" --output "$archive" "$url" ||
    fail download_failed
progress downloaded
[[ $(stat -f %z "$archive") == "$bytes" ]] || fail download_size_mismatch
actual=$(shasum -a 256 "$archive") || fail checksum_failed
[[ ${actual%% *} == "$(printf '%s' "$hash" | tr A-F a-f)" ]] || fail checksum_mismatch

staged="$lock/unpacked/Counterphase.app"
run ditto -x -k "$archive" "$lock/unpacked" || fail extraction_failed
identify "$staged" || fail signature_mismatch
[[ $(app_build "$staged") == "$build" ]] || fail release_build_mismatch
run syspolicy_check distribution "$staged" || fail gatekeeper_rejected
progress verified

if [[ $installed == true ]]; then
    stop_app
    identify "$target" && [[ $(app_build "$target") == "$current" ]] || fail installation_changed
    mv "$target" "$lock/previous.app" || fail replacement_failed
fi
exists "$target" && fail installation_changed
rename_bundle "$staged" "$target" || fail replacement_failed
app=$target
progress installed
if [[ $command == native-install ]]; then
    run open -a "$app" --args --counterphase-terminal-setup
else
    run open -a "$app"
fi
if [[ $? != 0 ]]; then
    result false installed_launch_failed ',"installed":true,"verified":true'
fi
result true launch_requested ',"installed":true,"verified":true'
