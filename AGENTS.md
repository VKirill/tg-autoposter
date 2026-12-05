# AGENTS.md

> Project map for AI agents. Keep it factual and update it when the structure changes significantly.

## Project Overview

TG Autoposter is an open-source, multi-tenant Telegram autoposting service. It can run as a private self-hosted instance with one bot token, or in hosted mode where every user connects their own bot, adds it to their channels, groups and forums, and the service schedules, publishes, pins, unpins and deletes posts. The owner's free hosted instance is `@vechkasov_post_bot`; its target deployment is production at `tg.vechkasov.ru` with a bot-less staging instance at `stage.tg.vechkasov.ru`. Details: `.ai-factory/DESCRIPTION.md`.

## Tech Stack

- **Programming language:** TypeScript on Node.js 24, pnpm 11
- **HTTP:** Fastify 5 (health endpoints, per-bot webhooks `POST /webhook/:botId/:secret`, signed media links, click redirects)
- **Bot framework:** grammY 1.48.0 with `@grammyjs/auto-retry`, `@grammyjs/conversations` 2.x and `@grammyjs/menu`; per-bot webhooks or long polling
- **Localization:** Fluent (`@fluent/bundle`, `@fluent/langneg`), ru and en
- **Database:** PostgreSQL 17 with Drizzle ORM (postgres-js driver, drizzle-kit migrations)
- **Queue:** BullMQ 6 on Redis 7 (ioredis), delayed jobs, schedulers and a per-bot rate limiter
- **Media:** sharp for image watermarks, ffmpeg for video watermarks and slideshows; optional Local Bot API server for large files
- **Integrations:** OpenAI-compatible LLM client for DeepSeek, Google Sheets and Google Calendar through one service account, Notion API, optional teleproto MTProto client for post views
- **Logging:** pino with redaction; **Config:** zod; **Tests:** Vitest with a fake Bot API server
- **Delivery:** Docker Compose on OVH behind Angie, GitHub Actions CI/CD, GHCR image for self-hosters

## Project Structure

```
tg-autoposter/
├── src/
│   ├── apps/                   # Composition roots (process entry points)
│   │   ├── webhook-server.ts   # Health, webhook intake or polling for all active bots, primary bot bootstrap
│   │   ├── bot-pipeline.ts     # Per-bot middleware order and error boundary
│   │   ├── dialog-escape.ts    # Command and navigation escape from active input dialogs
│   │   ├── bot-runtime.ts      # Shared module/pipeline composition for webhook-server and worker
│   │   ├── tenant-directory.ts # Adapter: tenants public API → what other modules need
│   │   ├── bot-api-provider.ts # Bot API by bot id for modules (no tokens)
│   │   ├── worker.ts           # BullMQ workers: queued updates, module jobs, schedulers, system and maintenance
│   │   ├── migrate.ts          # One-shot migration runner
│   │   ├── bootstrap.ts        # Config + process logger, main-module check
│   │   └── lifecycle.ts        # Graceful shutdown: reverse-order close hooks with timeout
│   ├── infrastructure/
│   │   ├── config/             # zod env parsing (env.ts), ENV_KEYS for docs coverage
│   │   ├── logger/             # pino setup, redaction paths, redactUrl
│   │   ├── db/                 # Drizzle client, schema barrel, migration runner
│   │   ├── queue/              # Redis, queue names, scheduleJob, schedulers, job registry, per-bot rate limiter
│   │   ├── crypto/             # Secret box (AES-256-GCM) for tokens, webhook secret hashing, signed tokens
│   │   ├── i18n/               # Fluent wrapper: createI18n, t, negotiate
│   │   ├── telegram/           # Api factory, bot registry, webhook route, polling, menus, navigation, pending input
│   │   ├── media/              # ffmpeg/sharp wrappers, Telegram file download, temp dirs
│   │   ├── mtproto/            # Optional teleproto adapter for post views
│   │   ├── llm/                # OpenAI-compatible DeepSeek client
│   │   ├── google/             # Google Sheets and Calendar clients
│   │   ├── notion/             # Notion reader
│   │   └── http/               # Fastify server, error handler (DomainError → 4xx), health routes
│   ├── shared/                 # Result, DomainError, TenantContext, clock, time zones, withTimeout
│   └── modules/
│       ├── tenants/            # Tenants, users, primary/managed/token bots, onboarding, access, main menu, webhook health
│       ├── channels/           # Channels/groups/forums, bot rights, team roles, invites, daily rights check, forum topics
│       ├── posts/              # Notes, drafts, albums, scheduling, slots, publish job, content plan, pin/unpin/delete, recurring, batch edits
│       ├── templates/          # Channel templates, default options, reaction buttons, hidden text, quizzes, long-post formats, watermark settings
│       ├── media/              # Watermark and slideshow jobs, processed media records
│       ├── analytics/          # Advertisers, ad deals and marking, finance, member snapshots, post stats, clicks, reports
│       ├── audience/           # Join requests, welcomes, subscriber tracking, broadcasts
│       ├── integrations/       # AI assistant, Google Calendar events, Google Sheets sync, Notion and archive imports
│       └── admin/              # Instance admin panel, disable/enable, announcements, monitoring and alerts
├── locales/<lang>/<area>.ftl   # Fluent messages (ru, en)
├── test/                       # Integration tests, unit doc/deploy/boundary tests, fixtures, setup/services.ts
│   └── support/                # Fake Bot API server, update builders, bot harness, channel and posting fixtures
├── drizzle/                    # SQL migrations and drizzle-kit metadata
├── scripts/
│   ├── init-env.sh             # Self-hosting .env generator
│   ├── mtproto-login.ts        # Service-session login for post views
│   └── load/                   # Local load-test harness
├── docker/
│   ├── Dockerfile              # One image for all roles
│   ├── compose.yml             # Shared staging/production stack
│   ├── compose.dev.yml         # Local Postgres and Redis
│   ├── compose.selfhost.yml    # Self-hosting package
│   └── angie/                  # tg.vechkasov.ru.conf and stage.tg.vechkasov.ru.conf
├── deploy/deploy.sh            # Staging/production deploy with rollback (run by the OVH runner)
├── .github/workflows/          # ci.yml, deploy.yml, release.yml
├── docs/                       # development, deployment, self-hosting, user-guide, load-testing
├── README.md
├── AGENTS.md                   # This map
├── CLAUDE.md                   # Loads AGENTS.md for Claude Code
├── PLAN.md                     # Local only, not in git: analysis of the reference bot
├── .ai-factory/                # Local only, not in git: description, architecture, rules, plans
└── .claude/                    # aif-* skills, project skills, agent definitions
```

