VOID_ROOT=${VOID_ROOT:-$PREFIX/void}
export PATH=/bin:/sbin:/usr/bin:/usr/sbin:/usr/share/bin:/usr/share/sbin:/usr/local/bin:/usr/local/sbin:/system/bin:/system/xbin:$PREFIX/local/bin
export PS1="\[\e[38;5;46m\]\u\[\033[39m\]@localhost \[\033[39m\]\w \[\033[0m\]\\$ "
export HOME=/public
export TERM=xterm-256color

INSTALLING=false
FAILSAFE=false
PREPARE=false

# Parse internal flags
while [ $# -gt 0 ]; do
    case "$1" in
        --installing)
            INSTALLING=true
            shift
            ;;
        --failsafe)
            FAILSAFE=true
            shift
            ;;
        --prepare)
            PREPARE=true
            shift
            ;;
        --)
            shift
            break
            ;;
        *)
            break
            ;;
    esac
done

ensure_sandbox_tools() {
    ready_marker="$VOID_ROOT/.acode-tools-ready"
    [ -f "$ready_marker" ] && return 0

    failed_marker="$VOID_ROOT/.acode-tools-failed"
    if [ -f "$failed_marker" ]; then
        failed_at=$(cat "$failed_marker" 2>/dev/null)
        now=$(date +%s 2>/dev/null)
        case "$failed_at" in ''|*[!0-9]*) failed_at=0 ;; esac
        if [ -n "$now" ] && [ $((now - failed_at)) -lt 3600 ]; then
            return 0
        fi
    fi

    missing_tools=""
    command -v xz >/dev/null 2>&1 || missing_tools="$missing_tools xz"
    command -v tar >/dev/null 2>&1 || missing_tools="$missing_tools tar"

    if [ -n "$missing_tools" ] && ! install_sandbox_tools $missing_tools; then
        date +%s > "$failed_marker" 2>/dev/null || true
    fi

    if command -v xz >/dev/null 2>&1 && command -v tar >/dev/null 2>&1; then
        : > "$ready_marker"
        rm -f "$failed_marker"
    fi
}

install_sandbox_tools() {
    manager=""
    for candidate in xbps-install apt-get pacman zypper dnf; do
        if command -v "$candidate" >/dev/null 2>&1; then
            manager=$candidate
            break
        fi
    done
    [ -n "$manager" ] || return 1

    [ "$manager" = apt-get ] && apt-get update -qq >/dev/null 2>&1

    for tool in "$@"; do
        case "$manager:$tool" in
            apt-get:xz) pkg=xz-utils ;;
            *) pkg=$tool ;;
        esac
        case "$manager" in
            xbps-install) xbps-install -Sy "$pkg" >/dev/null 2>&1 ;;
            apt-get) DEBIAN_FRONTEND=noninteractive apt-get install -y "$pkg" >/dev/null 2>&1 ;;
            pacman) pacman -Sy --noconfirm "$pkg" >/dev/null 2>&1 ;;
            zypper) zypper --non-interactive install -y "$pkg" >/dev/null 2>&1 ;;
            dnf) dnf install -y "$pkg" >/dev/null 2>&1 ;;
        esac || return 1
    done
}

# If a command was supplied, execute it and exit
# without it Executor will break
if [ "$INSTALLING" != true ] && [ $# -gt 0 ] && [ "${1#--}" = "$1" ]; then
    ensure_sandbox_tools
    exec "$@"
fi

required_packages="bash ca-certificates coreutils curl wget xz tzdata procps-ng tar gzip libstdc++"
missing_packages=""

installed_pkg_names() {
    xbps-query -l 2>/dev/null | awk '{ n=$2; sub(/-[0-9][^-]*$/, "", n); print n }'
}

installed_packages=" $(installed_pkg_names | tr '\n' ' ') "

for pkg in $required_packages; do
    case "$installed_packages" in
        *" $pkg "*) ;;
        *) missing_packages="$missing_packages $pkg" ;;
    esac
