[← Development](development.md) · [Back to README](../README.md) · [Self-hosting →](self-hosting.md)

# Deployment

Production and staging run on the same OVH server as two independent Docker Compose stacks behind Angie. They use different directories, Compose projects, images, ports, volumes and environment files. Deploys go only through GitHub Actions. The one-time cut-over runbook later in this document moved the live server into this state before the v1 release; keep it for rebuilding the server from scratch.

## Docker Image

`docker/Dockerfile` builds one image on `node:24-trixie-slim` for every role. The runtime image contains ffmpeg 7.x and the DejaVu fonts used by watermark and slideshow jobs. It installs dependencies with the locked pnpm version, compiles TypeScript, keeps only production dependencies and runs as the non-root `node` user. The `APP_VERSION` build argument becomes the version reported by `/healthz`.

| Command                            | Role                       |
| ---------------------------------- | -------------------------- |
| `node dist/apps/webhook-server.js` | Default; HTTP on port 3000 |
| `node dist/apps/worker.js`         | BullMQ worker              |
| `node dist/apps/migrate.js`        | One-shot migrations        |

## Compose Stack

`docker/compose.yml` is shared by both environments. The deploy script always passes `-p <COMPOSE_PROJECT>`, so the `name:` in the file is only a fallback for manual local use:

```bash
docker compose -p tg-autoposter -f docker/compose.yml --env-file .env up -d
```

| Service            | Details                                                                                                                                                                          |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `postgres`         | `postgres:17`, named volume, `pg_isready` healthcheck, no host port                                                                                                              |
| `redis`            | `redis:7-alpine` with AOF and `noeviction` (BullMQ requirement), named volume, no host port                                                                                      |
| `migrate`          | Builds the shared app image; runs once after Postgres is healthy; app services wait for it to succeed                                                                            |
| `webhook-server`   | `127.0.0.1:${HTTP_HOST_PORT:-3460}` → 3000, healthcheck on `/readyz`; mounts `media-data` at `/data/media` and the Local Bot API volume read-only at `/var/lib/telegram-bot-api` |
| `worker`           | Starts after `migrate` and a healthy Redis; mounts `media-data` at `/data/media` and the Local Bot API volume read-only at `/var/lib/telegram-bot-api`                           |
| `telegram-bot-api` | `aiogram/telegram-bot-api:10.5`, only with `--profile local-bot-api`; needs `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` from my.telegram.org                                       |

The image name is `${IMAGE_NAME:-tg-autoposter-app}:${IMAGE_TAG:-latest}`. Production uses `tg-autoposter-app`; staging uses `tg-autoposter-staging-app`, so one stack never retags or replaces the other stack's image. Compose project names also prefix every container, network and volume, which keeps the two databases and Redis instances separate.

The named volume `media-data` is mounted at `/data/media` in `webhook-server` and `worker` for media temp files, link-preview images and the watermark cache. Both app services also mount `telegram-bot-api-data` read-only at `/var/lib/telegram-bot-api`, the same path the pinned Local Bot API container uses, so absolute `file_path` values resolve inside the app containers.

App services read `../.env` (relative to `docker/`; override with `APP_ENV_FILE`). Inside the stack, `DATABASE_URL` points to `postgres:5432` and `REDIS_URL` to `redis:6379`. Every service uses the `json-file` log driver capped at 10 MB × 5 files.

The app containers now also read `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` themselves (Local Bot API login and optional MTProto post views). They must be empty or valid: a placeholder such as `0` stops startup because the id fails validation. With `MTPROTO_SESSION` set, both other keys are required. The `/r/` click-redirect route is public, rate-limited to 60 requests per minute per IP and logged by Angie; only the 8-character code reaches the access log, never target urls.

## Environments

| Environment | Directory                                       | Compose project         | Host port | Public URL                      | Angie site                   | env-catalog entry              | Trigger                                     |
| ----------- | ----------------------------------------------- | ----------------------- | --------- | ------------------------------- | ---------------------------- | ------------------------------ | ------------------------------------------- |
| staging     | `/home/ubuntu/apps/tools/tg-autoposter-staging` | `tg-autoposter-staging` | 3461      | `https://stage.tg.vechkasov.ru` | `stage.tg.vechkasov.ru.conf` | `TG_AUTOPOSTER_STAGING_ENV`    | push to `main` or manual `staging`          |
| production  | `/home/ubuntu/apps/tools/tg-autoposter`         | `tg-autoposter`         | 3460      | `https://tg.vechkasov.ru`       | `tg.vechkasov.ru.conf`       | `TG_AUTOPOSTER_PRODUCTION_ENV` | manual `production` on `main` or a `v*` tag |