The full target layout and dependency rules are in `.ai-factory/ARCHITECTURE.md`; `eslint.config.js` enforces the import boundaries.

## Key Entry Points

| File | Purpose |
|------|---------|
| `src/apps/webhook-server.ts` | Webhook server process (`startWebhookServer`) |
| `src/apps/worker.ts` | Worker process (`startWorker`) |
| `src/apps/bot-runtime.ts` | Shared module composition used by both bot-facing processes |
| `src/apps/bot-pipeline.ts` | grammY middleware chain and error boundary |
| `src/apps/migrate.ts` | Migration process |
| `src/infrastructure/config/env.ts` | All environment variables, defaults and `ENV_KEYS` |
| `src/infrastructure/logger/logger.ts` | Log format and redaction list |
| `src/infrastructure/telegram/index.ts` | Bot registry, webhook route, polling, Telegram error summaries |
| `src/infrastructure/queue/index.ts` | `scheduleJob`, `jobIdFor`, schedulers, rate limiter, job registry |
| `test/support/fake-bot-api.ts` | Fake Telegram Bot API used by integration tests and the load harness |
| `eslint.config.js` | Architecture boundary rules |
| `docker/compose.yml` | Shared staging/production stack |
| `docker/compose.selfhost.yml` | Self-hosting stack |
| `deploy/deploy.sh` | Deploy and rollback steps |
| `.ai-factory/DESCRIPTION.md` | Product and stack specification (local only) |
| `.ai-factory/ARCHITECTURE.md` | Layers, module boundaries, folder structure (local only) |
| `.claude/skills/telegram-posting-bot/SKILL.md` | Telegram Bot API limits and rules for this service |

## Documentation

| Document | Path | Description |
|----------|------|-------------|
| README | README.md | Landing page, quick start, commands |
| Development | docs/development.md | Env variables, processes, queues, logging, tests, boundaries |
| Deployment | docs/deployment.md | Docker, target OVH staging/production architecture, CI/CD, rollback, cut-over runbook |
| Self-hosting | docs/self-hosting.md | One-token install, HTTPS, updates, backups |
| User guide | docs/user-guide.md | Bot commands and workflows in Russian and English |
| Load testing | docs/load-testing.md | Method, capacity targets and measured results |
| Plan | PLAN.md | Local only: reference bot analysis (Russian) |

## AI Context Files

| File | Purpose |
|------|---------|
| AGENTS.md | Project map for agents |
| .ai-factory/DESCRIPTION.md | Product specification and tech stack |
| .ai-factory/ARCHITECTURE.md | Architecture decisions and dependency rules |
| .ai-factory/rules/base.md | Coding conventions |
| CLAUDE.md | Claude Code entry file that imports AGENTS.md |

## Agent Rules

- Run shell commands one step at a time instead of chaining unrelated commands.
  - Wrong: `git checkout main && git pull`
  - Right: first `git checkout main`, then `git pull origin main`
- Never delete files with `rm`; move them to Trash with `/usr/bin/trash <path>`.
- Never print, log or commit bot tokens or other secrets; secrets live in `bb env-catalog`.
- Production deploys go through GitHub Actions to the OVH server only.
