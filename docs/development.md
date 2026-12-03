[Back to README](../README.md) · [Deployment →](deployment.md)

# Development

## Prerequisites

| Tool    | Version     | Note                                                                                         |
| ------- | ----------- | -------------------------------------------------------------------------------------------- |
| Node.js | 24          | `devEngines` makes pnpm download Node 24 for project scripts even if the system Node differs |
| pnpm    | 11          | `packageManager` pins the version                                                            |
| Docker  | Compose v2+ | Local Postgres and Redis via `docker/compose.dev.yml`                                        |
| ffmpeg  | 7.x         | Media tests and watermark/slideshow jobs; macOS: brew install ffmpeg                         |

`docker compose -f docker/compose.dev.yml up -d` starts Postgres 17 on `127.0.0.1:5433` and Redis 7 on `127.0.0.1:6380`, matching `.env.example`.

## Environment Variables

Configuration is parsed once by `src/infrastructure/config/env.ts` (zod). Empty values count as unset. On error the process exits and lists invalid keys with reasons, never values.

| Variable                      | Required | Default                                    | Purpose                                                                                                                                                                                                           |
| ----------------------------- | -------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                    | no       | `development`                              | `development`, `test` or `production`                                                                                                                                                                             |
| `LOG_LEVEL`                   | no       | `debug` in development, `info` otherwise   | `trace`, `debug`, `info`, `warn`, `error`, `fatal`, `silent`                                                                                                                                                      |
| `DATABASE_URL`                | yes      | —                                          | `postgres://` connection URL                                                                                                                                                                                      |
| `WEBHOOK_DATABASE_POOL_MAX`   | no       | `10`                                       | PostgreSQL connections of the webhook process                                                                                                                                                                     |
| `REDIS_URL`                   | yes      | —                                          | `redis://` or `rediss://` URL                                                                                                                                                                                     |
| `HTTP_HOST`                   | no       | `0.0.0.0`                                  | HTTP bind address                                                                                                                                                                                                 |
| `HTTP_PORT`                   | no       | `3000`                                     | HTTP port                                                                                                                                                                                                         |
| `PUBLIC_BASE_URL`             | no       | —                                          | Public HTTPS URL for tenant webhooks (used from the next milestone)                                                                                                                                               |
| `APP_VERSION`                 | no       | `dev`                                      | Build version; the git SHA in Docker                                                                                                                                                                              |
| `SHUTDOWN_TIMEOUT_MS`         | no       | `10000`                                    | Upper bound for graceful shutdown                                                                                                                                                                                 |
| `ENCRYPTION_KEY`              | yes      | —                                          | Key for bot tokens and integration secrets at rest (AES-256-GCM). `openssl rand -base64 32`                                                                                                                       |
| `ENCRYPTION_KEY_PREVIOUS`     | no       | —                                          | Previous key, still accepted for decryption during rotation                                                                                                                                                       |
| `DEFAULT_LOCALE`              | no       | `ru`                                       | Bot language for users whose Telegram language is unknown (`ru` or `en`)                                                                                                                                          |
| `DEFAULT_TIMEZONE`            | no       | `Europe/Moscow`                            | IANA time zone for new channels                                                                                                                                                                                   |
| `TELEGRAM_API_ROOT`           | no       | `https://api.telegram.org`                 | Bot API server; a Local Bot API server is `http://telegram-bot-api:8081`                                                                                                                                          |
| `BOT_SEND_RATE_PER_SECOND`    | no       | `25`                                       | Sends per second per bot in jobs (per-bot token bucket; Telegram allows about 30)                                                                                                                                 |
| `RICH_MESSAGES_ENABLED`       | no       | `false`                                    | Offer rich messages as a long-post format                                                                                                                                                                         |
| `MEDIA_DIR`                   | no       | `/data/media`                              | Directory for media temp files, link-preview images and watermark cache                                                                                                                                           |
| `LLM_API_KEY`                 | no       | —                                          | DeepSeek API key; empty hides AI buttons                                                                                                                                                                          |
| `LLM_BASE_URL`                | no       | `https://api.deepseek.com`                 | OpenAI-compatible base URL                                                                                                                                                                                        |
| `LLM_MODEL`                   | no       | `deepseek-flash`                           | Model id                                                                                                                                                                                                          |
| `LLM_DAILY_LIMIT`             | no       | `30`                                       | AI requests per user per day                                                                                                                                                                                      |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | no       | —                                          | Base64 service-account JSON for Google Sheets and Google Calendar sync; empty hides both features. Never commit the decoded key                                                                                   |
| `BOT_TOKEN`                   | no       | —                                          | Primary bot token from @BotFather. Without it no bot runs (WARN at startup). Required when `HOSTED_MODE=true`                                                                                                     |
| `ADMIN_TELEGRAM_IDS`          | no       | —                                          | Comma-separated Telegram user ids of instance admins; the first one owns the instance. Empty: the first `/start` claims a self-hosted instance                                                                    |
| `ALERT_CHAT_ID`               | no       | —                                          | Chat that receives alerts from the primary bot; empty sends to every instance admin                                                                                                                               |
| `HOSTED_MODE`                 | no       | `false`                                    | `true` for a public instance where anyone connects their own bot. Requires webhook updates and `BOT_TOKEN`; claiming is disabled                                                                                  |
| `UPDATES_MODE`                | no       | `auto`                                     | `auto`, `webhook` or `polling`. `auto` picks `webhook` when `PUBLIC_BASE_URL` is set. `webhook` requires `PUBLIC_BASE_URL`, and it must be `https://` unless `TELEGRAM_API_ROOT` points to a Local Bot API server |
| `WEBHOOK_UPDATE_PROCESSING`   | no       | `queue`                                    | `queue` accepts webhooks in the webhook process and handles them in the worker; `inline` handles them in the webhook process itself                                                                               |
| `SOURCE_CODE_URL`             | no       | `https://github.com/VKirill/tg-autoposter` | Link shown to users who open a private instance                                                                                                                                                                   |
| `SUPPORT_URL`                 | no       | —                                          | Support chat or bot link shown in /help                                                                                                                                                                           |
| `UPDATES_CHANNEL_URL`         | no       | —                                          | Service news channel link shown in /help                                                                                                                                                                          |
| `TELEGRAM_API_ID`             | no       | —                                          | my.telegram.org app id; Local Bot API and MTProto views                                                                                                                                                           |
| `TELEGRAM_API_HASH`           | no       | —                                          | my.telegram.org app hash (secret)                                                                                                                                                                                 |
| `MTPROTO_SESSION`             | no       | —                                          | MTProto service session for post views (secret; `pnpm mtproto:login`)                                                                                                                                             |

