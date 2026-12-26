#!/bin/sh
set -eu
mcli alias set store http://minio:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null
mcli mb --ignore-existing "store/$S3_BUCKET"

# Rendered artifacts can always be rebuilt, so they expire. Uploads live under projects/ and stay.
# Workers notice a missing object, drop its node_cache row and render the node again.
mcli ilm rule rm --all --force "store/$S3_BUCKET" >/dev/null 2>&1 || true
mcli ilm rule add --prefix artifacts/ --expire-days "$CACHE_TTL_DAYS" "store/$S3_BUCKET"
# Archives of Remotion projects that were sent but never turned into a node.
mcli ilm rule add --prefix remotion/uploads/ --expire-days 1 "store/$S3_BUCKET"
