[← Development](development.md) · [Back to README](../README.md)

# Deployment

Staging runs on the OVH server as a Docker Compose stack behind Angie. Deploys go only through GitHub Actions: a push to `main` runs CI and then deploys.

## Docker Image

`docker/Dockerfile` builds one image on `node:24-trixie-slim` for every role. The runtime image contains ffmpeg 7.x and the DejaVu fonts used by watermark and slideshow jobs. It installs dependencies with the locked pnpm version, compiles TypeScript, keeps only production dependencies and runs as the non-root `node` user. The `APP_VERSION` build argument becomes the version reported by `/healthz`.

| Command                            | Role                       |
| ---------------------------------- | -------------------------- |
| `node dist/apps/webhook-server.js` | Default; HTTP on port 3000 |
| `node dist/apps/worker.js`         | BullMQ worker              |
| `node dist/apps/migrate.js`        | One-shot migrations        |

## Compose Stack

`docker/compose.yml` (project `tg-autoposter`), run from the repository root:

```bash
docker compose -f docker/compose.yml --env-file .env up -d
```

| Service            | Details                                                                                                                                                                          |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `postgres`         | `postgres:17`, named volume, `pg_isready` healthcheck, no host port                                                                                                              |
| `redis`            | `redis:7-alpine` with AOF and `noeviction` (BullMQ requirement), named volume, no host port                                                                                      |
| `migrate`          | Builds the shared app image; runs once after Postgres is healthy; app services wait for it to succeed                                                                            |
| `webhook-server`   | `127.0.0.1:${HTTP_HOST_PORT:-3460}` → 3000, healthcheck on `/readyz`; mounts `media-data` at `/data/media` and the Local Bot API volume read-only at `/var/lib/telegram-bot-api` |
| `worker`           | Starts after `migrate` and a healthy Redis; mounts `media-data` at `/data/media` and the Local Bot API volume read-only at `/var/lib/telegram-bot-api`                           |
| `telegram-bot-api` | `aiogram/telegram-bot-api:10.5`, only with `--profile local-bot-api`; needs `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` from my.telegram.org                                       |

The named volume `media-data` is mounted at `/data/media` in `webhook-server` and `worker` for media temp files, link-preview images and the watermark cache. Both app services also mount `telegram-bot-api-data` read-only at `/var/lib/telegram-bot-api`, the same path the pinned Local Bot API container uses, so absolute `file_path` values resolve inside the app containers.

App services read `../.env` (relative to `docker/`; override with `APP_ENV_FILE`). Inside the stack, `DATABASE_URL` points to `postgres:5432` and `REDIS_URL` to `redis:6379`. Every service uses the `json-file` log driver capped at 10 MB × 5 files.

The app containers now also read `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` themselves (Local Bot API login and optional MTProto post views). They must be empty or valid: a placeholder such as `0` stops startup because the id fails validation. With `MTPROTO_SESSION` set, both other keys are required. The `/r/` click-redirect route is public, rate-limited to 60 requests per minute per IP and logged by Angie; only the 8-character code reaches the access log, never target urls.

## Staging on OVH

