#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
if [[ ! -f .env ]]; then
    node scripts/setup.mjs
fi
set -a
source .env
set +a
if podman container exists mappt-postgres; then
    podman start mappt-postgres >/dev/null
else
    podman run -d --name mappt-postgres --restart unless-stopped \
        --http-proxy=false -p 127.0.0.1:5433:5432 \
        -e POSTGRES_USER=mappt -e POSTGRES_DB=mappt -e POSTGRES_PASSWORD \
        -v mappt-postgres-data:/var/lib/postgresql/data \
        docker.io/library/postgres:17-alpine >/dev/null
fi
for ((attempt=0; attempt<30; attempt++)); do
    if podman exec mappt-postgres pg_isready -U mappt -d mappt >/dev/null 2>&1; then
        printf 'PostgreSQL ready on 127.0.0.1:5433\n'
        exit 0
    fi
    sleep 1
done
printf 'PostgreSQL startup timed out; inspect: podman logs mappt-postgres\n' >&2
exit 1