Both environment files live in their deploy directory with mode 600. Never print them. To restore a lost file, write the matching env-catalog entry to that path with mode 600.

Staging never gets `BOT_TOKEN`: the webhook server logs WARN `primary bot disabled: BOT_TOKEN not set`, serves `/healthz` and `/readyz`, and runs no bots, so it can never take over the production bot's webhook. Production uses the owner bot token, `HOSTED_MODE=true` and `UPDATES_MODE=webhook`.

Webhook intake capacity is controlled by two optional keys in the environment files:

| Variable                    | Default | Purpose                                                                                                                                   |
| --------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `WEBHOOK_UPDATE_PROCESSING` | `queue` | `queue` only accepts updates in `webhook-server` and processes them in `worker`; `inline` is the legacy single-process path for debugging |
| `WEBHOOK_DATABASE_POOL_MAX` | `10`    | PostgreSQL connections of the webhook process. Raise it for high webhook concurrency; workers keep their own smaller pools                |

Both Angie sites keep `/webhook/` requests out of the access log because their paths carry per-bot secrets. TLS uses Angie's built-in ACME client: `le_tg_autoposter` for production and `le_tg_autoposter_stage` for staging. After editing a site, validate with `sudo angie -t` before `sudo systemctl reload angie`.

The repo-scoped self-hosted runner `ovh-linux` (labels `ovh-linux`, `tg-autoposter`) runs as user `ubuntu` from `/home/ubuntu/tools/actions-runner-tg-autoposter`.

## CI/CD Pipeline

| Workflow / job                       | Trigger                                                                     | Runs on                       | Steps                                                                                                                                                 |
| ------------------------------------ | --------------------------------------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.github/workflows/ci.yml`           | pull request, push, `workflow_call`                                         | GitHub-hosted `ubuntu-latest` | install, lint, typecheck, format check, unit tests, integration tests with Postgres and Redis service containers; Docker build and Compose validation |
| `deploy.yml` job `deploy-staging`    | push to `main` or manual dispatch with environment `staging`                | CI, then the OVH runner       | `deploy/deploy.sh` with the staging directory, project, port, URL and image                                                                           |
| `deploy.yml` job `deploy-production` | manual dispatch with environment `production` on `main`, or a `v*` tag push | CI, then the OVH runner       | `deploy/deploy.sh` with the production directory, project, port, URL and image                                                                        |
| `.github/workflows/release.yml`      | `v*` tag push                                                               | GitHub-hosted `ubuntu-latest` | CI, then build and publish the multi-arch self-hosting image to GHCR                                                                                  |

CI never runs on the self-hosted runner, so fork pull requests cannot reach OVH. Deploy jobs run only for this repository, one deploy at a time. Branch protection on `main` requires CI; workflows from outside contributors need approval; the default `GITHUB_TOKEN` is read-only. The GitHub `production` environment allows deployments only from `main` and `v*` tags.

A `v*` tag starts both `release.yml` and the production deploy job. This is intentional: the first workflow publishes the self-hosting image, while the second updates the owner's hosted instance.

## Deploy Flow and Rollback

`deploy/deploy.sh` prints a timestamped line per step. Its first line includes the version, deploy directory, Compose project and resolved host port.

1. Sync the checkout into the deploy directory (`.env` and `.deployed-version` are kept).
2. Tag the running image `$IMAGE_NAME:latest` as `:previous`.
3. Build the new image with `APP_VERSION=<sha>`.
4. `docker compose -p <COMPOSE_PROJECT> up -d`; `migrate` runs before the app services.
5. Wait up to `READY_TIMEOUT_S` (60 s) for `http://127.0.0.1:<HTTP_HOST_PORT>/readyz`.
6. Fetch `$PUBLIC_URL/healthz` and compare `version` with the SHA.
7. On success, record the SHA in `.deployed-version`.

The script reads these variables:

| Variable          | Default                                 | Set by                               | Purpose                                                                                                   |
| ----------------- | --------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `APP_VERSION`     | none, required                          | `deploy.yml` (`github.sha`)          | Version baked into the image and expected from `/healthz`                                                 |
| `DEPLOY_DIR`      | `/home/ubuntu/apps/tools/tg-autoposter` | `deploy.yml`                         | Directory the checkout is synced into; holds `.env` and `.deployed-version`                               |
| `PUBLIC_URL`      | `https://tg.vechkasov.ru`               | `deploy.yml`                         | Base URL for the public `/healthz` version check through Angie                                            |
| `READY_TIMEOUT_S` | `60`                                    | default only                         | Seconds to wait for the local `/readyz` before rolling back                                               |
| `COMPOSE_PROJECT` | `tg-autoposter`                         | `deploy.yml`                         | Compose project name; keeps containers, networks and volumes separate                                     |
| `HTTP_HOST_PORT`  | `.env` value, else `3460`               | `deploy.yml`, falling back to `.env` | Host port of the local `/readyz` check; exported before Compose so the same port is published             |
| `IMAGE_NAME`      | `<COMPOSE_PROJECT>-app`                 | default only                         | Image repository used by every service in `docker/compose.yml`; keeps staging and production images apart |
| `IMAGE_TAG`       | `latest`                                | the script, passed to Compose        | Tag used by every service; rollback retags `:previous` as this tag                                        |

If any step from the build on fails, the script prints the last 100 log lines of the stack, retags `:previous` as `:latest`, starts it again with the previous version and fails the job. Migrations are not reverted, so keep them backward compatible with the previous release.

Manual deploy: run the **Deploy** workflow from the Actions tab on `main` and choose `staging` or `production`. The default is `staging`.

## Production cut-over

> [!WARNING]
> This is the one-time release runbook for the coordinator. Do not run it during normal development or as part of application deploys. Run the steps in order from the repository checkout on the Mac mini. Stop at the first failed check. Never print `.env` files, tokens, passwords or keys; the commands below copy them between protected files and shell variables without writing values to the terminal.

Each step has a read-only check, the mutation (when any), verification and rollback. Steps marked read-only change nothing, so their rollback is "none".

### 1. Inspect the live server

Read-only check:

```bash
ssh ovh 'docker ps --format "{{.Names}} {{.Ports}}"'
ssh ovh 'ss -ltn'
ssh ovh 'ls /etc/angie/sites-enabled'
```

Expected: `/home/ubuntu/apps/tools/tg-autoposter` is the existing stack, nothing listens on `3461`, and there is no enabled `stage.tg.vechkasov.ru` site yet. If `3461` is occupied or the staging site already exists, stop and resolve the conflict first. Rollback: none; this step is read-only.

### 2. Confirm that the current database has no user data

Read-only check:

```bash
printf "select count(*) from information_schema.tables where table_schema = 'public';\n" | ssh ovh 'cd /home/ubuntu/apps/tools/tg-autoposter && docker compose -p tg-autoposter -f docker/compose.yml --env-file .env exec -T postgres sh -c "psql -At -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\""'
```

Expected: `0`. Foundation creates no tables in schema `public`; the Drizzle journal lives in schema `drizzle`. A non-zero result can mean user data: stop and ask the owner before continuing. Rollback: none; this step is read-only.

### 3. Create the staging DNS record

Read-only check:

```bash
dig +short stage.tg.vechkasov.ru @8.8.8.8
```

If the answer is already `54.37.129.153`, skip the mutation. Otherwise load the REG.RU login into shell variables without printing it:

```bash
regru_api="$(bb env-catalog get REGRU_API --raw --purpose 'tg-autoposter staging DNS')"
U="$(jq -r '.username // .access.username // empty' <<< "$regru_api")"
P="$(jq -r '.password // .access.password // empty' <<< "$regru_api")"
[[ -n "$U" && -n "$P" ]] || { printf '%s\n' 'REGRU_API username/password unavailable' >&2; exit 1; }
```

Mutation:

```bash
curl -fsS https://api.reg.ru/api/regru2/zone/add_alias \
  --data-urlencode "username=$U" \
  --data-urlencode "password=$P" \
  --data-urlencode 'input_format=json' \
  --data-urlencode 'input_data={"domains":[{"dname":"vechkasov.ru"}],"subdomain":"stage.tg","ipaddr":"54.37.129.153","output_content_type":"plain"}'
unset regru_api U P
```

Success means the answer contains `"result":"success"` and the domain answer has no `error_code`. On any error — for example the domain is in another REG.RU account or API access is not allowed for the server IP — this is a blocking step: ask the owner to add the A record `stage.tg` → `54.37.129.153` at REG.RU and wait for confirmation.

