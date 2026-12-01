#!/bin/sh
# MongoDB requires the replica-set keyfile to be owned by the mongodb user with mode 400, which a
# Windows/macOS bind mount cannot provide. Copy it into the container with correct permissions,
# then hand over to the official entrypoint (which creates the root user on a fresh volume).
set -eu

SRC=/run/mongo-keyfile-src
DEST=/etc/mongo-keyfile

if [ ! -s "$SRC" ]; then
  echo "mongodb: keyfile missing. Run 'npm run env:init' first." >&2
  exit 1
fi

cp "$SRC" "$DEST"
chown mongodb:mongodb "$DEST"
chmod 400 "$DEST"

exec docker-entrypoint.sh mongod --replSet rs0 --keyFile "$DEST" --bind_ip_all --auth
