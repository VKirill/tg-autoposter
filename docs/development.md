---
title: Development
status: active
updated: 2026-12-04
tags: [development, environment, testing]
---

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

Configuration is parsed once by `src/infrastructure/config/env.ts` (zod). Empty values count as unset. On error the process exits and lists invalid keys with reasons, never values. `ENV_KEYS` in the same file is the machine-readable list checked by `test/env-docs.test.ts`.

### Core

| Variable                    | Required | Default                                    | Purpose                                                                                                                                                         |
| --------------------------- | -------- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                  | no       | `development`                              | `development`, `test` or `production`                                                                                                                           |
| `LOG_LEVEL`                 | no       | `debug` in development, `info` otherwise   | `trace`, `debug`, `info`, `warn`, `error`, `fatal`, `silent`                                                                                                    |
| `DATABASE_URL`              | yes      | —                                          | `postgres://` connection URL                                                                                                                                    |
| `WEBHOOK_DATABASE_POOL_MAX` | no       | `10`                                       | PostgreSQL connections of the webhook process (1–200); workers keep their own smaller pools                                                                     |
| `REDIS_URL`                 | yes      | —                                          | `redis://` or `rediss://` URL                                                                                                                                   |
| `HTTP_HOST`                 | no       | `0.0.0.0`                                  | HTTP bind address                                                                                                                                               |
| `HTTP_PORT`                 | no       | `3000`                                     | HTTP port inside the process or container                                                                                                                       |
| `PUBLIC_BASE_URL`           | no       | —                                          | Public base URL for tenant webhooks, signed media previews and click redirects. Required for webhook mode; it must be `https://` when the cloud Bot API is used |
| `APP_VERSION`               | no       | `dev`                                      | Build version; the git SHA in Docker                                                                                                                            |
| `SHUTDOWN_TIMEOUT_MS`       | no       | `10000`                                    | Upper bound for graceful shutdown                                                                                                                               |
| `DEFAULT_LOCALE`            | no       | `ru`                                       | Bot language for users whose Telegram language is unknown (`ru` or `en`)                                                                                        |
| `DEFAULT_TIMEZONE`          | no       | `Europe/Moscow`                            | IANA time zone for new channels                                                                                                                                 |
| `HOSTED_MODE`               | no       | `false`                                    | `true` for a public instance where anyone connects their own bot. Requires webhook updates and `BOT_TOKEN`; claiming is disabled                                |
| `UPDATES_MODE`              | no       | `auto`                                     | `auto`, `webhook` or `polling`. `auto` picks `webhook` when `PUBLIC_BASE_URL` is set; `webhook` requires `PUBLIC_BASE_URL`                                      |
| `WEBHOOK_UPDATE_PROCESSING` | no       | `queue`                                    | `queue` accepts and deduplicates updates in the webhook process and handles them in the worker; `inline` handles them in the webhook process itself             |
| `SOURCE_CODE_URL`           | no       | `https://github.com/VKirill/tg-autoposter` | Link shown to users who open a private instance                                                                                                                 |
| `SUPPORT_URL`               | no       | —                                          | Support chat or bot link shown in `/help`                                                                                                                       |
| `UPDATES_CHANNEL_URL`       | no       | —                                          | Service news channel link shown in `/help`                                                                                                                      |

### Telegram

| Variable                   | Required | Default                    | Purpose                                                                                                              |
| -------------------------- | -------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `BOT_TOKEN`                | no       | —                          | Primary bot token from @BotFather. Without it no bot runs (WARN at startup). Required when `HOSTED_MODE=true`        |
| `TELEGRAM_API_ROOT`        | no       | `https://api.telegram.org` | Bot API server; a Local Bot API server is `http://telegram-bot-api:8081`                                             |
| `BOT_SEND_RATE_PER_SECOND` | no       | `25`                       | Sends per second per bot in jobs (per-bot token bucket; Telegram allows about 30)                                    |
| `TELEGRAM_API_ID`          | no       | —                          | my.telegram.org app id; Local Bot API and MTProto views                                                              |
| `TELEGRAM_API_HASH`        | no       | —                          | my.telegram.org app hash (secret)                                                                                    |
| `MTPROTO_SESSION`          | no       | —                          | MTProto service session for post views (secret; `pnpm mtproto:login`). Requires both my.telegram.org app credentials |

### Security