Verification:

```bash
dig +short stage.tg.vechkasov.ru @8.8.8.8
```

Expected: `54.37.129.153`. Rollback: delete the `stage.tg` A record at REG.RU, then repeat the `dig` check until it no longer returns that address.

### 4. Install the staging Angie site

Read-only checks: DNS must pass step 3, the template must be the repository version, and the site must not already be enabled:

```bash
test -f docker/angie/stage.tg.vechkasov.ru.conf
ssh ovh 'test ! -e /etc/angie/sites-enabled/stage.tg.vechkasov.ru.conf'
```

Mutation:

```bash
ssh ovh 'sudo tee /etc/angie/sites-available/stage.tg.vechkasov.ru.conf > /dev/null' < docker/angie/stage.tg.vechkasov.ru.conf
ssh ovh 'sudo ln -sf /etc/angie/sites-available/stage.tg.vechkasov.ru.conf /etc/angie/sites-enabled/'
ssh ovh 'sudo angie -t'
ssh ovh 'sudo systemctl reload angie'
```

`sudo angie -t` must print `syntax is ok`; if it does not, do not reload. Verification waits up to two minutes for Angie ACME issuance. Because no backend is running yet, a valid HTTPS answer is `502`:

```bash
for attempt in {1..12}; do
  code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 10 https://stage.tg.vechkasov.ru/healthz || true)"
  [[ "$code" == "502" ]] && break
  sleep 10
done
printf 'stage HTTP status: %s\n' "$code"
[[ "$code" == "502" ]]
```

Rollback: disable the new site and reload Angie; the copy in `sites-available` can stay for audit because it is not enabled:

```bash
ssh ovh 'sudo unlink /etc/angie/sites-enabled/stage.tg.vechkasov.ru.conf 2>/dev/null || true'
ssh ovh 'sudo angie -t && sudo systemctl reload angie'
```

### 5. Get the owner's numeric Telegram id

Read-only check: search the available MCP tools for a Telegram user tool (`ToolSearch` query `telegram get_me`) and call its "who am I" method. If no such tool exists, this is a blocking step: ask the owner for their numeric Telegram id (they can get it from `@userinfobot`) and wait. Store the digits in the shell variable `OWNER_TELEGRAM_ID`; never commit them. Rollback: none; this step is read-only.

### 6. Build and store the two environment files

Read-only checks: the current production `.env` exists with mode 600 and the scratch parent is private:

```bash
ssh ovh 'stat -c "%a" /home/ubuntu/apps/tools/tg-autoposter/.env'
umask 077
mkdir -p "$BB_THREAD_STORAGE/tgap-env"
cd "$BB_THREAD_STORAGE/tgap-env"
```

Copy the current production file locally and keep an untouched rollback copy. The output is redirected, not printed:

```bash
ssh ovh 'cat /home/ubuntu/apps/tools/tg-autoposter/.env' > prod.previous.env
cp prod.previous.env prod.env
```

Define this helper once. It edits keys without echoing values:

```bash
set_env_key() {
  local file="$1" key="$2" value="$3"
  ENV_FILE="$file" ENV_KEY="$key" ENV_VALUE="$value" python3 - <<'PY'
from pathlib import Path
import os

path = Path(os.environ["ENV_FILE"])
key = os.environ["ENV_KEY"]
value = os.environ["ENV_VALUE"]
lines = path.read_text().splitlines()
prefix = key + "="
replacement = prefix + value
lines = [replacement if line.startswith(prefix) else line for line in lines]
if not any(line.startswith(prefix) for line in lines):
    lines.append(replacement)
path.write_text("\n".join(lines) + "\n")
PY
}
```

Build the production file. Keep the existing database user and database name, rotate the database password, and read secrets straight into shell variables:

```bash
pg_user="$(sed -n 's/^POSTGRES_USER=//p' prod.previous.env | tail -n 1)"
pg_db="$(sed -n 's/^POSTGRES_DB=//p' prod.previous.env | tail -n 1)"
[[ -n "$pg_user" && -n "$pg_db" ]] || { printf '%s\n' 'POSTGRES_USER or POSTGRES_DB missing in production .env' >&2; exit 1; }
pg_password="$(openssl rand -hex 24)"
encryption_key="$(openssl rand -base64 32)"
bot_token="$(bb env-catalog get TG_AUTOPOSTER_OWNER_BOT_TOKEN --raw --purpose 'tg-autoposter production env')"
llm_api_key="$(bb env-catalog get DEEPSEEK_API_KEY --raw --purpose 'tg-autoposter production env')"
[[ "${OWNER_TELEGRAM_ID:-}" =~ ^[0-9]+$ ]] || { printf '%s\n' 'OWNER_TELEGRAM_ID is missing or not numeric' >&2; exit 1; }
[[ "$bot_token" =~ ^[0-9]+:[A-Za-z0-9_-]{30,}$ ]] || { printf '%s\n' 'TG_AUTOPOSTER_OWNER_BOT_TOKEN is missing or malformed' >&2; exit 1; }
[[ -n "$llm_api_key" ]] || { printf '%s\n' 'DEEPSEEK_API_KEY is missing' >&2; exit 1; }

set_env_key prod.env POSTGRES_PASSWORD "$pg_password"
set_env_key prod.env DATABASE_URL "postgres://${pg_user}:${pg_password}@postgres:5432/${pg_db}"
set_env_key prod.env REDIS_URL "redis://redis:6379"
set_env_key prod.env ENCRYPTION_KEY "$encryption_key"
set_env_key prod.env BOT_TOKEN "$bot_token"
set_env_key prod.env ADMIN_TELEGRAM_IDS "$OWNER_TELEGRAM_ID"
set_env_key prod.env HOSTED_MODE true
set_env_key prod.env UPDATES_MODE webhook
set_env_key prod.env PUBLIC_BASE_URL "https://tg.vechkasov.ru"
set_env_key prod.env LLM_API_KEY "$llm_api_key"
set_env_key prod.env LOG_LEVEL info
set_env_key prod.env HTTP_HOST_PORT 3460
```

Build the staging file without `BOT_TOKEN`:

```bash
staging_pg_password="$(openssl rand -hex 24)"
staging_encryption_key="$(openssl rand -base64 32)"
: > staging.env
set_env_key staging.env POSTGRES_USER tg_autoposter
set_env_key staging.env POSTGRES_DB tg_autoposter
set_env_key staging.env POSTGRES_PASSWORD "$staging_pg_password"
set_env_key staging.env DATABASE_URL "postgres://tg_autoposter:${staging_pg_password}@postgres:5432/tg_autoposter"
set_env_key staging.env REDIS_URL "redis://redis:6379"
set_env_key staging.env ENCRYPTION_KEY "$staging_encryption_key"
set_env_key staging.env HTTP_HOST_PORT 3461
set_env_key staging.env PUBLIC_BASE_URL "https://stage.tg.vechkasov.ru"
set_env_key staging.env HOSTED_MODE false
set_env_key staging.env UPDATES_MODE auto
set_env_key staging.env LOG_LEVEL debug
```

Verify presence and absence by counts only, never content:

```bash
for key in POSTGRES_USER POSTGRES_DB POSTGRES_PASSWORD DATABASE_URL REDIS_URL ENCRYPTION_KEY BOT_TOKEN ADMIN_TELEGRAM_IDS HOSTED_MODE UPDATES_MODE PUBLIC_BASE_URL LLM_API_KEY LOG_LEVEL HTTP_HOST_PORT; do
  [[ "$(grep -c "^${key}=" prod.env)" == "1" ]] || { printf 'missing or duplicate production key: %s\n' "$key" >&2; exit 1; }
done
for key in POSTGRES_USER POSTGRES_DB POSTGRES_PASSWORD DATABASE_URL REDIS_URL ENCRYPTION_KEY HTTP_HOST_PORT PUBLIC_BASE_URL HOSTED_MODE UPDATES_MODE LOG_LEVEL; do
  [[ "$(grep -c "^${key}=" staging.env)" == "1" ]] || { printf 'missing or duplicate staging key: %s\n' "$key" >&2; exit 1; }
done
[[ "$(grep -c '^BOT_TOKEN=' staging.env)" == "0" ]]
```

Before overwriting catalog entries, back up the current values into the same protected directory when they exist:

```bash
bb env-catalog get TG_AUTOPOSTER_STAGING_ENV --raw --purpose 'backup before tg-autoposter cut-over' > staging-catalog.previous 2>/dev/null || true
bb env-catalog get TG_AUTOPOSTER_PRODUCTION_ENV --raw --purpose 'backup before tg-autoposter cut-over' > production-catalog.previous 2>/dev/null || true
```