done

if [ -n "$missing_packages" ]; then
    printf '\033[34;1m[*] \033[0mInstalling important packages\033[0m\n'
    xbps-install -Syu $missing_packages
    installed_packages=" $(installed_pkg_names | tr '\n' ' ') "
    still_missing=""
    for pkg in $required_packages; do
        case "$installed_packages" in
            *" $pkg "*) ;;
            *) still_missing="$still_missing $pkg" ;;
        esac
    done
    if [ -n "$still_missing" ]; then
        echo "Failed to install required Void Linux packages:$still_missing" >&2
        if [ "$INSTALLING" = true ] || [ "$PREPARE" = true ]; then
            exit 1
        fi
    else
        printf '\033[32;1m[+] \033[0mSuccessfully installed\033[0m\n'
    fi
    printf '\033[34m[*] \033[0mUse \033[32mxbps-install -Sy <package>\033[0m to install new packages\033[0m\n'
fi


if [ ! -f /linkerconfig/ld.config.txt ]; then
    mkdir -p /linkerconfig
    touch /linkerconfig/ld.config.txt
fi


if [ "$INSTALLING" = true ]; then
    echo "Configuring timezone..."

    if [ -n "$ANDROID_TZ" ] && [ -f "/usr/share/zoneinfo/$ANDROID_TZ" ]; then
        ln -sf "/usr/share/zoneinfo/$ANDROID_TZ" /etc/localtime
        echo "$ANDROID_TZ" > /etc/timezone
        echo "Timezone set to: $ANDROID_TZ"
    else
        echo "Failed to detect timezone"
    fi

    mkdir -p "$PREFIX/.configured"

    if [ ! -f "$HOME/.bashrc" ]; then
       touch "$HOME/.bashrc" && chmod 644 "$HOME/.bashrc"
    fi

    echo "Installation completed."
    exit 0
fi



    echo "$$" > "$PREFIX/pid"
    chmod +x "$PREFIX/axs"

    if [ ! -e "$VOID_ROOT/etc/acode_motd" ]; then
        cat <<EOF > "$VOID_ROOT/etc/acode_motd"
Welcome to Void Linux in Acode!

Working with packages:

 - Search:  xbps-query -Rs <query>
 - Install: xbps-install -Sy <package>
 - Uninstall: xbps-remove <package>
 - Upgrade: xbps-install -Syu

EOF
    fi

    # Create acode CLI tool
    if [ ! -e "$VOID_ROOT/usr/local/bin/acode" ]; then
        mkdir -p "$VOID_ROOT/usr/local/bin"
        cat <<'ACODE_CLI' > "$VOID_ROOT/usr/local/bin/acode"
#!/bin/bash
# acode - Open files/folders in Acode editor
# Uses OSC escape sequences to communicate with the Acode terminal

usage() {
    echo "Usage: acode [file/folder...]"
    echo ""
    echo "Open files or folders in Acode editor."
    echo ""
    echo "Examples:"
    echo "  acode file.txt      # Open a file"
    echo "  acode .             # Open current folder"
    echo "  acode ~/project     # Open a folder"
    echo "  acode -h, --help    # Show this help"
}

