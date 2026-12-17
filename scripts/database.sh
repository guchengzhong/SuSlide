#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
if [[ ! -f .env ]]; then
    node scripts/setup.mjs
fi
set -a
source .env
set +a
# Existing databases retain their role, volume, and container identity.
db=suslide
if [[ "$DATABASE_URL" == */mappt || "$DATABASE_URL" == */mappt\?* ]]; then
    db=mappt
fi
container="${db}-postgres"
if podman container exists "$container"; then
    podman start "$container" >/dev/null
else
    podman run -d --name "$container" --restart unless-stopped \
        --http-proxy=false -p 127.0.0.1:5433:5432 \
        -e POSTGRES_USER="$db" -e POSTGRES_DB="$db" -e POSTGRES_PASSWORD \
        -v "${container}-data:/var/lib/postgresql/data" \
        docker.io/library/postgres:17-alpine >/dev/null
fi
for ((attempt=0; attempt<30; attempt++)); do
    if podman exec "$container" pg_isready -U "$db" -d "$db" >/dev/null 2>&1; then
        printf 'PostgreSQL ready on 127.0.0.1:5433\n'
        exit 0
    fi
    sleep 1
done
printf 'PostgreSQL startup timed out; inspect: podman logs %s\n' "$container" >&2
exit 1
