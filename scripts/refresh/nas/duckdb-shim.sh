#!/bin/sh
# Runs duckdb.real through Entware glibc 2.27 (QNAP system glibc 2.21 is too old).
# Uses the real Entware dir, not /opt: QNAP briefly disables Entware (~07:50
# license check) and removes the /opt symlink until the watchdog restores it.
DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
E=/share/CACHEDEV1_DATA/.qpkg/Entware
exec "$E/lib/ld-linux-x86-64.so.2" --library-path "$E/lib:/lib:/usr/lib" "$DIR/duckdb.real" "$@"