| Variable                  | Required | Default | Purpose                                                                                                                                        |
| ------------------------- | -------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `ENCRYPTION_KEY`          | yes      | —       | Key for bot tokens and integration secrets at rest (AES-256-GCM). Generate: `openssl rand -base64 32`                                          |
| `ENCRYPTION_KEY_PREVIOUS` | no       | —       | Previous key, still accepted for decryption during rotation                                                                                    |
| `ADMIN_TELEGRAM_IDS`      | no       | —       | Comma-separated Telegram user ids of instance admins; the first one owns the instance. Empty: the first `/start` claims a self-hosted instance |

### Features

| Variable                      | Required | Default                    | Purpose                                                                                                                         |
| ----------------------------- | -------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `RICH_MESSAGES_ENABLED`       | no       | `false`                    | Offer rich messages as a long-post format                                                                                       |
| `MEDIA_DIR`                   | no       | `/data/media`              | Directory for media temp files, link-preview images and watermark cache                                                         |
| `LLM_API_KEY`                 | no       | —                          | DeepSeek or another OpenAI-compatible API key; empty hides AI controls                                                          |
| `LLM_BASE_URL`                | no       | `https://api.deepseek.com` | OpenAI-compatible base URL                                                                                                      |
| `LLM_MODEL`                   | no       | `deepseek-flash`           | Model id                                                                                                                        |
| `LLM_DAILY_LIMIT`             | no       | `30`                       | AI requests per user per UTC day                                                                                                |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | no       | —                          | Base64 service-account JSON for Google Sheets and Google Calendar sync; empty hides both features. Never commit the decoded key |

### Monitoring

| Variable         | Required | Default | Purpose                                                                                      |
| ---------------- | -------- | ------- | -------------------------------------------------------------------------------------------- |
| `ALERT_CHAT_ID`  | no       | —       | Telegram chat that receives instance alerts from the primary bot; empty sends to every admin |
| `WEBHOOK_TIMING` | no       | `false` | Add `Server-Timing` phase measurements to webhook responses for load-test diagnostics        |

Docker Compose also reads `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `HTTP_HOST_PORT`, `TG_AUTOPOSTER_VERSION`, `DOMAIN`, `COMPOSE_PROFILES`, `IMAGE_NAME` and `IMAGE_TAG`; see [Deployment](deployment.md) and [Self-hosting](self-hosting.md).

## Post views (optional MTProto)

Post views and forwards come from a service account over MTProto (`teleproto`); the Bot API does not expose them. The feature stays invisible until `TELEGRAM_API_ID`, `TELEGRAM_API_HASH` and `MTPROTO_SESSION` are all set.

1. Use a dedicated Telegram account, not your personal one, and join it to the private channels you track (public channels resolve by username).
2. Create an app at my.telegram.org for the api id and hash.
3. Run `pnpm mtproto:login` and sign in as the service account; the script prints one `MTPROTO_SESSION=…` line.
4. Store the session in `bb env-catalog`; never commit it or paste it into chats.

The worker schedules view capture at 1 h, 24 h and 48 h after publish, so first views appear about an hour after the post. Published post cards show a 👁 refresh button to members with the `view_stats` permission while the keys are set. A revoked session logs one ERROR `mtproto session invalid` and rows are stored without views; log in again and update the variable.

## Processes

| Entry point                  | Role                                                                                                                                           |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/apps/webhook-server.ts` | Fastify health and readiness, signed media and click routes, tenant webhook intake, primary bot bootstrap, polling when there is no public URL |
| `src/apps/worker.ts`         | Every BullMQ worker and scheduler, including queued webhook updates, module jobs, monitoring and the `system` queue                            |
| `src/apps/migrate.ts`        | Applies migrations and exits with code 0 or 1                                                                                                  |

Both bot-facing processes compose the same modules through `src/apps/bot-runtime.ts` (`composeBotRuntime`) and install the middleware chain from `src/apps/bot-pipeline.ts`. The composer order is `tenants`, then `channels`, `templates`, `media`, `audience`, `analytics`, `integrations`, `admin`, and `posts` last. The `posts` composer ends with the capture handler: any private message from someone allowed to create posts becomes a draft.

In webhook mode with `WEBHOOK_UPDATE_PROCESSING=queue` (the default), the HTTP process verifies the path secret and Telegram secret header, deduplicates the update in Redis, enqueues it in the `webhook` queue and answers quickly. The worker builds the same grammY runtime and calls `bot.handleUpdate`. With `WEBHOOK_UPDATE_PROCESSING=inline`, the webhook process handles the update itself; this is the legacy single-process path and a debugging option. In polling mode the webhook-server process always handles updates itself.