Docker Compose also reads `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `HTTP_HOST_PORT`, `TELEGRAM_API_ID` and `TELEGRAM_API_HASH`; see [Deployment](deployment.md).

## Post views (optional MTProto)

Post views and forwards come from a service account over MTProto (`teleproto`); the Bot API does not expose them. The feature stays invisible until `TELEGRAM_API_ID`, `TELEGRAM_API_HASH` and `MTPROTO_SESSION` are all set.

1. Use a dedicated Telegram account, not your personal one, and join it to the private channels you track (public channels resolve by username).
2. Create an app at my.telegram.org for the api id and hash.
3. Run `pnpm mtproto:login` and sign in as the service account; the script prints one `MTPROTO_SESSION=…` line.
4. Store the session in `bb env-catalog`; never commit it or paste it into chats.

The worker schedules view capture at 1 h, 24 h and 48 h after publish, so first views appear about an hour after the post. Published post cards show a 👁 refresh button to members with the `view_stats` permission while the keys are set. A revoked session logs one ERROR `mtproto session invalid` and rows are stored without views; log in again and update the variable.

## Processes

| Entry point                  | Role                                                                            |
| ---------------------------- | ------------------------------------------------------------------------------- |
| `src/apps/webhook-server.ts` | Health, webhook intake and polling for all active bots, primary bot bootstrap   |
| `src/apps/worker.ts`         | BullMQ workers: `webhook`, `system`, `maintenance`, `publish`, `post-lifecycle` |
| `src/apps/migrate.ts`        | Applies migrations and exits with code 0 or 1                                   |

In webhook mode the HTTP process only validates and enqueues updates; the worker runs the grammY pipeline from the `webhook` queue. In polling mode the webhook-server process still handles updates itself.

On `SIGTERM` or `SIGINT` each process closes its resources in reverse start order within `SHUTDOWN_TIMEOUT_MS`. An unhandled rejection or uncaught exception is logged at `fatal` and triggers shutdown with exit code 1.

## Modules

| Module     | Owns                                                                                                                                      |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `tenants`  | Tenants, Telegram users, bots and their tokens, onboarding, access check, main menu, `/lang`, `/bot`                                      |
| `channels` | Channels, groups and forums of a bot, the bot's rights there, team roles and permissions, invite links, forum topics learned from updates |
| `posts`    | Notes, draft posts from private messages, scheduling, slot grids, publishing, pin/unpin/auto-delete, recurring posts, batch edits         |

Module composers run in this order after the tenants composer: `channels`, later modules, and `posts` last. The `posts` composer ends with the capture handler: any private message from someone allowed to create posts becomes a draft.

## Audience

| Queue / job              | Job id                                 | Purpose                                                         |
| ------------------------ | -------------------------------------- | --------------------------------------------------------------- |
| `audience` / `welcome`   | `welcome-<subscriberId>-<position>`    | Sends one welcome message while the join-request window is open |
| `audience` / `approve`   | `approve-<channelId>-<telegramUserId>` | Approves a join request immediately or after its delay          |
| `audience` / `broadcast` | `broadcast-<broadcastId>`              | Sends a scheduled broadcast page by page                        |

A join request's private `user_chat_id` is usable for about 5 minutes, so the first welcome is sent from the update path and delayed welcomes stop at the window boundary (a 10-second safety margin). Broadcasts read subscribers in pages of 500 users, claim one delivery row before every send, check cancellation every 100 users, and update the progress message at most every 3 seconds and only at 10% steps.

## Post Jobs and Statuses

| Queue / job                          | Job id                                        | Purpose                                                                      |
| ------------------------------------ | --------------------------------------------- | ---------------------------------------------------------------------------- |
| `publish` / `publish`                | `publish-<postId>`                            | Sends a scheduled post; concurrency 10                                       |
| `post-lifecycle` / `album-flush`     | `album-flush-<botId>-<chatId>-<mediaGroupId>` | Turns the buffered parts of one album into one draft (1.5 s debounce)        |
| `post-lifecycle` / `pin`             | `pin-<postId>`                                | Pins the first message right after publishing                                |
| `post-lifecycle` / `unpin`           | `unpin-<postId>`                              | Unpins after `unpinAfterMinutes`                                             |
| `post-lifecycle` / `delete`          | `delete-<postId>`                             | Deletes the post's messages; runs at most 47 h 50 min after publishing       |
| `post-lifecycle` / `delete-reminder` | `delete-reminder-<postId>`                    | Asks the editor to delete by hand when Telegram's 48 h delete window is gone |
| `post-lifecycle` / `repeat-run`      | scheduler `repeat-<postId>`                   | Creates and publishes one child post per slot of a recurring rule            |

Statuses: `draft` → `scheduled` → `publishing` → `published`; also `failed`, `cancelled`, `unknown`, `deleted`. Rescheduling replaces the delayed `publish-<postId>` job; cancelling removes it.

Follow-up jobs are planned after a post is published and are safe to run twice. A delete planned later than 47 h 50 min after publishing, a delete job that runs too late, or a "message can't be deleted" answer becomes a `delete-reminder`: the editor gets "Deleted manually" and "Remind tomorrow" buttons. Cancelling a scheduled post removes its publish job, follow-ups and the `repeat-<postId>` scheduler. Batch edits work on up to 20 scheduled posts selected from the content plan (Redis set `posts:batch:<botId>:<userId>`, 1 h).

The publish job writes `message_ids` and `published` in one transaction. A job that finds a post in `publishing` (the worker died mid-send) or hits a network error while sending sets `unknown` and never sends again: the editor gets ✅ "It is published" and 🔁 "Publish again" buttons. For this reason the worker's Telegram client uses auto-retry with `rethrowHttpErrors: true`; 429 and 5xx answers are still retried. The reason of a failure is stored in `posts.last_error_code`.

## Scheduled Maintenance Jobs

| Scheduler id                 | Queue / job                      | When                                 |
| ---------------------------- | -------------------------------- | ------------------------------------ |
| `maintenance-webhook-health` | `maintenance` / `webhook-health` | Every hour                           |
| `maintenance-rights-check`   | `maintenance` / `rights-check`   | Daily at 06:00 in `DEFAULT_TIMEZONE` |

## Logging and Redaction

Logs are JSON lines from pino on stdout: `{ level, time, service, version, msg, ...context }`. In development they are pretty-printed.

| Level             | Used for                                                                            |
| ----------------- | ----------------------------------------------------------------------------------- |
| `debug`           | Flow details: job active/completed, health probe requests, pool settings            |
| `info`            | Lifecycle: process starting/ready, config loaded, connections, migrations, shutdown |
| `warn`            | Degraded state: Redis reconnecting, readiness check failed, job will retry          |
| `error` / `fatal` | Failures with the `err` serializer; `fatal` for process-level crashes               |

These fields are replaced with `[redacted]` at the top level and one level deep: `token`, `botToken`, `authorization`, `initData`, `text`, `caption`, `payment`, `secret`, `password`, `webhookSecret`, `secretToken`, `encryptedToken`, `apiKey`, `notionToken`, `privateKey`, `session`, `serviceAccount`, plus the `authorization` and `x-telegram-bot-api-secret-token` request headers. Request logs strip query strings and the secret segment of `/webhook/<bot-id>/<secret>` paths. Job logs carry ids, never `job.data`. Telegram call logs carry the method name, duration and error code, never the payload, the token or the request URL.

Use `childLogger(logger, { tenantId, botId, jobId, queue })` so every line in a handler or job has its correlation fields.

## Tests

| Command                 | Scope                                                                             |
| ----------------------- | --------------------------------------------------------------------------------- |
| `pnpm test:unit`        | `src/**/*.test.ts` and `test/architecture-boundaries.test.ts`; no services needed |
| `pnpm test:integration` | `test/**/*.test.ts` against real Postgres and Redis, run one file at a time       |
| `pnpm test`             | Both projects                                                                     |

Integration tests use `DATABASE_URL` and `REDIS_URL`, defaulting to the dev Compose ports, and fail fast with a hint when the services are down. They cover migrations on a fresh database (and a second idempotent run), `/readyz` with Redis up and unreachable, a `system:ping` job round trip and graceful shutdown without open handles.

Tests are quiet by default (`LOG_LEVEL=silent`). A failing integration test prints the log lines it captured. Run `LOG_LEVEL=debug pnpm test` to stream logs live.

## Localization

Every user-visible string comes from Fluent files `locales/<lang>/<area>.ftl` (`ru` is the default, `en` the second locale). Keys are `<area>-<kebab-name>`, where the area is the file name, for example `common-btn-back` in `common.ftl`. Handlers call `ctx.t(key, params)`; jobs call `i18n.t(locale, key, params)`. A missing key falls back to the default locale and is logged once at WARN. `src/infrastructure/i18n/locales.test.ts` fails when a file or a key exists in one locale only.

## Architecture Boundaries

The layout and rules come from the project architecture guide: feature modules in `src/modules/<name>/` (`handlers/`, `routes/`, `jobs/`, `services/`, `repositories/`, `models/`, `schema.ts`, `index.ts`), shared plumbing in `src/infrastructure/`, generic helpers in `src/shared/`, composition roots in `src/apps/`.

`pnpm lint` enforces them with `no-restricted-imports` in `eslint.config.js`:

| Rule                     | Blocks                                                                                                           |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| infrastructure → modules | `src/infrastructure/**` importing any module                                                                     |
| shared stays generic     | `src/shared/**` importing modules or infrastructure                                                              |
| public module API only   | imports of another module's `services/`, `repositories/`, `models/`, `handlers/`, `routes/`, `jobs/` or `schema` |
| no layer skipping        | `handlers/` and `routes/` importing `repositories/`                                                              |
| pure models              | `models/` importing services, repositories, infrastructure, grammY, Drizzle or BullMQ                            |
| nested folders           | files nested deeper than 4 folders inside a module layer; the rules above apply at every depth up to 4           |
| schema barrel            | `src/infrastructure/db/schema.ts` re-exporting anything from modules except `../../modules/<name>/schema.js`     |

`test/architecture-boundaries.test.ts` lints a deliberately violating fixture and a few inline samples to prove the rules fire.

## Database Migrations

Each module will own its tables in `schema.ts`, re-exported by `src/infrastructure/db/schema.ts`. Change a schema, run `pnpm db:generate`, review the SQL in `drizzle/`, then `pnpm migrate`. The baseline migration `drizzle/0000_baseline.sql` creates no objects; it initializes the migrations journal.

Columns are snake_case through Drizzle `casing: "snake_case"` (set in `drizzle.config.ts` and `createDatabase()`); name TypeScript properties in camelCase and do not pass column names. Repositories take `db: DbOrTx` first, so the same method works inside `db.transaction(async (tx) => …)`.

## See Also

- [Deployment](deployment.md) — Docker image, staging stack and the deploy pipeline
- [README](../README.md) — quick start and commands
