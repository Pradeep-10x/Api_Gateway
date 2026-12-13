#!/usr/bin/env bash
set -euo pipefail

# Wait for Postgres to accept connections before running migrations.
if [ -n "${POSTGRES_HOST:-}" ]; then
  echo "Waiting for Postgres at $POSTGRES_HOST:${POSTGRES_PORT:-5432}..."
  deadline=$((SECONDS + ${POSTGRES_WAIT_SECONDS:-60}))
  until timeout 2 bash -c 'exec 3<>"/dev/tcp/$1/$2"' _ "$POSTGRES_HOST" "${POSTGRES_PORT:-5432}" 2>/dev/null; do
    if (( SECONDS >= deadline )); then
      echo "Postgres connection timed out." >&2
      exit 1
    fi
    sleep 1
  done
  echo "Postgres is up."
fi

if [ "${RUN_MIGRATIONS:-0}" = "1" ]; then
  ./node_modules/.bin/prisma migrate deploy
fi

exec "$@"
