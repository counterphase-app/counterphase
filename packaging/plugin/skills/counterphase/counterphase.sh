#!/bin/sh
# The same as counterphase.sh two folders up, because agents look for a script beside SKILL.md.
exec /bin/sh "$(dirname -- "$0")/../../counterphase.sh" "$@"
