#!/bin/sh

unlink_recursive() {
    path="$1"

    # Try to recurse into it as a directory first
    for entry in "$path"/* "$path"/.[!.]* "$path"/..?*; do
        case "$entry" in
            *'*'*|*'?'*) continue ;;
        esac
        unlink_recursive "$entry"
    done 2>/dev/null

    unlink "$path" 2>/dev/null || :
}

for target in "$@"; do
    unlink_recursive "$target"
done

# This script replaces /usr/bin/rm. The real rm binary is preserved at
# /usr/libexec/acode-rm during installation so it can still remove the
# directories that unlink_recursive leaves behind.
REAL_RM=/usr/libexec/acode-rm
if [ ! -x "$REAL_RM" ]; then
    echo "rm: $REAL_RM is missing; cannot finish removing directories" >&2
    exit 1
fi

# Run the real rm, capture stderr, and filter out the "No such file or directory" message
err="$("$REAL_RM" "$@" 2>&1 >/dev/null)"

# Print only real errors
printf "%s\n" "$err" | grep -v "No such file or directory"
