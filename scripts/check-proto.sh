#!/usr/bin/env bash
# Drift check for the vendored contracts with the engine.
#
# `proto/cgf.proto` and `proto/flowir.proto` here are COPIES. The canonical files
# live in the panopticode core repo; `proto/PROTO_VERSION` records the version or
# the commit they were taken from. When a checkout of that repo sits next to this
# one, diff them.
#
#   scripts/check-proto.sh                 # ../panopticode/proto
#   PC_PROTO_SRC=<folder> scripts/check-proto.sh
#
# Exit 0 = identical (or no sibling checkout to compare against), 1 = drift.
# A difference in comments only is drift too: copy the files again and record
# the new version.
set -euo pipefail
cd "$(dirname "$0")/.."

SRC=${PC_PROTO_SRC:-../panopticode/proto}
VERSION=$(cat proto/PROTO_VERSION)
STATUS=0

for NAME in cgf.proto flowir.proto; do
  if [ ! -f "$SRC/$NAME" ]; then
    echo "check-proto: no canonical proto at $SRC/$NAME — skipping (vendored copy is $VERSION)"
  elif diff -u "proto/$NAME" "$SRC/$NAME"; then
    echo "check-proto: OK — proto/$NAME matches $SRC/$NAME (vendored at $VERSION)"
  else
    echo "check-proto: DRIFT — proto/$NAME differs from $SRC/$NAME" >&2
    echo "  update the copy and write the new version into proto/PROTO_VERSION" >&2
    echo "  (a difference in comments only also counts)" >&2
    STATUS=1
  fi
done
exit $STATUS