Mutation — save the new files in the catalog:

```bash
bb env-catalog set TG_AUTOPOSTER_PRODUCTION_ENV "$(cat prod.env)" --desc "tg-autoposter production .env for OVH /home/ubuntu/apps/tools/tg-autoposter/.env" --service "OVH tg-autoposter"
bb env-catalog set TG_AUTOPOSTER_STAGING_ENV "$(cat staging.env)" --desc "tg-autoposter staging .env for OVH /home/ubuntu/apps/tools/tg-autoposter-staging/.env" --service "OVH tg-autoposter"
```

Rollback when the server has not been changed yet: if a backup file is non-empty, write it back to the same catalog entry; if it is empty because the entry did not exist, delete only the newly created entry after owner confirmation. Then move `$BB_THREAD_STORAGE/tgap-env` to Trash. No server rollback is needed because this step changes only local files and catalog entries.

### 7. Install the environment files on OVH and rotate the production database password

Read-only checks before touching the server: staging port 3461 is still free, local files pass the count checks above, and the current production application answers locally:

```bash
ssh ovh 'ss -ltn'
ssh ovh 'curl -fsS http://127.0.0.1:3460/readyz' | jq -r '.status'
```

Expected readiness status: `ok`. Write the new staging file and verify mode plus the absence of `BOT_TOKEN` by counts only:

```bash
ssh ovh 'mkdir -p /home/ubuntu/apps/tools/tg-autoposter-staging && umask 077 && cat > /home/ubuntu/apps/tools/tg-autoposter-staging/.env && chmod 600 /home/ubuntu/apps/tools/tg-autoposter-staging/.env' < staging.env
ssh ovh 'stat -c "%a" /home/ubuntu/apps/tools/tg-autoposter-staging/.env'
ssh ovh 'grep -c "^BOT_TOKEN=" /home/ubuntu/apps/tools/tg-autoposter-staging/.env'
```

Expected: `600`, then `0`. Staging rollback before its first deploy: stop; the bot-less file can simply be overwritten with the corrected catalog value. If the cut-over is abandoned, delete the new staging `.env` and empty directory only after owner confirmation.

Now rotate the production Postgres password in the running container. Do not write the production `.env` when this command fails:

```bash
printf "ALTER ROLE %s WITH PASSWORD '%s';\n" "$pg_user" "$pg_password" | ssh ovh 'cd /home/ubuntu/apps/tools/tg-autoposter && docker compose -p tg-autoposter -f docker/compose.yml --env-file .env exec -T postgres sh -c "psql -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\""'
```

After successful rotation, write the production file, recreate the app containers and check readiness:

```bash
ssh ovh 'umask 077 && cat > /home/ubuntu/apps/tools/tg-autoposter/.env && chmod 600 /home/ubuntu/apps/tools/tg-autoposter/.env' < prod.env
ssh ovh 'cd /home/ubuntu/apps/tools/tg-autoposter && docker compose -p tg-autoposter -f docker/compose.yml --env-file .env up -d --no-build --force-recreate webhook-server worker'
ssh ovh 'curl -fsS http://127.0.0.1:3460/readyz' | jq -r '.status'
```

Expected readiness status: `ok`. If rotation succeeded but writing the file, recreating containers or readiness fails, roll back both the password and the file. Extract the old password without printing it, rotate back, restore the untouched copy and recreate again:

```bash
old_pg_password="$(sed -n 's/^POSTGRES_PASSWORD=//p' prod.previous.env | tail -n 1)"
printf "ALTER ROLE %s WITH PASSWORD '%s';\n" "$pg_user" "$old_pg_password" | ssh ovh 'cd /home/ubuntu/apps/tools/tg-autoposter && docker compose -p tg-autoposter -f docker/compose.yml --env-file .env exec -T postgres sh -c "psql -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\""'
ssh ovh 'umask 077 && cat > /home/ubuntu/apps/tools/tg-autoposter/.env && chmod 600 /home/ubuntu/apps/tools/tg-autoposter/.env' < prod.previous.env
ssh ovh 'cd /home/ubuntu/apps/tools/tg-autoposter && docker compose -p tg-autoposter -f docker/compose.yml --env-file .env up -d --no-build --force-recreate webhook-server worker'
ssh ovh 'curl -fsS http://127.0.0.1:3460/readyz' | jq -r '.status'
```

When readiness is `ok` after either the main path or rollback, move the local secret scratch directory to Trash:

