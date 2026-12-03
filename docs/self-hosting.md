[← Deployment](deployment.md) · [Back to README](../README.md) · [User guide →](user-guide.md)

# Self-hosting

Run your own TG Autoposter instance from the published Docker image. A domain is optional: without one the bot uses long polling, so the server only needs outbound access to Telegram.

## Requirements

- Linux on x86-64 or ARM64
- Docker Engine with Compose v2 (`docker compose version`)
- About 1 vCPU, 1 GB RAM and a few GB of disk space
- A Telegram bot token from [@BotFather](https://t.me/BotFather)
- Optional for automatic HTTPS: a domain whose DNS A record points to the server

## Install in 5 minutes

```bash
mkdir tg-autoposter && cd tg-autoposter
curl -fsSLo compose.selfhost.yml https://raw.githubusercontent.com/VKirill/tg-autoposter/main/docker/compose.selfhost.yml
curl -fsSLo init-env.sh https://raw.githubusercontent.com/VKirill/tg-autoposter/main/scripts/init-env.sh
bash init-env.sh
docker compose -f compose.selfhost.yml up -d
```

`init-env.sh` asks for the bot token without echoing it, generates `ENCRYPTION_KEY` and `POSTGRES_PASSWORD`, and writes a `.env` file with mode `600`. It never prints those values. Keep the file secret.

The first `up -d` pulls `ghcr.io/vkirill/tg-autoposter:latest`, starts PostgreSQL and Redis, runs database migrations in the one-shot `migrate` service, and then starts `webhook-server` and `worker`. Check the state with:

```bash
docker compose -f compose.selfhost.yml ps
```

## First start and admin access

Open your bot in Telegram and send `/start`. A self-hosted instance has `HOSTED_MODE=false`; access follows these rules:

| Sender of `/start`             | `ADMIN_TELEGRAM_IDS` state   | Result                                                   |
| ------------------------------ | ---------------------------- | -------------------------------------------------------- |
| Listed in `ADMIN_TELEGRAM_IDS` | non-empty                    | Main menu with posting features                          |
| Not listed                     | non-empty                    | “Private instance” text and a `SOURCE_CODE_URL` button   |
| Anyone                         | empty, no owner claimed yet  | Sender becomes the instance owner and sees the main menu |
| Not the owner                  | empty, owner already claimed | “Private instance” text                                  |

You can enter your Telegram user id while `init-env.sh` asks for admin ids, or leave it empty and claim the instance with the first `/start`. Several ids are comma-separated, for example `111,222`.

## Polling vs webhook

`UPDATES_MODE=auto` selects the transport:

| `.env` state                       | Mode         | Use case                                                            |
| ---------------------------------- | ------------ | ------------------------------------------------------------------- |
| `PUBLIC_BASE_URL=` empty           | Long polling | No domain, home server, closed firewall; outbound HTTPS is enough   |
| `PUBLIC_BASE_URL=https://<domain>` | Webhook      | Public domain; Telegram calls the server instead of the bot polling |

No extra command is needed after changing `.env` values; recreate the app containers with `docker compose -f compose.selfhost.yml up -d`.

## HTTPS with Caddy

Automatic HTTPS is optional and uses the `https` Compose profile. Before enabling it:

1. Create a DNS A record for the domain pointing to this server.
2. Open inbound TCP ports 80 and 443 in the firewall and cloud security group.
3. Set `DOMAIN=bot.example.com`, `PUBLIC_BASE_URL=https://bot.example.com` and `COMPOSE_PROFILES=https` in `.env` (the generator writes all three when you enter the domain).

Then run:

```bash
docker compose -f compose.selfhost.yml up -d
```

Caddy obtains and renews the certificate and proxies `https://<domain>` to `webhook-server:3000`. `DOMAIN` is required for this profile: with an empty `DOMAIN` the Caddy service fails at start. If you already use another reverse proxy, leave the profile off, publish only that proxy externally, and set `PUBLIC_BASE_URL` to the public HTTPS URL.

The application container itself is bound to localhost as `127.0.0.1:${HTTP_HOST_PORT:-3000}`; change `HTTP_HOST_PORT` when port 3000 is already occupied.

## Optional features

Most optional keys are commented out at the bottom of the generated `.env`. Uncomment one line, fill in the value, and recreate the containers with `docker compose -f compose.selfhost.yml up -d`.

| Key or keys                                                                                                       | Feature                                                       | Where to get the value                                                    |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `LLM_API_KEY`                                                                                                     | AI assistant: captions, headlines and text generation         | DeepSeek or another OpenAI-compatible API key                             |
| `GOOGLE_SERVICE_ACCOUNT_JSON`                                                                                     | Google Sheets schedule sync and Google Calendar «ПОСТ» events | Base64 of a Google Cloud service-account JSON key                         |
| `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, `MTPROTO_SESSION`                                                         | Post view counts through a service account                    | App credentials from my.telegram.org; session from the project login flow |
| `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, `TELEGRAM_API_ROOT=http://telegram-bot-api:8081`, profile `local-bot-api` | Files up to 2000 MB through a Local Bot API server            | App credentials from my.telegram.org                                      |
| `ALERT_CHAT_ID`                                                                                                   | Instance alerts in an admin Telegram chat                     | Numeric id of the admin chat                                              |
| `SUPPORT_URL`, `UPDATES_CHANNEL_URL`                                                                              | Support and update-channel links in help screens              | Public URLs of your support chat and channel                              |
| `DEFAULT_LOCALE`, `DEFAULT_TIMEZONE`                                                                              | Default bot language and channel time zone                    | `ru` or `en`; an IANA zone such as `Europe/Moscow`                        |
| `WEBHOOK_UPDATE_PROCESSING`, `WEBHOOK_DATABASE_POOL_MAX`                                                          | Webhook queue mode and database capacity                      | Usually keep the defaults `queue` and `10`; tune only for high load       |

For the Local Bot API profile, include the profile in `COMPOSE_PROFILES` (for example `COMPOSE_PROFILES=https,local-bot-api`, or only `local-bot-api` without Caddy), add `TELEGRAM_API_ROOT=http://telegram-bot-api:8081` as a new line in `.env`, and run `up -d` again. The app services mount the Local Bot API data volume read-only, so downloaded file paths resolve inside the app containers.

PostgreSQL uses `POSTGRES_USER=tg_autoposter` and `POSTGRES_DB=tg_autoposter` by default. Set those keys in `.env` before the first start only if you need different names; `POSTGRES_PASSWORD` is already generated.

## Updating

Update to the newest release:

```bash
docker compose -f compose.selfhost.yml pull
docker compose -f compose.selfhost.yml up -d
```

The `migrate` service runs automatically before the app services, so database migrations are applied during the update. `TG_AUTOPOSTER_VERSION=latest` follows the newest release. For predictable updates pin a release in `.env`, for example `TG_AUTOPOSTER_VERSION=1.0.0`, then change it deliberately after reading the release notes.

## Backups

Back up PostgreSQL in custom format:

```bash
docker compose -f compose.selfhost.yml exec -T postgres pg_dump -U tg_autoposter -Fc tg_autoposter > backup-$(date +%F).dump
```

Restore a backup:

```bash
docker compose -f compose.selfhost.yml exec -T postgres pg_restore --clean --if-exists -U tg_autoposter -d tg_autoposter < backup-YYYY-MM-DD.dump
```

> [!WARNING]
> Back up `.env` separately and keep it safe. Without `ENCRYPTION_KEY`, stored bot tokens and integration secrets cannot be decrypted even after restoring the database.

The media volume usually contains derived files that can be regenerated, but include `media-data` in a volume backup if you need an exact copy.

## Logs

```bash
docker compose -f compose.selfhost.yml logs -f webhook-server worker
```

Add `migrate`, `postgres`, `redis` or `caddy` to inspect those services. Application logs are JSON and redact tokens, webhook secrets, keys and message text.

## Uninstall

Stop and remove the containers and network:

```bash
docker compose -f compose.selfhost.yml down
```

Named volumes with the database, Redis queue, media files and Caddy certificates stay on disk. To remove the data as well, run this only when you are sure:

```bash
docker compose -f compose.selfhost.yml down -v
```

## See Also

- [Development](development.md) — application environment variables, logging and tests
- [Deployment](deployment.md) — the owner's staging deployment architecture