On `SIGTERM` or `SIGINT` each process closes its resources in reverse start order within `SHUTDOWN_TIMEOUT_MS`. An unhandled rejection or uncaught exception is logged at `fatal` and triggers shutdown with exit code 1.

### Dialogs and navigation

After `tenants.userMiddleware`, the pipeline installs grammY's `conversations()` plugin and then `src/apps/dialog-escape.ts`, before the onboarding and pre-access composers. The escape middleware gives `/cancel`, any other bot command and the shared Main menu and Cancel callbacks priority over open input. It clears pending input and closes active conversations; commands then reach their normal handlers, while Cancel actions end in the main menu. After the last module composer, a terminal `callback_query` handler answers otherwise unhandled buttons as expired instead of leaving them silent.

`src/infrastructure/telegram/navigation.ts` owns the shared navigation primitives: `MAIN_MENU_CALLBACK`, `CANCEL_CALLBACK`, `mainMenuRow`, `cancelRow`, `backRow`, `withMainMenu` and `answerStaleCallback`. Screens reuse them instead of inventing parallel callback data.

Rules for new screens and dialogs:

- Every input prompt has a Cancel button; simple dialogs use the shared callback, while dialogs that need cleanup can use a local cancel callback back to their origin screen.
- Every `waitFor` or `waitUntil` passes `otherwise: answerStaleCallback`, so stale buttons are answered while a dialog is active.
- Never send `inline_keyboard: []`; root, error and empty screens use a Main menu row, and deeper screens use a Back row.

`test/navigation-guards.test.ts` enforces the last two rules.

### Queues

| Queue            | Work                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------ |
| `system`         | Internal smoke and health jobs                                                                   |
| `webhook`        | Telegram updates accepted by the webhook HTTP route                                              |
| `publish`        | Scheduled post publishing                                                                        |
| `post-lifecycle` | Album flushing, pin/unpin/delete follow-ups, delete reminders, recurring posts, reaction refresh |
| `media`          | Watermarks, slideshow rendering and link-preview images                                          |
| `stats`          | Post-view capture and channel member snapshots                                                   |
| `audience`       | Join-request approval, welcome messages and subscriber broadcasts                                |
| `integrations`   | AI requests, Google Sheets and Google Calendar sync, Notion and archive imports                  |
| `notifications`  | Admin announcements, editor notifications and daily-summary delivery                             |
| `maintenance`    | Webhook health, rights checks, failure aggregation, queue monitoring and alert digests           |

## Modules

| Module         | Owns                                                                                                                                                     |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenants`      | Tenants, Telegram users, primary/managed/token bots and encrypted tokens, onboarding, access check, main menu, `/lang`, `/help`, `/updatebot`, `/cancel` |
| `channels`     | Channels, groups and forums, bot rights, team roles and permissions, invite links, channel cards, forum topics                                           |
| `posts`        | Notes, draft posts, scheduling, slot grids, content plan, publishing, pin/unpin/auto-delete, recurring posts, batch edits, long-post choices             |
| `templates`    | Channel templates, signatures, URL/comment/reaction buttons, hidden text, quizzes, watermark settings, long-post rendering                               |
| `media`        | Watermark and slideshow pipelines, processed media records, media-job status on post cards                                                               |
| `analytics`    | Advertisers, ad deals and marking, finance entries, statistics reports, clicks, reactions, post views, member growth, daily summaries                    |
| `audience`     | Join-request automation, welcome messages, subscriber records, broadcasts                                                                                |
| `integrations` | AI assistant, Google Sheets sync, Google Calendar «ПОСТ» events, Notion import, Telegram archive import                                                  |
| `admin`        | Instance admin panel, bot and tenant disabling, announcements, failure aggregation, monitoring and alerts                                                |

Only HTTP-owning modules expose routes: signed media previews live under `/m/`, click redirects under `/r/`, and tenant webhooks under `/webhook/<bot-id>/<secret>`. The integrations module does not serve a public HTTP route: Google Calendar events are written into the calendar owner’s own calendar through the Google service account.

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

| Scheduler id                   | Queue / job                         | When                                                                 |
| ------------------------------ | ----------------------------------- | -------------------------------------------------------------------- |
| `maintenance-webhook-health`   | `maintenance` / `webhook-health`    | Every hour                                                           |
| `maintenance-rights-check`     | `maintenance` / `rights-check`      | Daily at 06:00 in `DEFAULT_TIMEZONE`                                 |
| `maintenance-daily-summary`    | `maintenance` / `daily-summary`     | Daily at 09:00 in `DEFAULT_TIMEZONE`                                 |
| `maintenance-member-snapshots` | `maintenance` / `member-snapshots`  | Every 6 hours at minute 15 UTC                                       |
| `maintenance-alert-flush`      | `maintenance` / `alert-flush`       | Every 5 minutes                                                      |
| `maintenance-queue-watch`      | `maintenance` / `queue-watch`       | Every minute                                                         |
| `maintenance-alert-digest`     | `maintenance` / `alert-digest`      | Daily at 09:00 in `DEFAULT_TIMEZONE`                                 |
| `maintenance-sheets-nightly`   | `integrations` / `sheets-nightly`   | Daily at 03:30 in `DEFAULT_TIMEZONE` when Sheets is enabled          |
| `maintenance-calendar-nightly` | `integrations` / `calendar-nightly` | Daily at 03:40 in `DEFAULT_TIMEZONE` when Google Calendar is enabled |
| `repeat-<postId>`              | `post-lifecycle` / `repeat-run`     | Dynamic scheduler of one recurring post                              |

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

| Command                 | Scope                                                                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm test:unit`        | `src/**/*.test.ts`, `scripts/**/*.test.ts`, architecture boundary, documentation-link, env-documentation, deploy-documentation and self-host package tests; no services needed |
| `pnpm test:integration` | Other `test/**/*.test.ts` files against real Postgres and Redis, run one file at a time                                                                                        |
| `pnpm test`             | Both projects                                                                                                                                                                  |

