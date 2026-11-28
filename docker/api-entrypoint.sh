#!/bin/sh
# Prepare the only paths QuackUI writes (/data/samples, /uploads), then drop root.
# The run user defaults to the owner of the data folder, so a private (0700) host folder works
# without configuration; QUACKUI_UID/QUACKUI_GID override it.
set -eu
DATA_DIR="${QUACKUI_DATA_DIR:-/data}"
UPLOADS_DIR="${QUACKUI_UPLOADS_DIR:-/uploads}"
SAMPLES_DIR="$DATA_DIR/samples"

fail() {
  echo "quackui: $*" >&2
  exit 1
}

if [ "$(id -u)" != "0" ]; then
  exec "$@"
fi

mkdir -p "$DATA_DIR" "$UPLOADS_DIR"
DATA_UID="$(stat -c %u "$DATA_DIR")"
DATA_GID="$(stat -c %g "$DATA_DIR")"
if [ -z "${QUACKUI_UID:-}" ]; then
  if [ "$DATA_UID" != "0" ]; then RUN_UID="$DATA_UID"; else RUN_UID=1000; fi
else
  RUN_UID="$QUACKUI_UID"
fi
if [ -z "${QUACKUI_GID:-}" ]; then
  if [ "$DATA_UID" != "0" ]; then RUN_GID="$DATA_GID"; else RUN_GID=1000; fi
else
  RUN_GID="$QUACKUI_GID"
fi
[ "$RUN_UID" != "0" ] || fail "refusing to run as root; set QUACKUI_UID to a non-root user"

# Never follow a symlink out of the data folder.
[ ! -L "$SAMPLES_DIR" ] || fail "$SAMPLES_DIR is a symbolic link; replace it with a real directory"
mkdir -p "$SAMPLES_DIR"
# Only these two directories change owner; nothing else under the data folder is touched.
chown -R -P "$RUN_UID:$RUN_GID" "$SAMPLES_DIR" "$UPLOADS_DIR"

if ! setpriv --reuid="$RUN_UID" --regid="$RUN_GID" --clear-groups -- \
  sh -c 'test -x "$1" && test -w "$2" && test -x "$2"' _ "$DATA_DIR" "$SAMPLES_DIR"; then
  fail "uid $RUN_UID cannot reach $SAMPLES_DIR (the data folder is owned by uid $DATA_UID and not traversable by others). Unset QUACKUI_UID/QUACKUI_GID to run as the folder's owner, set them to that owner, or chmod o+x the folder."
fi

exec setpriv --reuid="$RUN_UID" --regid="$RUN_GID" --clear-groups -- "$@"
