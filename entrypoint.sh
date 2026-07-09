#!/usr/bin/env bash
set -e

# Wait for Postgres to accept connections before running migrations.
if [ -n "$POSTGRES_HOST" ]; then
  echo "Waiting for Postgres at $POSTGRES_HOST:${POSTGRES_PORT:-5432}..."
  until (echo > "/dev/tcp/$POSTGRES_HOST/${POSTGRES_PORT:-5432}") 2>/dev/null; do
    sleep 1
  done
  echo "Postgres is up."
fi

if [ "$RUN_MIGRATIONS" = "1" ]; then
  npx prisma migrate deploy
fi

exec "$@"