Integration tests use `DATABASE_URL` and `REDIS_URL`, defaulting to the dev Compose ports, and fail fast with a hint when the services are down. Do not use Redis database 0 for test runs; local integration commands in this repository use database 7, for example `REDIS_URL=redis://127.0.0.1:6380/7`. Tests cover migrations on a fresh database (and a second idempotent run), `/readyz` with Redis up and unreachable, queue round trips, grammY flows through the fake Bot API and graceful shutdown without open handles.

Tests are quiet by default (`LOG_LEVEL=silent`). A failing integration test prints the log lines it captured. Run `LOG_LEVEL=debug pnpm test` to stream logs live.

## Load testing

`pnpm load:test` builds the app and runs the local launch scenario: 1000 synthetic tenant bots, a webhook flood and a 5000-post publish burst against isolated infrastructure. It uses the `tg_autoposter_load` database, Redis database 15 and the fake Bot API; it never sends traffic to Telegram. The method, flags, targets and measured results are in [Load testing](load-testing.md).

## Localization

Every user-visible string comes from Fluent files `locales/<lang>/<area>.ftl` (`ru` is the default, `en` the second locale). Keys are `<area>-<kebab-name>`, where the area is the file name, for example `common-btn-back` in `common.ftl`. Handlers call `ctx.t(key, params)`; jobs call `i18n.t(locale, key, params)`. A missing key falls back to the default locale and is logged once at WARN.

To add or change a user-facing string:

1. Add the same key to the matching `locales/ru/<area>.ftl` and `locales/en/<area>.ftl` files.
2. Use `ctx.t()` in handlers or `i18n.t()` in jobs; never hardcode the user-facing text.
3. Run `pnpm test:unit`: `src/infrastructure/i18n/locales.test.ts` fails when a file or a key exists in one locale only, and the architecture tests reject hardcoded UI strings in module handlers.

## Architecture Boundaries

The layout and rules come from the project architecture guide: nine feature modules in `src/modules/<name>/` (`handlers/`, `routes/`, `jobs/`, `services/`, `repositories/`, `models/`, `schema.ts`, `index.ts`), shared plumbing in `src/infrastructure/`, generic helpers in `src/shared/`, composition roots in `src/apps/`.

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

Each module owns its tables in `schema.ts`, re-exported by `src/infrastructure/db/schema.ts`. Change a schema, run `pnpm db:generate`, review the SQL in `drizzle/`, then `pnpm migrate`. The baseline migration `drizzle/0000_baseline.sql` creates no objects; it initializes the migrations journal.

Columns are snake_case through Drizzle `casing: "snake_case"` (set in `drizzle.config.ts` and `createDatabase()`); name TypeScript properties in camelCase and do not pass column names. Repositories take `db: DbOrTx` first, so the same method works inside `db.transaction(async (tx) => …)`.

## See Also

- [Deployment](deployment.md) — Docker image, staging and production architecture, CI/CD and rollback
- [Self-hosting](self-hosting.md) — one-token install, HTTPS, updates and backups
- [User guide](user-guide.md) — bot commands and posting workflows in Russian and English
- [Load testing](load-testing.md) — capacity method, targets and results
- [README](../README.md) — quick start and commands