| Item             | Value                                                                                                                                                                                                          |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Directory        | `/home/ubuntu/apps/tools/tg-autoposter`                                                                                                                                                                        |
| Environment file | `.env` in that directory, mode 600; source of truth is `bb env-catalog` entry `TG_AUTOPOSTER_STAGING_ENV`                                                                                                      |
| Host port        | `127.0.0.1:3460`                                                                                                                                                                                               |
| Public URL       | `https://tg.vechkasov.ru` (DNS A record at REG.RU, points directly to OVH)                                                                                                                                     |
| Reverse proxy    | Angie site `/etc/angie/sites-available/tg.vechkasov.ru.conf`, template in `docker/angie/tg.vechkasov.ru.conf`                                                                                                  |
| TLS              | Angie built-in ACME client `le_tg_autoposter` (Let's Encrypt), renewed by Angie                                                                                                                                |
| Runner           | Repo-scoped self-hosted runner `ovh-linux` (labels `ovh-linux`, `tg-autoposter`), user `ubuntu`, service `actions.runner.VKirill-tg-autoposter.ovh-linux` in `/home/ubuntu/tools/actions-runner-tg-autoposter` |

The Angie site keeps `/webhook/` requests out of the access log because their paths carry per-bot secrets. After editing the site, validate with `sudo angie -t` before `sudo systemctl reload angie`.

Staging runs without `BOT_TOKEN` until the production split (Task 59): the webhook server logs WARN `primary bot disabled: BOT_TOKEN not set`, serves `/healthz` and `/readyz`, and runs no bots.

To restore a lost `.env`, write the value of `TG_AUTOPOSTER_STAGING_ENV` to `/home/ubuntu/apps/tools/tg-autoposter/.env` with mode 600. Never print it.

## CI/CD Pipeline

| Workflow                       | Trigger                             | Runs on                       | Steps                                                                                                                                                 |
| ------------------------------ | ----------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.github/workflows/ci.yml`     | pull request, push, `workflow_call` | GitHub-hosted `ubuntu-latest` | install, lint, typecheck, format check, unit tests, integration tests with Postgres and Redis service containers; Docker build and Compose validation |
| `.github/workflows/deploy.yml` | push to `main`, manual dispatch     | CI, then the OVH runner       | `deploy/deploy.sh` with `APP_VERSION` set to the commit SHA                                                                                           |

CI never runs on the self-hosted runner, so fork pull requests cannot reach OVH. The deploy job runs only for `main` of this repository, one deploy at a time. Branch protection on `main` requires both CI jobs; workflows from outside contributors need approval; the default `GITHUB_TOKEN` is read-only.

## Deploy Flow and Rollback

`deploy/deploy.sh` prints a timestamped line per step:

1. Sync the checkout into the deploy directory (`.env` and `.deployed-version` are kept).
2. Tag the running image `tg-autoposter-app:latest` as `:previous`.
3. Build the new image with `APP_VERSION=<sha>`.
4. `docker compose up -d`; `migrate` runs before the app services.
5. Wait up to `READY_TIMEOUT_S` (60 s) for `http://127.0.0.1:<HTTP_HOST_PORT>/readyz`.
6. Fetch `$PUBLIC_URL/healthz` and compare `version` with the SHA.
7. On success, record the SHA in `.deployed-version`.

The script reads these variables:

| Variable          | Default                                 | Set by                        | Purpose                                                                                                           |
| ----------------- | --------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `APP_VERSION`     | none, required                          | `deploy.yml` (`github.sha`)   | Version baked into the image and expected from `/healthz`                                                         |
| `DEPLOY_DIR`      | `/home/ubuntu/apps/tools/tg-autoposter` | `deploy.yml`                  | Directory the checkout is synced into; holds `.env` and `.deployed-version`                                       |
| `PUBLIC_URL`      | `https://tg.vechkasov.ru`               | `deploy.yml`                  | Base URL for the public `/healthz` version check through Angie                                                    |
| `READY_TIMEOUT_S` | `60`                                    | default only                  | Seconds to wait for the local `/readyz` before rolling back                                                       |
| `HTTP_HOST_PORT`  | `3460`                                  | `.env` in `DEPLOY_DIR`        | Host port of the local `/readyz` check; same value Compose publishes on `127.0.0.1`                               |
| `IMAGE_TAG`       | `latest`                                | the script, passed to Compose | Tag of `tg-autoposter-app` used by every service in `docker/compose.yml`; rollback retags `:previous` as this tag |

If any step from the build on fails, the script prints the last 100 log lines of the stack, retags `:previous` as `:latest`, starts it again with the previous version and fails the job. Migrations are not reverted, so keep them backward compatible with the previous release.

Manual redeploy: run the **Deploy** workflow from the Actions tab on `main`.

## Monitoring

- `GET /healthz` — liveness and the deployed version
- `GET /readyz` — Postgres and Redis reachability; the container healthcheck uses it
- `docker compose -p tg-autoposter -f docker/compose.yml --env-file .env logs -f` in the deploy directory

## See Also

- [Development](development.md) — environment variables, logging and tests
- [README](../README.md) — quick start and health endpoints