get_abs_path() {
    local path="$1"
    local abs_path=""

    if command -v realpath >/dev/null 2>&1; then
        abs_path=$(realpath -- "$path" 2>/dev/null)
    fi

    if [[ -z "$abs_path" ]]; then
        if [[ -d "$path" ]]; then
            abs_path=$(cd -- "$path" 2>/dev/null && pwd -P)
        elif [[ -e "$path" ]]; then
            local dir_name file_name
            dir_name=$(dirname -- "$path")
            file_name=$(basename -- "$path")
            abs_path="$(cd -- "$dir_name" 2>/dev/null && pwd -P)/$file_name"
        elif [[ "$path" == /* ]]; then
            abs_path="$path"
        else
            abs_path="$PWD/$path"
        fi
    fi

    echo "$abs_path"
}

open_in_acode() {
    local path=$(get_abs_path "$1")
    local type="file"
    [[ -d "$path" ]] && type="folder"

    # Send OSC 7777 escape sequence: \e]7777;cmd;type;path\a
    # The terminal component will intercept and handle this
    printf '\e]7777;open;%s;%s\a' "$type" "$path"
}

if [[ $# -eq 0 ]]; then
    open_in_acode "."
    exit 0
fi

for arg in "$@"; do
    case "$arg" in
        -h|--help)
            usage
            exit 0
            ;;
        *)
            if [[ -e "$arg" ]]; then
                open_in_acode "$arg"
            else
                echo "Error: '$arg' does not exist" >&2
                exit 1
            fi
            ;;
    esac
done
ACODE_CLI
        chmod +x "$VOID_ROOT/usr/local/bin/acode"
    fi

    # Create initrc if it doesn't exist
    #initrc runs in bash so we can use bash features
if [ ! -e "$VOID_ROOT/initrc" ]; then
    cat <<'EOF' > "$VOID_ROOT/initrc"
# Source rc files if they exist

if [ -f "/etc/profile" ]; then
    source "/etc/profile"
fi

# Environment setup
export PATH=$PATH:/bin:/sbin:/usr/bin:/usr/sbin:/usr/share/bin:/usr/share/sbin:/usr/local/bin:/usr/local/sbin

export HOME=/public
export TERM=xterm-256color
SHELL=/bin/bash
export PIP_BREAK_SYSTEM_PACKAGES=1

# Default prompt with fish-style path shortening (~/p/s/components)
# To use custom prompts (Starship, Oh My Posh, etc.), just init them in ~/.bashrc:
#   eval "$(starship init bash)"
_shorten_path() {
    local path="$PWD"

    if [[ "$HOME" != "/" && "$path" == "$HOME" ]]; then
        echo "~"
        return
    elif [[ "$HOME" != "/" && "$path" == "$HOME/"* ]]; then
        path="~${path#$HOME}"
    fi

    [[ "$path" == "~" ]] && echo "~" && return

    local parts result=""
    IFS='/' read -ra parts <<< "$path"
    local len=${#parts[@]}

    for ((i=0; i<len; i++)); do
        [[ -z "${parts[i]}" ]] && continue
        if [[ $i -lt $((len-1)) ]]; then
            result+="${parts[i]:0:1}/"
        else
            result+="${parts[i]}"
        fi
    done

    [[ "$path" == /* ]] && echo "/$result" || echo "$result"
}

PROMPT_COMMAND='_PS1_PATH=$(_shorten_path); _PS1_EXIT=$?'

# Display MOTD if available
if [ -s /etc/acode_motd ]; then
    cat /etc/acode_motd
fi

check_binary_execution() {
    local cmd="$1"
    local cmd_path=""

    # Ignore shell builtins, keywords, etc.
    [[ -z "$cmd" ]] && return

    # If user executed a path directly (./foo, /path/foo)
    if [[ "$cmd" == */* ]]; then
        cmd_path="$(realpath "$cmd" 2>/dev/null)"
    else
        cmd_path="$(command -v "$cmd" 2>/dev/null)"

        # Resolve symlinks/relative paths
        if [[ -n "$cmd_path" ]]; then
            cmd_path="$(realpath "$cmd_path" 2>/dev/null)"
        fi
    fi

    [[ -z "$cmd_path" ]] && return
    [[ ! -f "$cmd_path" ]] && return

    if [[ "$cmd_path" == /storage/* ]] || \
       [[ "$cmd_path" == /sdcard/* ]]; then
        echo -e "\e[1;31m[!] ATTENTION REQUIRED\e[0m

\e[1;31mThe binary is located in:\e[0m
  \e[36m$cmd_path\e[0m

\e[1;31mBinaries cannot be executed reliably from /sdcard or /storage.\e[0m
These locations are backed by Android's external storage layer and do not support normal Linux executable permissions.

Move your project or binary to a directory under:
  \e[1;32m/home/\e[0m

Example:
  \e[1;32mmv myproject ~/myproject\e[0m
  \e[1;32mcd ~/myproject\e[0m

Then run the binary again.
" >&2
    fi
}

_acode_preexec() {
    # Skip commands executed by the trap itself
    [[ "$BASH_COMMAND" == trap* ]] && return

    local cmd="${BASH_COMMAND%% *}"
    check_binary_execution "$cmd"
}

# Only Android storage needs the check; it costs two subshells per command.
if [ -d /sdcard ] || [ -d /storage ]; then
    # Preserve any existing DEBUG trap and append our handler instead of overwriting it.
    # This avoids clobbering user-installed preexec hooks (starship, fzf, bash-preexec, etc.).
    __acode_existing_debug_trap="$(trap -p DEBUG 2>/dev/null)"
    if [[ -n "${__acode_existing_debug_trap}" ]]; then
        __acode_existing_cmd="$(printf "%s" "${__acode_existing_debug_trap}" | sed -E "s/.*'((.*)?)'.*/\1/")"
    else
        __acode_existing_cmd=""
    fi

    # Only add our handler if it's not already present
    if [[ "${__acode_existing_cmd}" != *"_acode_preexec"* ]]; then
        if [[ -n "${__acode_existing_cmd}" ]]; then
            trap "${__acode_existing_cmd}; _acode_preexec" DEBUG
        else
            trap '_acode_preexec' DEBUG
        fi
    fi
    unset __acode_existing_debug_trap __acode_existing_cmd
fi

# Command-not-found handler
command_not_found_handle() {
    cmd="$1"
    pkg=""
    green="\e[1;32m"
    reset="\e[0m"

    # XBPS has no "cmd:" provides search; match the command name against
    # repository package names, preferring an exact match.
    matches=$(xbps-query -Rs "$cmd" 2>/dev/null | awk '{print $1}' | sed 's/-[0-9][^-]*$//' | sort -u)
    pkg=$(printf '%s\n' "$matches" | grep -x "$cmd" | head -n 1)
    if [ -z "$pkg" ] && [ -n "$matches" ]; then
        pkg=$(printf '%s\n' "$matches" | head -n 1)
    fi

    if [ -n "$pkg" ]; then
        echo -e "The program '$cmd' is not installed.\nInstall it by executing:\n ${green}xbps-install -Sy $pkg${reset}" >&2
    else
        echo "The program '$cmd' is not installed and no package provides it." >&2
    fi

    return 127
}

# Replicate behaviour of termux (non standard)
alias clear='reset'

# Source user configs AFTER defaults (so user can override everything)
if [ -f /etc/bash/bashrc ]; then
    source /etc/bash/bashrc
fi

if [ -f "$HOME/.bashrc" ]; then
    source "$HOME/.bashrc"
fi

EOF
fi

# Add PS1 only if not already present
if ! grep -q 'PS1=' "$VOID_ROOT/initrc"; then
    # Smart path shortening (fish-style: ~/p/s/components)
    echo 'PS1="\[\033[1;32m\]\u\[\033[0m\]@localhost \[\033[1;34m\]\$_PS1_PATH\[\033[0m\] \[\$([ \$_PS1_EXIT -ne 0 ] && echo \"\033[31m\")\]\$\[\033[0m\] "' >> "$VOID_ROOT/initrc"
    # Simple prompt (uncomment below and comment above if you prefer full paths)
    # echo 'PS1="\[\033[1;32m\]\u\[\033[0m\]@localhost \[\033[1;34m\]\w\[\033[0m\] \$ "' >> "$VOID_ROOT/initrc"
fi


chmod +x "$VOID_ROOT/initrc"

# --prepare only sets up the environment; the caller serves the terminals
if [ "$FAILSAFE" != true ] && [ "$PREPARE" != true ]; then
    #everytime a terminal is started initrc will run
    "$PREFIX/axs" -c "bash --rcfile /initrc -i"
fi