```bash
cd - > /dev/null
/usr/bin/trash "$BB_THREAD_STORAGE/tgap-env"
unset pg_user pg_db pg_password old_pg_password encryption_key bot_token llm_api_key staging_pg_password staging_encryption_key OWNER_TELEGRAM_ID
```

### 8. Create the GitHub production environment policy

Read-only checks:

```bash
gh api repos/VKirill/tg-autoposter/environments/staging --jq '{name: .name, policy: .deployment_branch_policy}'
gh api repos/VKirill/tg-autoposter/environments/staging/deployment-branch-policies --jq '.branch_policies[]? | [.name, .type] | @tsv' 2>/dev/null || true
gh api repos/VKirill/tg-autoposter/environments/production --jq '{name: .name, policy: .deployment_branch_policy}' 2>/dev/null || true
```

Confirm that `staging` allows `main`: either custom policies are off, or the policy list contains `main` as a branch. Then create or update `production` and its custom branch policies:

```bash
gh api -X PUT repos/VKirill/tg-autoposter/environments/production --input - <<'JSON'
{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}
JSON
gh api -X POST repos/VKirill/tg-autoposter/environments/production/deployment-branch-policies -f name=main -f type=branch
gh api -X POST repos/VKirill/tg-autoposter/environments/production/deployment-branch-policies -f name='v*' -f type=tag
```

Verification:

```bash
gh api repos/VKirill/tg-autoposter/environments/production --jq .name
gh api repos/VKirill/tg-autoposter/environments/production/deployment-branch-policies --jq '.branch_policies[] | [.name, .type] | @tsv'
```

Expected: `production`, then policies for `main` as a branch and `v*` as a tag. Rollback when the environment did not exist before: list the new policy ids, delete them, then delete the empty environment after owner confirmation:

```bash
gh api repos/VKirill/tg-autoposter/environments/production/deployment-branch-policies --jq '.branch_policies[].id'
gh api -X DELETE repos/VKirill/tg-autoposter/environments/production/deployment-branch-policies/<id>
gh api -X DELETE repos/VKirill/tg-autoposter/environments/production
```

If the environment existed before, restore its previous policy instead of deleting it.

### 9. Record the primary bot webhook state

Read-only check. Keep the token in a shell variable and print only the two derived fields:

```bash
bot_token="$(bb env-catalog get TG_AUTOPOSTER_OWNER_BOT_TOKEN --raw --purpose 'tg-autoposter primary bot webhook state')"
curl -fsS "https://api.telegram.org/bot${bot_token}/getWebhookInfo" | jq '{url_set: (.result.url != ""), pending: .result.pending_update_count}'
unset bot_token
```

Record whether another webhook is set and how many updates are pending. `ensurePrimaryBot` replaces the webhook at the first production start. Rollback: none; this step is read-only.

### 10. Final cut-over verification

Run these read-only checks after the previous steps and before allowing the first release deploy:

```bash
dig +short stage.tg.vechkasov.ru @8.8.8.8
ssh ovh 'stat -c "%a" /home/ubuntu/apps/tools/tg-autoposter/.env /home/ubuntu/apps/tools/tg-autoposter-staging/.env'
ssh ovh 'grep -c "^BOT_TOKEN=" /home/ubuntu/apps/tools/tg-autoposter-staging/.env'
ssh ovh 'curl -fsS http://127.0.0.1:3460/readyz'
gh api repos/VKirill/tg-autoposter/environments/production --jq .name
```

Expected, in order: `54.37.129.153`; `600` twice; `0`; `"status":"ok"` in the readiness JSON; `production`. After the first successful deploys, `https://stage.tg.vechkasov.ru/healthz` and `https://tg.vechkasov.ru/healthz` must both return the deployed release SHA in `version`.

## Monitoring

- `GET /healthz` — liveness and the deployed version
- `GET /readyz` — Postgres and Redis reachability; the container healthcheck uses it
- Production logs: `docker compose -p tg-autoposter -f docker/compose.yml --env-file .env logs -f` in `/home/ubuntu/apps/tools/tg-autoposter`
- Staging logs: `docker compose -p tg-autoposter-staging -f docker/compose.yml --env-file .env logs -f` in `/home/ubuntu/apps/tools/tg-autoposter-staging`

## See Also

- [Development](development.md) — environment variables, logging and tests
- [README](../README.md) — quick start and health endpoints
